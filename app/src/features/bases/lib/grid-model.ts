import {
  coerceValue,
  compressYears,
  fieldStorage,
  formatValue,
  sortedChildren,
  validateValue,
  type FieldDef,
  type FieldType,
  type JsonObject,
  type JsonValue,
} from "@caden/data-core/fields";
import type { CellState, GridRow } from "@caden/ui/niko-table/grid/types/grid-cell";

import type {
  CellWrite,
  LabelMatch,
  LinkWrite,
  RowChanges,
  RowCreate,
  TableRow,
} from "@/lib/store/bases";

/**
 * The Bases grid model (phase 3, #374; design §5): which columns a table
 * shows, how a stored value becomes an editable grid cell and back, and the
 * diff that turns one grid commit into one `apply_row_changes` call.
 *
 * Cell convention: `raw` is the canonical editable text (`12.5`, `true`,
 * `2024-01-02`, `red, blue`), resolved against the field registry
 * (data-core `coerceValue` + `validateValue`) into `valid | invalid | empty`.
 * The JSON value written is always re-derived from `raw`, so the vendored
 * editors (date, checkbox, select) and paste share one path.
 */

/** How a column's cells edit. `readonly` = display only (not navigable). */
export type EditorKind =
  | "text"
  | "long_text"
  | "number"
  | "checkbox"
  | "single_select"
  | "multi_select"
  | "date"
  | "datetime"
  | "year_list"
  | "link"
  | "rich_text"
  | "readonly";

const EDITOR_KIND: Partial<Record<FieldType, EditorKind>> = {
  checkbox: "checkbox",
  currency: "number",
  date: "date",
  datetime: "datetime",
  email: "text",
  integer: "number",
  link: "link",
  long_text: "long_text",
  multi_select: "multi_select",
  number: "number",
  percent: "number",
  phone: "text",
  rich_text: "rich_text",
  single_select: "single_select",
  text: "text",
  url: "text",
  year: "number",
  year_list: "year_list",
};

export function editorKind(type: FieldType): EditorKind {
  return EDITOR_KIND[type] ?? "readonly";
}

/** One grid column: a top-level field, or a child of an expanded Object. */
export interface GridColumn {
  /** The column id = the dot path (`specs.range_km`) — also `table_rows`' sort/filter path. */
  id: string;
  path: string[];
  field: FieldDef;
  /** Display name (`Specs › Range km` for an expanded child). */
  label: string;
  kind: EditorKind;
  /** A stored data field with a cell editor. */
  editable: boolean;
  /** An Object column that can be expanded into its children. */
  expandable: boolean;
  /** The Object this column was expanded out of (null = top level). */
  parentPath: string | null;
  /** That Object's field id (new sibling fields go under it). */
  parentId: string | null;
}

/** Top-level fields in display order: the primary field first, then position order. */
export function orderedTopFields(
  fields: readonly FieldDef[],
  primaryFieldId: string | null,
): FieldDef[] {
  const sorted = sortedChildren(fields);
  return [
    ...sorted.filter((field) => field.id === primaryFieldId),
    ...sorted.filter((field) => field.id !== primaryFieldId),
  ];
}

interface Parent {
  path: string | null;
  id: string | null;
}

const TOP: Parent = { id: null, path: null };

function columnOf(field: FieldDef, path: string[], label: string, parent: Parent) {
  const kind = editorKind(field.type);
  return {
    editable:
      kind !== "readonly" &&
      (fieldStorage(field.type) === "data" || fieldStorage(field.type) === "links"),
    expandable: field.type === "object" && field.children.length > 0,
    field,
    id: path.join("."),
    kind,
    label,
    parentId: parent.id,
    parentPath: parent.path,
    path,
  } satisfies GridColumn;
}

/** A standalone column for one field at a path (the record peek's property editors reuse the grid's cell model). */
export function columnForField(field: FieldDef, path: string[], label = field.name): GridColumn {
  return columnOf(field, path, label, TOP);
}

function columnsUnder(
  field: FieldDef,
  path: string[],
  label: string,
  parent: Parent,
  expanded: ReadonlySet<string> | "all",
): GridColumn[] {
  const self = columnOf(field, path, label, parent);
  const open = expanded === "all" || expanded.has(self.id);
  if (!self.expandable || !open) {
    return [self];
  }
  const children = sortedChildren(field.children).flatMap((child) =>
    columnsUnder(
      child,
      [...path, child.key],
      `${label} › ${child.name}`,
      { id: field.id ?? null, path: self.id },
      expanded,
    ),
  );
  // "all" keeps the summary column too (every cell a row can hold).
  return expanded === "all" ? [self, ...children] : children;
}

/**
 * The grid's columns. Objects whose path is in `expanded` are replaced by
 * their child columns ("expand into columns"); the rest show one summary
 * cell. `hidden` column ids are left out.
 */
export function gridColumnsOf(args: {
  fields: readonly FieldDef[];
  primaryFieldId: string | null;
  expanded?: ReadonlySet<string>;
  hidden?: ReadonlySet<string>;
}): GridColumn[] {
  const expanded = args.expanded ?? new Set<string>();
  const hidden = args.hidden ?? new Set<string>();
  return orderedTopFields(args.fields, args.primaryFieldId)
    .flatMap((field) => columnsUnder(field, [field.key], field.name, TOP, expanded))
    .filter((column) => !hidden.has(column.id));
}

/**
 * Every column a row can show — each Object's summary AND its children at
 * every depth — so rows are built once and hiding/expanding columns needs no
 * reload.
 */
export function allColumnsOf(
  fields: readonly FieldDef[],
  primaryFieldId: string | null,
): GridColumn[] {
  return orderedTopFields(fields, primaryFieldId).flatMap((field) =>
    columnsUnder(field, [field.key], field.name, TOP, "all"),
  );
}

// ---------------------------------------------------------------------------
// Cells
// ---------------------------------------------------------------------------

const EMPTY: CellState<string> = { raw: "", status: "empty", value: null };

function scalarText(value: JsonValue): string {
  if (typeof value === "string") {
    return value;
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  return JSON.stringify(value);
}

/** A stored value as the column's editable text. */
export function rawOf(column: GridColumn, value: JsonValue | undefined): string {
  if (value === undefined || value === null) {
    return "";
  }
  if (column.kind === "multi_select" && Array.isArray(value)) {
    return value.map(scalarText).join(", ");
  }
  if (column.kind === "year_list" && Array.isArray(value)) {
    return compressYears(value.filter((year): year is number => typeof year === "number"));
  }
  if (column.kind === "readonly") {
    return formatValue(column.field, value);
  }
  return scalarText(value);
}

// ---------------------------------------------------------------------------
// Link cells (phase 4, #375)
// ---------------------------------------------------------------------------

/**
 * One linked record in a link cell. `id` null = a label not yet resolved to a
 * record (typed or pasted text): the write matches it on the target's primary
 * field, and `create` (picked "Create …" in the picker) makes the record when
 * nothing matches without asking.
 */
export interface LinkItem {
  id: string | null;
  label: string;
  create?: boolean;
}

function isLinkItem(value: unknown): value is LinkItem {
  return (
    typeof value === "object" &&
    value !== null &&
    "label" in value &&
    typeof value.label === "string" &&
    "id" in value &&
    (value.id === null || typeof value.id === "string")
  );
}

/** A link cell's records (its `value` is their JSON). */
export function linkItemsOf(cell: CellState<string>): LinkItem[] {
  if (cell.value === null || cell.value === "") {
    return [];
  }
  try {
    const parsed: unknown = JSON.parse(cell.value);
    return Array.isArray(parsed) ? parsed.filter(isLinkItem) : [];
  } catch {
    return [];
  }
}

/** A link cell from its records: `raw` = the labels (what copy and type-to-edit see). */
export function linkCell(items: readonly LinkItem[]): CellState<string> {
  if (items.length === 0) {
    return EMPTY;
  }
  const raw = items.map((item) => item.label).join(", ");
  return { raw, status: "valid", value: JSON.stringify(items) };
}

/** Typed/pasted text → labels ("GM, Ford; Tesla" → three). */
export function splitLabels(text: string): string[] {
  const seen = new Set<string>();
  const labels: string[] = [];
  for (const part of text.split(/[,;\n]/)) {
    const label = part.trim();
    if (label !== "" && !seen.has(label.toLowerCase())) {
      seen.add(label.toLowerCase());
      labels.push(label);
    }
  }
  return labels;
}

/** A link field's target table (`config.target_dataset_id`). */
export function linkTargetOf(field: FieldDef): string | null {
  const target = field.config.target_dataset_id;
  return typeof target === "string" ? target : null;
}

/** Whether a link field holds many records (`config.allow_multiple`, default true). */
export function linkAllowsMany(field: FieldDef): boolean {
  return field.config.allow_multiple !== false;
}

/** The value at a path inside a row's data. */
export function valueAt(data: JsonObject, path: readonly string[]): JsonValue | undefined {
  let current: JsonValue | undefined = data;
  for (const segment of path) {
    if (current === null || current === undefined || typeof current !== "object") {
      return undefined;
    }
    if (Array.isArray(current)) {
      return undefined;
    }
    current = current[segment];
  }
  return current;
}

/** A loaded cell (trusted: it came from the database). */
export function cellFromValue(column: GridColumn, value: JsonValue | undefined): CellState<string> {
  const raw = rawOf(column, value);
  return raw === "" ? EMPTY : { raw, status: "valid", value: raw };
}

const DATETIME_LOOSE = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/;

/** Text → the JSON value the field stores (null = unusable text). */
export function jsonOf(column: GridColumn, raw: string): JsonValue {
  const text = raw.trim();
  if (column.kind === "datetime" && DATETIME_LOOSE.test(text)) {
    // Typed without a zone: read as local time, store as UTC ISO.
    const parsed = new Date(text.replace(" ", "T"));
    return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
  }
  return coerceValue(text, column.field.type);
}

function optionValues(field: FieldDef): string[] {
  const options = field.config.options;
  if (!Array.isArray(options)) {
    return [];
  }
  return options.flatMap((option) =>
    typeof option === "object" &&
    option !== null &&
    !Array.isArray(option) &&
    typeof option.value === "string"
      ? [option.value]
      : [],
  );
}

/** The select options of a field (`config.options[].value`). */
export function selectOptions(field: FieldDef): string[] {
  return optionValues(field);
}

function unknownOption(column: GridColumn, value: JsonValue): string | null {
  const allowed = optionValues(column.field);
  const values = Array.isArray(value) ? value : [value];
  const missing = values.find((entry) => typeof entry === "string" && !allowed.includes(entry));
  return typeof missing === "string" ? missing : null;
}

const KIND_HINT: Partial<Record<EditorKind, string>> = {
  checkbox: "expected yes or no",
  date: "expected a date (YYYY-MM-DD)",
  datetime: "expected a date and time",
  number: "expected a number",
  year_list: "expected years like 2020–2023, 2025",
};

function invalid(raw: string, error: string): CellState<string> {
  return { error, raw, status: "invalid", value: null };
}

function typeHint(column: GridColumn): string {
  return KIND_HINT[column.kind] ?? `expected ${column.field.type.replace("_", " ")}`;
}

/** Typed/pasted text in a link column: unresolved labels (one for a single link). */
function resolveLinkText(column: GridColumn, raw: string): CellState<string> {
  const labels = splitLabels(raw);
  const kept = linkAllowsMany(column.field) ? labels : labels.slice(0, 1);
  return linkCell(kept.map((label) => ({ id: null, label })));
}

/**
 * Resolve typed or pasted text into a cell for a column. Selects accept new
 * options only when the caller may add them (managers, or a field with
 * `contributors_can_add_options`) — `set_cell` adds them server-side.
 */
export function resolveRaw(
  column: GridColumn,
  raw: string,
  canAddOptions: boolean,
): CellState<string> {
  if (raw.trim() === "") {
    return EMPTY;
  }
  if (column.kind === "link") {
    return resolveLinkText(column, raw);
  }
  const value = jsonOf(column, raw);
  if (value === null) {
    return invalid(raw, `${column.field.name}: ${typeHint(column)}`);
  }
  const isSelect = column.kind === "single_select" || column.kind === "multi_select";
  if (isSelect) {
    const missing = unknownOption(column, value);
    if (missing !== null && !canAddOptions && !column.field.config.contributors_can_add_options) {
      return invalid(raw, `"${missing}" is not an option of ${column.field.name}`);
    }
    const text = rawOf(column, value);
    return { raw: text, status: "valid", value: text };
  }
  const error = validateValue(column.field, value);
  if (error !== null) {
    return invalid(raw, error);
  }
  const text = rawOf(column, value);
  return { raw: text, status: "valid", value: text };
}

// ---------------------------------------------------------------------------
// Rows
// ---------------------------------------------------------------------------

/** A base row in the grid: one cell per column, plus the record for read-only renderers. */
export interface BaseGridRow extends GridRow {
  id: string;
}

const COMPUTED = new Set<FieldType>(["lookup", "rollup", "count"]);
const SYSTEM: Partial<Record<FieldType, keyof TableRow>> = {
  created_by: "created_by",
  created_time: "created_at",
  updated_by: "updated_by",
  updated_time: "updated_at",
};

/** A read-only column's cell: link chips (value = JSON `[{id,label}]`), computed or system values. */
function readonlyCell(column: GridColumn, record: TableRow): CellState<string> {
  const field = column.field;
  const id = field.id ?? "";
  const systemKey = SYSTEM[field.type];
  if (systemKey !== undefined) {
    const value = record[systemKey];
    return typeof value === "string" ? { raw: value, status: "valid", value } : EMPTY;
  }
  const value = COMPUTED.has(field.type) ? record.computed[id] : valueAt(record.data, column.path);
  return cellFromValue(column, value);
}

/** A record's link cell for a link column (labels default to "Untitled"). */
export function recordLinkCell(column: GridColumn, record: TableRow): CellState<string> {
  const links = record.links[column.field.id ?? ""] ?? [];
  return linkCell(links.map((link) => ({ id: link.id, label: link.label ?? "Untitled" })));
}

/** A `table_rows` record as a grid row. */
export function rowFromRecord(record: TableRow, columns: readonly GridColumn[]): BaseGridRow {
  const row: BaseGridRow = { id: record.id };
  for (const column of columns) {
    if (column.kind === "link") {
      row[column.id] = recordLinkCell(column, record);
    } else {
      row[column.id] = column.editable
        ? cellFromValue(column, valueAt(record.data, column.path))
        : readonlyCell(column, record);
    }
  }
  return row;
}

/**
 * The server-derived cells of a reloaded record (links, lookups, rollups,
 * counts, system times) laid over the grid's current row — what a link write
 * changes besides the cell the user touched. Stored data cells keep the
 * grid's (possibly newer) values.
 */
export function withDerivedCells(
  row: BaseGridRow,
  record: TableRow,
  columns: readonly GridColumn[],
): BaseGridRow {
  let next: BaseGridRow | null = null;
  for (const column of columns) {
    let cell: CellState<string> | null = null;
    if (column.kind === "link") {
      cell = recordLinkCell(column, record);
    } else if (!column.editable && fieldStorage(column.field.type) !== "data") {
      cell = readonlyCell(column, record);
    }
    const current = cellOf(row, column.id);
    if (cell !== null && (cell.raw !== current.raw || cell.value !== current.value)) {
      next ??= { ...row };
      next[column.id] = cell;
    }
  }
  // Unchanged rows keep their identity: the settle is then a no-op and an
  // open cell editor on the row (a just-added junction row) keeps its draft.
  return next ?? row;
}

/** A blank new row. */
export function emptyRow(id: string, columns: readonly GridColumn[]): BaseGridRow {
  const row: BaseGridRow = { id };
  for (const column of columns) {
    row[column.id] = EMPTY;
  }
  return row;
}

function cellOf(row: GridRow, columnId: string): CellState<string> {
  const cell = row[columnId];
  return typeof cell === "object" ? cell : EMPTY;
}

/** The JSON a cell writes (null clears), or undefined when it must not be written (invalid). */
function writeValue(column: GridColumn, cell: CellState<string>): JsonValue | undefined {
  if (cell.status === "invalid") {
    return undefined;
  }
  return cell.status === "empty" ? null : jsonOf(column, cell.raw);
}

function sameCell(left: CellState<string>, right: CellState<string>): boolean {
  return left === right || (left.status === right.status && left.raw === right.raw);
}

function cellWrites(row: GridRow, columns: readonly GridColumn[]): CellWrite[] {
  return columns.flatMap((column) => {
    const value = writeValue(column, cellOf(row, column.id));
    return value === undefined || value === null ? [] : [{ path: column.path, value }];
  });
}

/** A link cell's write before its labels are resolved to record ids. */
export interface PendingLink {
  entry: string;
  /** The grid column (its field is the link field). */
  columnId: string;
  fieldId: string;
  /** The link field's target table. */
  targetId: string;
  items: LinkItem[];
}

/** One grid commit: row changes plus link writes that may still carry unresolved labels. */
export interface GridDiff {
  changes: RowChanges;
  links: PendingLink[];
}

function pendingLink(row: GridRow, column: GridColumn): PendingLink | null {
  const target = linkTargetOf(column.field);
  if (target === null || column.field.id === undefined) {
    return null;
  }
  return {
    columnId: column.id,
    entry: row.id,
    fieldId: column.field.id,
    items: linkItemsOf(cellOf(row, column.id)),
    targetId: target,
  };
}

function diffRow(
  diff: GridDiff,
  before: GridRow,
  row: GridRow,
  columns: readonly GridColumn[],
): void {
  for (const column of columns) {
    const next = cellOf(row, column.id);
    const prev = cellOf(before, column.id);
    if (!sameCell(prev, next) || (column.kind === "link" && prev.value !== next.value)) {
      if (column.kind === "link") {
        const link = pendingLink(row, column);
        if (link !== null) {
          diff.links.push(link);
        }
      } else {
        const value = writeValue(column, next);
        if (value !== undefined) {
          diff.changes.updates.push({ entry: row.id, path: column.path, value });
        }
      }
    }
  }
}

/**
 * One grid commit as row changes, against the last persisted snapshot
 * (`baseline`, by row id): new rows → creates (their valid cells), missing
 * rows → deletes, changed editable cells → updates, changed link cells →
 * pending link writes. Invalid cells are never written (the database keeps
 * its value until the text resolves).
 */
export function diffRows(
  baseline: ReadonlyMap<string, GridRow>,
  rows: readonly GridRow[],
  columns: readonly GridColumn[],
): GridDiff {
  const editable = columns.filter((column) => column.editable);
  const stored = editable.filter((column) => column.kind !== "link");
  const linkColumns = editable.filter((column) => column.kind === "link");
  const diff: GridDiff = {
    changes: { creates: [], deletes: [], links: [], updates: [] },
    links: [],
  };
  const present = new Set<string>();
  for (const row of rows) {
    present.add(row.id);
    const before = baseline.get(row.id);
    if (before === undefined) {
      diff.changes.creates.push({ cells: cellWrites(row, stored), id: row.id });
      for (const column of linkColumns) {
        const link = pendingLink(row, column);
        if (link !== null && link.items.length > 0) {
          diff.links.push(link);
        }
      }
    } else if (before !== row) {
      diffRow(diff, before, row, editable);
    }
  }
  for (const id of baseline.keys()) {
    if (!present.has(id)) {
      diff.changes.deletes.push(id);
    }
  }
  // A deleted row's link writes are moot.
  const deleted = new Set(diff.changes.deletes);
  diff.links = diff.links.filter((link) => !deleted.has(link.entry));
  return diff;
}

function key(label: string): string {
  return label.trim().toLowerCase();
}

/** Labels of pending links that still need a record id, per link field. */
export function unresolvedLabels(links: readonly PendingLink[]): Map<string, string[]> {
  const byField = new Map<string, string[]>();
  for (const link of links) {
    for (const item of link.items) {
      if (item.id === null) {
        const labels = byField.get(link.fieldId) ?? [];
        if (!labels.some((label) => key(label) === key(item.label))) {
          labels.push(item.label);
        }
        byField.set(link.fieldId, labels);
      }
    }
  }
  return byField;
}

/** Labels no record matched, per target table, minus those the user already chose to create. */
export interface MissingLabels {
  fieldId: string;
  targetId: string;
  labels: string[];
}

/** The labels that matched nothing and were not explicitly created from the picker. */
export function missingLabels(
  links: readonly PendingLink[],
  matches: ReadonlyMap<string, readonly LabelMatch[]>,
): MissingLabels[] {
  const out = new Map<string, MissingLabels>();
  for (const link of links) {
    const found = matches.get(link.fieldId) ?? [];
    for (const item of link.items) {
      const hit = found.find((match) => key(match.label) === key(item.label));
      if (item.id === null && item.create !== true && (hit === undefined || hit.id === null)) {
        const entry = out.get(link.fieldId) ?? {
          fieldId: link.fieldId,
          labels: [],
          targetId: link.targetId,
        };
        if (!entry.labels.some((label) => key(label) === key(item.label))) {
          entry.labels.push(item.label);
        }
        out.set(link.fieldId, entry);
      }
    }
  }
  return [...out.values()];
}

/**
 * Pending link writes → `set_links` lists plus the target records to create
 * (one per unmatched label per target table, ids from `newId`). Unmatched
 * labels become records when the item was picked as "Create …" or
 * `createMissing` is set; otherwise they are dropped.
 */
export function resolveLinkWrites(args: {
  links: readonly PendingLink[];
  matches: ReadonlyMap<string, readonly LabelMatch[]>;
  createMissing: boolean;
  newId: () => string;
}): { links: LinkWrite[]; creates: RowCreate[] } {
  const creates: RowCreate[] = [];
  // per target table: label key → created id (one record per label, shared across rows and fields)
  const created = new Map<string, string>();
  const createdId = (targetId: string, label: string): string => {
    const slot = `${targetId}\u0000${key(label)}`;
    const existing = created.get(slot);
    if (existing !== undefined) {
      return existing;
    }
    const id = args.newId();
    created.set(slot, id);
    creates.push({ cells: [], dataset: targetId, id, primary: label.trim() });
    return id;
  };
  const links = args.links.map((link) => {
    const found = args.matches.get(link.fieldId) ?? [];
    const to: string[] = [];
    for (const item of link.items) {
      const hit = found.find((match) => key(match.label) === key(item.label));
      let id: string | null = item.id;
      if (id === null && hit !== undefined) {
        id = hit.id;
      }
      if (id === null && (item.create === true || args.createMissing)) {
        id = createdId(link.targetId, item.label);
      }
      if (id !== null && !to.includes(id)) {
        to.push(id);
      }
    }
    return { entry: link.entry, field: link.fieldId, to };
  });
  return { creates, links };
}

// ---------------------------------------------------------------------------
// Change-type preview
// ---------------------------------------------------------------------------

/** What changing a field's type does to the loaded rows. */
export interface CoercionPreview {
  /** Up to `limit` sample conversions of non-empty values. */
  samples: Array<{ before: string; after: string }>;
  /** Loaded non-empty values that become empty. */
  cleared: number;
  /** Loaded non-empty values. */
  total: number;
}

/** Previews `change_field_type` (same coercer as the SQL mirror) over loaded values. */
export function coercionPreview(
  field: FieldDef,
  to: FieldType,
  values: readonly (JsonValue | undefined)[],
  limit = 6,
): CoercionPreview {
  const target: FieldDef = { ...field, type: to };
  const preview: CoercionPreview = { cleared: 0, samples: [], total: 0 };
  for (const value of values) {
    if (value !== undefined && value !== null && value !== "") {
      preview.total += 1;
      const after = coerceValue(value, to);
      if (after === null) {
        preview.cleared += 1;
      }
      if (preview.samples.length < limit) {
        preview.samples.push({
          after: after === null ? "" : formatValue(target, after),
          before: formatValue(field, value),
        });
      }
    }
  }
  return preview;
}

/** Field types a column may change to (stored scalars; Object/List only to JSON server-side). */
export function changeTypeTargets(from: FieldType): FieldType[] {
  const targets: FieldType[] = [
    "text",
    "long_text",
    "number",
    "currency",
    "percent",
    "integer",
    "year",
    "year_list",
    "checkbox",
    "single_select",
    "multi_select",
    "date",
    "datetime",
    "url",
    "email",
    "phone",
    "json",
  ];
  if (fieldStorage(from) !== "data") {
    return [];
  }
  if (from === "object" || from === "list") {
    return ["json"];
  }
  return targets.filter((type) => type !== from);
}

/** Field types offered when adding a field from the grid. */
export const ADDABLE_TYPES: readonly FieldType[] = [
  "text",
  "long_text",
  "number",
  "currency",
  "percent",
  "integer",
  "checkbox",
  "single_select",
  "multi_select",
  "date",
  "datetime",
  "url",
  "email",
  "phone",
  "rich_text",
  "year_list",
  "object",
  "list",
  "link",
  "lookup",
  "rollup",
  "count",
];

/** A position between two sibling positions (insert left/right). */
export function positionBetween(before: number | undefined, after: number | undefined): number {
  if (before === undefined && after === undefined) {
    return 0;
  }
  if (before === undefined) {
    return (after ?? 0) - 1;
  }
  if (after === undefined) {
    return before + 1;
  }
  return (before + after) / 2;
}
