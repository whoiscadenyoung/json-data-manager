/**
 * Field model types for Bases (docs/bases-design.md §3). A base table's shape
 * is a tree of fields; entry `data` is plain nested JSON keyed by field keys.
 */

export type JsonValue = null | boolean | number | string | JsonValue[] | JsonObject;
export interface JsonObject {
  [key: string]: JsonValue;
}

/** Every v1 field type (§3.2). Mirrors the `fields.type` CHECK in 0039. */
export const FIELD_TYPES = [
  "text",
  "long_text",
  "rich_text",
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
  "object",
  "list",
  "json",
  "link",
  "lookup",
  "rollup",
  "count",
  "location",
  "created_time",
  "updated_time",
  "created_by",
  "updated_by",
] as const;

export type FieldType = (typeof FIELD_TYPES)[number];

/** Where a field's value lives. */
export type FieldStorage = "data" | "links" | "computed" | "system" | "geometry";

/** The reserved key of a list field's single child, its item definition. */
export const LIST_ITEM_KEY = "[]";

/** One select option (`config.options[]`). */
export interface SelectOption {
  value: string;
  color?: string;
}

/** Rollup aggregate functions (`config.fn`), as `table_rows` computes them. */
export const ROLLUP_FNS = [
  "sum",
  "avg",
  "min",
  "max",
  "count_values",
  "count_unique",
  "array_unique",
  "concat",
  "earliest",
  "latest",
] as const;
export type RollupFn = (typeof ROLLUP_FNS)[number];

/**
 * A field as a tree node. `key` is the immutable jsonb key, `name` the
 * display name; `config` holds per-type settings; `schemaExtras` keeps
 * unmodelled JSON Schema keywords verbatim (§4).
 */
export interface FieldDef {
  id?: string;
  key: string;
  name: string;
  type: FieldType;
  config: JsonObject;
  required: boolean;
  description: string | null;
  schemaExtras: JsonObject;
  position: number;
  children: FieldDef[];
}

/** A `public.fields` row as PostgREST returns it. */
export interface FieldRow {
  id: string;
  dataset_id: string;
  parent_field_id: string | null;
  key: string;
  name: string;
  type: FieldType;
  config: JsonObject;
  position: number;
  required: boolean;
  description: string | null;
  schema_extras: JsonObject;
}
