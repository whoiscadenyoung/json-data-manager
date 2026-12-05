import {
  coerceValue,
  LIST_ITEM_KEY,
  type FieldType,
  type JsonObject,
  type JsonValue,
} from "@caden/data-core/fields";

import type { FieldSpec, ImportLink, ImportPayload, ImportTable } from "./base-export";

/**
 * The import normalizer (Bases phase 7, #378; design §7): one flat sheet →
 * linked tables. Per column the user picks
 *   keep    — a field of the main table (type inferred, overridable),
 *   link    — split into a linked table: cells split on delimiters, values
 *             deduped case-insensitively, the "Parent (child, child)"
 *             pattern optionally makes child records linked to their parent
 *             through a self-link; linked records can be tagged
 *             (Longitudinal / Lateral capabilities → one Capabilities table
 *             with a Type select),
 *   list    — columns sharing a group become one List field (Link 1, Link 2
 *             → Links: [url, url]),
 *   object  — columns sharing a group become one Object field's children,
 *   skip.
 * `buildImport` turns the plan into the `import_base_tables` payload, which
 * imports as ONE batch; `previewImport` summarizes it before commit. Pure.
 */

export type ColumnAction =
  | { kind: "keep"; type: FieldType }
  | {
      kind: "link";
      /** The linked table's title (columns naming the same title share it). */
      table: string;
      /** Split characters, e.g. ",;\n". */
      delimiters: string;
      /** Read "Parent (a, b)" as a parent and its children. */
      parentPattern: boolean;
      /** With the pattern: link the cell to the parent or to the children. */
      linkTo: "parent" | "children";
      /** Set a select field on the linked records ("Type" = "Lateral"). */
      tag?: { field: string; value: string };
    }
  | { kind: "list"; group: string }
  | { kind: "object"; group: string }
  | { kind: "skip" };

export interface SheetPlan {
  /** The main table's title ("Features"). */
  title: string;
  /** The column that names each row (the primary field). */
  primary: string;
  columns: Record<string, ColumnAction>;
}

export type SheetRow = Record<string, unknown>;

// ---------------------------------------------------------------------------
// Inference
// ---------------------------------------------------------------------------

const BOOL = /^(?:y|n|yes|no|true|false|✓|✗|x)$/i;
const URL_RE = /^https?:\/\/\S+$/i;

function text(value: unknown): string {
  if (value === null || value === undefined) {
    return "";
  }
  if (typeof value === "string") {
    return value.trim();
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  return JSON.stringify(value);
}

/** The column names of a sheet, in first-seen order. */
export function columnsOf(rows: readonly SheetRow[]): string[] {
  const seen: string[] = [];
  for (const row of rows) {
    for (const key of Object.keys(row)) {
      if (!seen.includes(key)) {
        seen.push(key);
      }
    }
  }
  return seen;
}

/** A field type for a column's values (text when nothing more specific fits). */
export function inferColumnType(values: readonly unknown[]): FieldType {
  const texts = values.map(text).filter((value) => value !== "");
  if (texts.length === 0) {
    return "text";
  }
  if (
    values.every(
      (value) =>
        typeof value === "boolean" || value === null || value === undefined || value === "",
    ) ||
    texts.every((value) => BOOL.test(value))
  ) {
    return "checkbox";
  }
  if (texts.every((value) => value !== "" && !Number.isNaN(Number(value.replaceAll(",", ""))))) {
    return "number";
  }
  if (texts.every((value) => URL_RE.test(value))) {
    return "url";
  }
  if (texts.some((value) => value.length > 120 || value.includes("\n"))) {
    return "long_text";
  }
  return "text";
}

/** A first guess at a plan: every column kept with an inferred type; the first column names rows. */
export function defaultPlan(title: string, rows: readonly SheetRow[]): SheetPlan {
  const columns = columnsOf(rows);
  return {
    columns: Object.fromEntries(
      columns.map((column) => [
        column,
        { kind: "keep", type: inferColumnType(rows.map((row) => row[column])) },
      ]),
    ) as Record<string, ColumnAction>,
    primary: columns[0] ?? "",
    title,
  };
}

// ---------------------------------------------------------------------------
// Keys and splitting
// ---------------------------------------------------------------------------

/** A field key from a header ("Hands Free?" → "hands_free"). */
export function keyOf(name: string): string {
  const key = name
    .toLowerCase()
    .normalize("NFKD")
    .replaceAll(/[^a-z0-9]+/g, "_")
    .replaceAll(/^_+|_+$/g, "");
  return key === "" ? "field" : /^[0-9]/.test(key) ? `f_${key}` : key;
}

function uniqueKey(name: string, used: Set<string>): string {
  const base = keyOf(name);
  let key = base;
  let n = 2;
  while (used.has(key)) {
    key = `${base}_${String(n)}`;
    n += 1;
  }
  used.add(key);
  return key;
}

function escapeClass(chars: string): string {
  return chars.replaceAll(/[\\\]^-]/g, (c) => `\\${c}`);
}

/** Split on delimiters, but never inside parentheses ("GM (Buick, GMC), Ford" → 2). */
export function splitCell(value: string, delimiters: string): string[] {
  if (delimiters === "") {
    return value.trim() === "" ? [] : [value.trim()];
  }
  const delim = new RegExp(`[${escapeClass(delimiters)}]`);
  const parts: string[] = [];
  let depth = 0;
  let current = "";
  for (const char of value) {
    if (char === "(") {
      depth += 1;
    } else if (char === ")") {
      depth = Math.max(0, depth - 1);
    }
    if (depth === 0 && delim.test(char)) {
      parts.push(current);
      current = "";
    } else {
      current += char;
    }
  }
  parts.push(current);
  return parts.map((part) => part.trim()).filter((part) => part !== "");
}

const PARENT_RE = /^(.+?)\s*\((.*)\)\s*$/s;

/** "GM (Chevrolet, Buick)" → {parent: "GM", children: ["Chevrolet", "Buick"]}. */
export function parentChildren(value: string): { parent: string; children: string[] } {
  const match = PARENT_RE.exec(value.trim());
  if (match === null) {
    return { children: [], parent: value.trim() };
  }
  return {
    children: splitCell(match[2] ?? "", ",;"),
    parent: (match[1] ?? "").trim(),
  };
}

// ---------------------------------------------------------------------------
// Build
// ---------------------------------------------------------------------------

interface LinkedTable {
  ref: string;
  title: string;
  /** label key (lowercase) → row */
  rows: Map<string, { ref: string; data: JsonObject; parent?: string }>;
  hasParent: boolean;
  tags: Map<string, Set<string>>;
}

const MAIN = "main";

function linkedTable(tables: Map<string, LinkedTable>, title: string): LinkedTable {
  const key = title.trim().toLowerCase();
  let table = tables.get(key);
  if (table === undefined) {
    table = {
      hasParent: false,
      ref: `t${String(tables.size + 1)}`,
      rows: new Map(),
      tags: new Map(),
      title: title.trim(),
    };
    tables.set(key, table);
  }
  return table;
}

function record(table: LinkedTable, label: string): string {
  const key = label.trim().toLowerCase();
  let row = table.rows.get(key);
  if (row === undefined) {
    row = { data: { name: label.trim() }, ref: `${table.ref}r${String(table.rows.size + 1)}` };
    table.rows.set(key, row);
  }
  return row.ref;
}

function setTag(table: LinkedTable, ref: string, tag: { field: string; value: string }): void {
  const tagKey = keyOf(tag.field);
  const values = table.tags.get(tagKey) ?? new Set<string>();
  values.add(tag.value);
  table.tags.set(tagKey, values);
  for (const row of table.rows.values()) {
    if (row.ref === ref) {
      row.data[tagKey] = tag.value;
    }
  }
}

/** One link cell → the linked refs (creating records, parents and tags on the way). */
function linkCell(
  value: string,
  action: Extract<ColumnAction, { kind: "link" }>,
  table: LinkedTable,
): string[] {
  const refs: string[] = [];
  for (const part of splitCell(value, action.delimiters)) {
    if (action.parentPattern) {
      const { children, parent } = parentChildren(part);
      const parentRef = record(table, parent);
      const childRefs = children.map((child) => record(table, child));
      if (childRefs.length > 0) {
        table.hasParent = true;
        for (const child of table.rows.values()) {
          if (childRefs.includes(child.ref)) {
            child.parent = parentRef;
          }
        }
      }
      refs.push(
        ...(action.linkTo === "children" && childRefs.length > 0 ? childRefs : [parentRef]),
      );
    } else {
      refs.push(record(table, part));
    }
  }
  const unique = [...new Set(refs)];
  if (action.tag !== undefined && action.tag.field.trim() !== "") {
    for (const ref of unique) {
      setTag(table, ref, action.tag);
    }
  }
  return unique;
}

function storedValue(value: unknown, type: FieldType): JsonValue {
  const raw = text(value);
  if (raw === "") {
    return null;
  }
  return coerceValue(typeof value === "boolean" || typeof value === "number" ? value : raw, type);
}

interface Built {
  fields: FieldSpec[];
  links: Array<{ column: string; key: string; table: LinkedTable }>;
}

function mainFields(
  plan: SheetPlan,
  rows: readonly SheetRow[],
  tables: Map<string, LinkedTable>,
): Built {
  const used = new Set<string>();
  const fields: FieldSpec[] = [];
  const links: Built["links"] = [];
  const groups = new Map<string, FieldSpec>();
  // the sheet's column order (plan objects may be key-sorted)
  const sheetOrder = [...columnsOf(rows), ...Object.keys(plan.columns)];
  const ordered = [
    plan.primary,
    ...new Set(sheetOrder.filter((c) => c !== plan.primary && c in plan.columns)),
  ];
  for (const column of ordered) {
    const action = plan.columns[column] ?? { kind: "skip" };
    if (action.kind === "keep" || column === plan.primary) {
      const type = action.kind === "keep" ? action.type : "text";
      fields.push({ key: uniqueKey(column, used), name: column, type });
    } else if (action.kind === "link") {
      const table = linkedTable(tables, action.table);
      const key = uniqueKey(column, used);
      fields.push({
        config: { allow_multiple: true, inverse_name: plan.title, target: table.ref },
        key,
        name: column,
        type: "link",
      });
      links.push({ column, key, table });
    } else if (action.kind === "list" || action.kind === "object") {
      const groupKey = `${action.kind}:${action.group.trim().toLowerCase()}`;
      let group = groups.get(groupKey);
      if (group === undefined) {
        const itemType = inferColumnType(
          Object.entries(plan.columns)
            .filter(
              ([, a]) =>
                a.kind === "list" &&
                a.group.trim().toLowerCase() === action.group.trim().toLowerCase(),
            )
            .flatMap(([c]) => rows.map((row) => row[c])),
        );
        group =
          action.kind === "list"
            ? {
                children: [{ key: LIST_ITEM_KEY, name: "Item", type: itemType }],
                key: uniqueKey(action.group, used),
                name: action.group,
                type: "list",
              }
            : {
                children: [],
                key: uniqueKey(action.group, used),
                name: action.group,
                type: "object",
              };
        groups.set(groupKey, group);
        fields.push(group);
      }
      if (action.kind === "object") {
        const childUsed = new Set((group.children ?? []).map((child) => child.key));
        group.children = [
          ...(group.children ?? []),
          {
            key: uniqueKey(column, childUsed),
            name: column,
            type: inferColumnType(rows.map((row) => row[column])),
          },
        ];
      }
    }
  }
  return { fields, links };
}

function groupColumns(plan: SheetPlan, kind: "list" | "object", group: string): string[] {
  return Object.entries(plan.columns)
    .filter(
      ([, action]) =>
        action.kind === kind && action.group.trim().toLowerCase() === group.trim().toLowerCase(),
    )
    .map(([column]) => column);
}

function rowData(plan: SheetPlan, row: SheetRow, fields: readonly FieldSpec[]): JsonObject {
  const data: JsonObject = {};
  for (const field of fields) {
    if (field.type === "list") {
      const item = field.children === undefined ? undefined : field.children[0];
      const values = groupColumns(plan, "list", field.name)
        .map((column) => storedValue(row[column], item === undefined ? "text" : item.type))
        .filter((value) => value !== null);
      if (values.length > 0) {
        data[field.key] = values;
      }
    } else if (field.type === "object") {
      const object: JsonObject = {};
      for (const child of field.children ?? []) {
        const value = storedValue(row[child.name], child.type);
        if (value !== null) {
          object[child.key] = value;
        }
      }
      if (Object.keys(object).length > 0) {
        data[field.key] = object;
      }
    } else if (field.type !== "link") {
      const value = storedValue(row[field.name], field.type);
      if (value !== null) {
        data[field.key] = value;
      }
    }
  }
  return data;
}

function linkedImportTable(
  table: LinkedTable,
  mainTitle: string,
): { table: ImportTable; links: ImportLink[] } {
  const fields: FieldSpec[] = [{ key: "name", name: "Name", type: "text" }];
  for (const [key, values] of table.tags) {
    fields.push({
      config: { options: [...values].map((value) => ({ value })) },
      key,
      name: key.replaceAll("_", " ").replace(/^./, (c) => c.toUpperCase()),
      type: "single_select",
    });
  }
  const links: ImportLink[] = [];
  if (table.hasParent) {
    fields.push({
      config: { allow_multiple: false, inverse_name: "Children", target: table.ref },
      key: "parent_group",
      name: "Parent group",
      type: "link",
    });
    for (const row of table.rows.values()) {
      if (row.parent !== undefined) {
        links.push({ field: "parent_group", from: row.ref, table: table.ref, to: [row.parent] });
      }
    }
  }
  void mainTitle;
  return {
    links,
    table: {
      fields,
      primary: "name",
      ref: table.ref,
      rows: [...table.rows.values()].map((row) => ({ data: row.data, ref: row.ref })),
      title: table.title,
    },
  };
}

/** A sheet + its plan → the `import_base_tables` payload (main table first, then linked tables). */
export function buildImport(rows: readonly SheetRow[], plan: SheetPlan): ImportPayload {
  const tables = new Map<string, LinkedTable>();
  const { fields, links: linkColumns } = mainFields(plan, rows, tables);
  const links: ImportLink[] = [];
  const mainRows = rows
    .filter(
      (row) => text(row[plan.primary]) !== "" || Object.values(row).some((v) => text(v) !== ""),
    )
    .map((row, index) => {
      const ref = `r${String(index + 1)}`;
      for (const { column, key, table } of linkColumns) {
        const action = plan.columns[column];
        const value = text(row[column]);
        if (action !== undefined && action.kind === "link" && value !== "") {
          const to = linkCell(value, action, table);
          if (to.length > 0) {
            links.push({ field: key, from: ref, table: MAIN, to });
          }
        }
      }
      return { data: rowData(plan, row, fields), ref };
    });
  const linked = [...tables.values()].map((table) => linkedImportTable(table, plan.title));
  return {
    links: [...links, ...linked.flatMap((entry) => entry.links)],
    tables: [
      {
        fields,
        primary: fields[0] === undefined ? undefined : fields[0].key,
        ref: MAIN,
        rows: mainRows,
        title: plan.title,
      },
      ...linked.map((entry) => entry.table),
    ],
  };
}

/** What an import will create, for the preview. */
export interface ImportPreview {
  tables: Array<{ ref: string; title: string; rows: number; fields: string[]; sample: string[] }>;
  links: number;
}

export function previewImport(payload: ImportPayload): ImportPreview {
  return {
    links: payload.links.reduce((sum, link) => sum + link.to.length, 0),
    tables: payload.tables.map((table) => {
      const primary = table.primary ?? (table.fields[0] === undefined ? "" : table.fields[0].key);
      return {
        fields: table.fields.map((field) => `${field.name} (${field.type.replace("_", " ")})`),
        ref: table.ref,
        rows: table.rows.length,
        sample: table.rows.slice(0, 5).map((row) => text(row.data[primary])),
        title: table.title,
      };
    }),
  };
}

// ---------------------------------------------------------------------------
// JSON records → fields (no flattening)
// ---------------------------------------------------------------------------

function specOfValues(
  key: string,
  name: string,
  values: readonly JsonValue[],
  used: Set<string>,
): FieldSpec {
  const present = values.filter((value) => value !== null && value !== undefined);
  const objects = present.filter(
    (v): v is JsonObject => typeof v === "object" && !Array.isArray(v),
  );
  if (present.length > 0 && objects.length === present.length) {
    return { children: inferFields(objects), key: uniqueKey(key, used), name, type: "object" };
  }
  const arrays = present.filter((v): v is JsonValue[] => Array.isArray(v));
  if (present.length > 0 && arrays.length === present.length) {
    const items = arrays.flat();
    const item = specOfValues(LIST_ITEM_KEY, "Item", items, new Set());
    return {
      children: [{ ...item, key: LIST_ITEM_KEY }],
      key: uniqueKey(key, used),
      name,
      type: "list",
    };
  }
  return { key: uniqueKey(key, used), name, type: inferColumnType(present) };
}

/** Field specs for an array of JSON records: Objects and Lists stay nested (design §4). */
export function inferFields(records: readonly JsonObject[]): FieldSpec[] {
  const used = new Set<string>();
  const keys: string[] = [];
  for (const record of records) {
    for (const key of Object.keys(record)) {
      if (!keys.includes(key)) {
        keys.push(key);
      }
    }
  }
  return keys.map((key) =>
    specOfValues(
      key,
      key,
      records.map((record) => record[key] ?? null),
      used,
    ),
  );
}

/** A record re-keyed to its specs' field keys (spec.name is the source key). */
export function remapRecord(record: JsonObject, specs: readonly FieldSpec[]): JsonObject {
  const out: JsonObject = {};
  for (const spec of specs) {
    const value = record[spec.name];
    if (value === undefined || value === null) {
      continue;
    }
    out[spec.key] = remapValue(value, spec);
  }
  return out;
}

function remapValue(value: JsonValue, spec: FieldSpec): JsonValue {
  if (
    spec.type === "object" &&
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value)
  ) {
    return remapRecord(value, spec.children ?? []);
  }
  const item = spec.children === undefined ? undefined : spec.children[0];
  if (spec.type === "list" && Array.isArray(value) && item !== undefined) {
    return value.map((entry) => remapValue(entry, item));
  }
  return value;
}

/** An array of JSON records → a one-table import (nested fields inferred, keys normalised). */
export function jsonRecordsImport(title: string, records: readonly JsonObject[]): ImportPayload {
  const fields = inferFields(records);
  const primary = fields.find((field) => field.type === "text");
  return {
    links: [],
    tables: [
      {
        fields,
        primary: primary === undefined ? undefined : primary.key,
        ref: MAIN,
        rows: records.map((record, index) => ({
          data: remapRecord(record, fields),
          ref: `r${String(index + 1)}`,
        })),
        title,
      },
    ],
  };
}
