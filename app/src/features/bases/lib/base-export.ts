import {
  fieldsToJsonSchema,
  fieldStorage,
  LIST_ITEM_KEY,
  sortedChildren,
  type FieldDef,
  type JsonObject,
  type JsonValue,
} from "@caden/data-core/fields";

import type { BaseTableRow, TableRow } from "@/lib/store/bases";

/**
 * Whole-base export (Bases phase 7, #378; design §4). Pure: builds
 *   * the import payload `import_base_tables` (0048) takes back — so an
 *     export re-imports into an identical base (table/row refs = the
 *     original ids; inverse link fields are re-created by the import),
 *   * a JSON Schema 2020-12 document with one `$defs` entry per table and
 *     links as `$ref`-typed ids,
 *   * records with links as ids or expanded N levels,
 *   * spreadsheet sheets (dot-path columns, one sheet per table and per
 *     list-of-objects field, links as labels).
 */

/** One table's material for an export. */
export interface TableMaterial {
  table: BaseTableRow;
  fields: FieldDef[];
  rows: TableRow[];
}

/** A field in the import payload (0048 FieldSpec). */
export interface FieldSpec {
  key: string;
  name: string;
  type: FieldDef["type"];
  config?: JsonObject;
  description?: string | null;
  required?: boolean;
  children?: FieldSpec[];
}

export interface ImportTable {
  ref: string;
  title: string;
  is_junction?: boolean;
  primary?: string;
  fields: FieldSpec[];
  rows: Array<{ ref: string; data: JsonObject }>;
}

export interface ImportLink {
  table: string;
  field: string;
  from: string;
  to: string[];
}

/** What `import_base_tables` takes (and a base export carries). */
export interface ImportPayload {
  tables: ImportTable[];
  links: ImportLink[];
}

export interface BaseExport extends ImportPayload {
  format: "bases/1";
  base: string;
  schema: JsonObject;
}

function isInverse(field: FieldDef): boolean {
  return field.type === "link" && field.config.is_inverse === true;
}

function byId(materials: readonly TableMaterial[]): Map<string, FieldDef> {
  const map = new Map<string, FieldDef>();
  for (const material of materials) {
    for (const field of material.fields) {
      if (field.id !== undefined) {
        map.set(field.id, field);
      }
    }
  }
  return map;
}

function stringOf(value: JsonValue | undefined): string | null {
  return typeof value === "string" ? value : null;
}

/** A stored field tree → FieldSpecs (no ids; children kept). */
function storedSpec(field: FieldDef): FieldSpec {
  const spec: FieldSpec = { key: field.key, name: field.name, type: field.type };
  const config = { ...field.config };
  if (Object.keys(config).length > 0) {
    spec.config = config;
  }
  if (field.description !== null) {
    spec.description = field.description;
  }
  if (field.required) {
    spec.required = true;
  }
  if (field.children.length > 0) {
    spec.children = sortedChildren(field.children).map(storedSpec);
  }
  return spec;
}

function linkSpec(field: FieldDef, fields: ReadonlyMap<string, FieldDef>): FieldSpec {
  const inverse = fields.get(stringOf(field.config.inverse_field_id) ?? "");
  const config: JsonObject = {
    allow_multiple: field.config.allow_multiple !== false,
    target: stringOf(field.config.target_dataset_id) ?? "",
  };
  if (inverse !== undefined) {
    config.inverse_name = inverse.name;
    config.inverse_allow_multiple = inverse.config.allow_multiple !== false;
  }
  return { config, key: field.key, name: field.name, type: "link" };
}

function computedSpec(field: FieldDef, fields: ReadonlyMap<string, FieldDef>): FieldSpec {
  const link = fields.get(stringOf(field.config.link_field_id) ?? "");
  const target = fields.get(stringOf(field.config.target_field_id) ?? "");
  const config: JsonObject = { link: link === undefined ? "" : link.key };
  if (target !== undefined) {
    config.target = target.key;
  }
  if (typeof field.config.fn === "string") {
    config.fn = field.config.fn;
  }
  return { config, key: field.key, name: field.name, type: field.type };
}

/** A table's top-level fields as import specs (inverse links and system fields left out). */
export function fieldSpecsOf(
  fields: readonly FieldDef[],
  all: ReadonlyMap<string, FieldDef>,
): FieldSpec[] {
  return sortedChildren(fields).flatMap((field) => {
    if (isInverse(field)) {
      return [];
    }
    if (field.type === "link") {
      return [linkSpec(field, all)];
    }
    if (field.type === "lookup" || field.type === "rollup" || field.type === "count") {
      return [computedSpec(field, all)];
    }
    return fieldStorage(field.type) === "data" ? [storedSpec(field)] : [];
  });
}

/** The JSON Schema 2020-12 document: one `$defs` entry per table, links as `$ref`-typed ids. */
export function baseJsonSchema(baseName: string, materials: readonly TableMaterial[]): JsonObject {
  const titles = new Map(materials.map((m) => [m.table.id, m.table.title]));
  const defs: JsonObject = {};
  for (const material of materials) {
    const schema = fieldsToJsonSchema(material.fields);
    const properties = schema.properties;
    if (typeof properties === "object" && properties !== null && !Array.isArray(properties)) {
      for (const field of material.fields) {
        if (field.type === "link") {
          const target = titles.get(stringOf(field.config.target_dataset_id) ?? "") ?? "";
          properties[field.key] = {
            items: { $ref: `#/$defs/${target}` },
            type: "array",
            "x-link": { table: target },
          };
        }
      }
    }
    defs[material.table.title] = { ...schema, title: material.table.title };
  }
  return {
    $defs: defs,
    $schema: "https://json-schema.org/draft/2020-12/schema",
    title: baseName,
  };
}

/** The whole base as one JSON document that `import_base_tables` re-imports. */
export function buildBaseExport(baseName: string, materials: readonly TableMaterial[]): BaseExport {
  const all = byId(materials);
  const links: ImportLink[] = [];
  const tables = materials.map((material): ImportTable => {
    const canonical = material.fields.filter((field) => field.type === "link" && !isInverse(field));
    for (const row of material.rows) {
      for (const field of canonical) {
        const to = (row.links[field.id ?? ""] ?? []).map((link) => link.id);
        if (to.length > 0) {
          links.push({ field: field.key, from: row.id, table: material.table.id, to });
        }
      }
    }
    const primary = all.get(material.table.primaryFieldId ?? "");
    return {
      fields: fieldSpecsOf(material.fields, all),
      is_junction: material.table.isJunction,
      primary: primary === undefined ? undefined : primary.key,
      ref: material.table.id,
      rows: material.rows.map((row) => ({ data: row.data, ref: row.id })),
      title: material.table.title,
    };
  });
  return {
    base: baseName,
    format: "bases/1",
    links,
    schema: baseJsonSchema(baseName, materials),
    tables,
  };
}

/**
 * One table's records as plain JSON: links as ids (depth 0) or the linked
 * records' own data nested `depth` levels deep
 * (`feature.fitments[].model.name`, design §4).
 */
export function recordsJson(
  tableId: string,
  materials: readonly TableMaterial[],
  depth: number,
): JsonObject[] {
  const tables = new Map(materials.map((m) => [m.table.id, m]));
  const rowsById = new Map<string, { row: TableRow; material: TableMaterial }>();
  for (const material of materials) {
    for (const row of material.rows) {
      rowsById.set(row.id, { material, row });
    }
  }
  const expand = (row: TableRow, material: TableMaterial, level: number): JsonObject => {
    const out: JsonObject = { _id: row.id, ...row.data };
    for (const field of material.fields) {
      if (field.type === "link") {
        const linked = row.links[field.id ?? ""] ?? [];
        out[field.key] =
          level <= 0
            ? linked.map((link) => link.id)
            : linked.map((link) => {
                const hit = rowsById.get(link.id);
                return hit === undefined ? link.id : expand(hit.row, hit.material, level - 1);
              });
      } else if (fieldStorage(field.type) === "computed") {
        const value = row.computed[field.id ?? ""];
        if (value !== undefined) {
          out[field.key] = value;
        }
      }
    }
    return out;
  };
  const material = tables.get(tableId);
  return material === undefined ? [] : material.rows.map((row) => expand(row, material, depth));
}

/** One spreadsheet sheet: a name and rows of plain cells. */
export interface Sheet {
  name: string;
  rows: Array<Record<string, string | number | boolean | null>>;
}

function cellOf(value: JsonValue | undefined): string | number | boolean | null {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return value;
  }
  if (Array.isArray(value) && value.every((item) => typeof item !== "object" || item === null)) {
    return value.map((item) => String(item)).join("; ");
  }
  return JSON.stringify(value);
}

function flatten(
  fields: readonly FieldDef[],
  data: JsonObject,
  prefix: string,
  out: Record<string, string | number | boolean | null>,
): void {
  for (const field of sortedChildren(fields)) {
    const value = data[field.key];
    const column = prefix === "" ? field.key : `${prefix}.${field.key}`;
    if (
      field.type === "object" &&
      typeof value === "object" &&
      value !== null &&
      !Array.isArray(value)
    ) {
      flatten(field.children, value, column, out);
    } else if (!isListOfObjects(field) && fieldStorage(field.type) === "data") {
      out[column] = cellOf(value);
    }
  }
}

function isListOfObjects(field: FieldDef): boolean {
  const item = field.children.find((child) => child.key === LIST_ITEM_KEY);
  return field.type === "list" && item !== undefined && item.type === "object";
}

/**
 * The base as spreadsheet sheets (design §4): one sheet per table with
 * `_id`, dot-path columns for Objects, joined cells for lists of scalars and
 * link labels; one more sheet per list-of-objects field keyed by `_parent`.
 */
export function baseSheets(materials: readonly TableMaterial[]): Sheet[] {
  const sheets: Sheet[] = [];
  for (const material of materials) {
    const main: Sheet = { name: material.table.title, rows: [] };
    const lists = material.fields.filter(isListOfObjects);
    const listSheets = lists.map((field) => ({
      field,
      sheet: { name: `${material.table.title}.${field.key}`, rows: [] } as Sheet,
    }));
    for (const row of material.rows) {
      const out: Record<string, string | number | boolean | null> = { _id: row.id };
      flatten(material.fields, row.data, "", out);
      for (const field of material.fields) {
        if (field.type === "link") {
          out[field.key] = (row.links[field.id ?? ""] ?? [])
            .map((link) => link.label ?? "")
            .join(", ");
        }
      }
      main.rows.push(out);
      for (const { field, sheet } of listSheets) {
        const items = row.data[field.key];
        const item = field.children.find((child) => child.key === LIST_ITEM_KEY);
        if (Array.isArray(items) && item !== undefined) {
          for (const [index, entry] of items.entries()) {
            const cells: Record<string, string | number | boolean | null> = {
              _index: index,
              _parent: row.id,
            };
            if (typeof entry === "object" && entry !== null && !Array.isArray(entry)) {
              flatten(item.children, entry, "", cells);
            }
            sheet.rows.push(cells);
          }
        }
      }
    }
    sheets.push(main, ...listSheets.map((entry) => entry.sheet));
  }
  return sheets;
}
