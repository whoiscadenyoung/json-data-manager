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

import type { CellWrite, RowChanges, TableRow } from "@/lib/store/bases";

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
  | "readonly";

const EDITOR_KIND: Partial<Record<FieldType, EditorKind>> = {
  checkbox: "checkbox",
  currency: "number",
  date: "date",
  datetime: "datetime",
  email: "text",
  integer: "number",
  long_text: "long_text",
  multi_select: "multi_select",
  number: "number",
  percent: "number",
  phone: "text",
  // Markdown edited as long text until the WYSIWYG editor lands (phase 5).
  rich_text: "long_text",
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
    editable: kind !== "readonly" && fieldStorage(field.type) === "data",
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
  if (field.type === "link") {
    const links = record.links[id] ?? [];
    const raw = links.map((link) => link.label ?? "Untitled").join(", ");
    return raw === "" ? EMPTY : { raw, status: "valid", value: JSON.stringify(links) };
  }
  const systemKey = SYSTEM[field.type];
  if (systemKey !== undefined) {
    const value = record[systemKey];
    return typeof value === "string" ? { raw: value, status: "valid", value } : EMPTY;
  }
  const value = COMPUTED.has(field.type) ? record.computed[id] : valueAt(record.data, column.path);
  return cellFromValue(column, value);
}

/** A `table_rows` record as a grid row. */
export function rowFromRecord(record: TableRow, columns: readonly GridColumn[]): BaseGridRow {
  const row: BaseGridRow = { id: record.id };
  for (const column of columns) {
    row[column.id] = column.editable
      ? cellFromValue(column, valueAt(record.data, column.path))
      : readonlyCell(column, record);
  }
  return row;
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

/**
 * One grid commit as row changes, against the last persisted snapshot
 * (`baseline`, by row id): new rows → creates (their valid cells), missing
 * rows → deletes, changed editable cells → updates. Invalid cells are never
 * written (the database keeps its value until the text resolves).
 */
export function diffRows(
  baseline: ReadonlyMap<string, GridRow>,
  rows: readonly GridRow[],
  columns: readonly GridColumn[],
): RowChanges {
  const editable = columns.filter((column) => column.editable);
  const changes: RowChanges = { creates: [], deletes: [], updates: [] };
  const present = new Set<string>();
  for (const row of rows) {
    present.add(row.id);
    const before = baseline.get(row.id);
    if (before === undefined) {
      changes.creates.push({ cells: cellWrites(row, editable), id: row.id });
    } else if (before !== row) {
      for (const column of editable) {
        const next = cellOf(row, column.id);
        const prev = cellOf(before, column.id);
        const value = sameCell(prev, next) ? undefined : writeValue(column, next);
        if (value !== undefined) {
          changes.updates.push({ entry: row.id, path: column.path, value });
        }
      }
    }
  }
  for (const id of baseline.keys()) {
    if (!present.has(id)) {
      changes.deletes.push(id);
    }
  }
  return changes;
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

/** Field types offered when adding a field from the grid (links arrive in phase 4). */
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
  "object",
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
