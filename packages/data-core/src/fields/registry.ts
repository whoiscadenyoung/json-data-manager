import type { FieldDef, FieldStorage, FieldType, JsonObject, JsonValue } from "./types.js";
import { FIELD_TYPES, LIST_ITEM_KEY } from "./types.js";

/** Static facts about one field type. */
export interface FieldTypeInfo {
  type: FieldType;
  /** UI label (column-header "change type" menu). */
  label: string;
  storage: FieldStorage;
  /** Config keys copied verbatim to/from JSON Schema keywords of the same name. */
  constraintKeys: readonly string[];
  /** May be a change_field_type source/target (stored, scalar-convertible). */
  convertible: boolean;
}

const NUMERIC_KEYS = ["minimum", "maximum", "default"] as const;
const STRING_KEYS = ["minLength", "maxLength", "pattern", "default"] as const;
const ARRAY_KEYS = ["minItems", "maxItems", "default"] as const;
const DEFAULT_ONLY = ["default"] as const;
const NONE: readonly string[] = [];

function info(
  type: FieldType,
  label: string,
  storage: FieldStorage,
  constraintKeys: readonly string[],
  convertible = storage === "data",
): FieldTypeInfo {
  return { constraintKeys, convertible, label, storage, type };
}

/** The registry (§3.2). The SQL mirror is 0039's field_storage / field_compile. */
export const FIELD_TYPE_INFO: Readonly<Record<FieldType, FieldTypeInfo>> = {
  checkbox: info("checkbox", "Checkbox", "data", DEFAULT_ONLY),
  count: info("count", "Count", "computed", NONE),
  created_by: info("created_by", "Created by", "system", NONE),
  created_time: info("created_time", "Created time", "system", NONE),
  currency: info("currency", "Currency", "data", NUMERIC_KEYS),
  date: info("date", "Date", "data", DEFAULT_ONLY),
  datetime: info("datetime", "Date and time", "data", DEFAULT_ONLY),
  email: info("email", "Email", "data", STRING_KEYS),
  integer: info("integer", "Integer", "data", NUMERIC_KEYS),
  json: info("json", "JSON", "data", NONE),
  link: info("link", "Link to records", "links", NONE),
  list: info("list", "List", "data", ["minItems", "maxItems"]),
  location: info("location", "Location", "geometry", NONE),
  long_text: info("long_text", "Long text", "data", STRING_KEYS),
  lookup: info("lookup", "Lookup", "computed", NONE),
  multi_select: info("multi_select", "Multiple select", "data", ARRAY_KEYS),
  number: info("number", "Number", "data", NUMERIC_KEYS),
  object: info("object", "Object", "data", NONE),
  percent: info("percent", "Percent", "data", NUMERIC_KEYS),
  phone: info("phone", "Phone", "data", STRING_KEYS),
  rich_text: info("rich_text", "Rich text", "data", STRING_KEYS),
  rollup: info("rollup", "Rollup", "computed", NONE),
  single_select: info("single_select", "Single select", "data", DEFAULT_ONLY),
  text: info("text", "Text", "data", STRING_KEYS),
  updated_by: info("updated_by", "Last modified by", "system", NONE),
  updated_time: info("updated_time", "Last modified time", "system", NONE),
  url: info("url", "URL", "data", STRING_KEYS),
  year: info("year", "Year", "data", NUMERIC_KEYS),
  year_list: info("year_list", "Year list", "data", ARRAY_KEYS),
};

export function isFieldType(value: unknown): value is FieldType {
  return typeof value === "string" && (FIELD_TYPES as readonly string[]).includes(value);
}

export function fieldStorage(type: FieldType): FieldStorage {
  return FIELD_TYPE_INFO[type].storage;
}

/**
 * Whether change_field_type accepts `from → to` (0043): both stored; an
 * Object/List may only become JSON (its data is kept as-is).
 */
export function canChangeFieldType(from: FieldType, to: FieldType): boolean {
  if (fieldStorage(from) !== "data" || fieldStorage(to) !== "data") return false;
  if (from === to) return true;
  if (to === "object" || to === "list") return from === "json";
  return true;
}

/** The single item definition of a list field, if any. */
export function listItem(field: FieldDef): FieldDef | undefined {
  return field.children.find((child) => child.key === LIST_ITEM_KEY);
}

/** Children in compile order: position, then key (code-unit order, = SQL `collate "C"`). */
export function sortedChildren(fields: readonly FieldDef[]): FieldDef[] {
  return [...fields].toSorted((a, b) => {
    if (a.position !== b.position) return a.position - b.position;
    if (a.key < b.key) return -1;
    return a.key > b.key ? 1 : 0;
  });
}

export function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Structural JSON equality (object key order ignored). */
export function jsonEqual(a: JsonValue | undefined, b: JsonValue | undefined): boolean {
  if (a === b) return true;
  if (Array.isArray(a)) {
    return Array.isArray(b) && a.length === b.length && a.every((x, i) => jsonEqual(x, b[i]));
  }
  if (isJsonObject(a) && isJsonObject(b)) {
    const keys = Object.keys(a);
    return (
      keys.length === Object.keys(b).length &&
      keys.every((k) => Object.hasOwn(b, k) && jsonEqual(a[k], b[k]))
    );
  }
  return false;
}

/** A field with defaults filled in — handy for tests and import. */
export function makeField(partial: Partial<FieldDef> & Pick<FieldDef, "key" | "type">): FieldDef {
  const defined = Object.fromEntries(
    Object.entries(partial).filter(([, value]) => value !== undefined),
  ) as Partial<FieldDef>;
  return {
    children: [],
    config: {},
    description: null,
    name: partial.key,
    position: 0,
    required: false,
    schemaExtras: {},
    ...defined,
    key: partial.key,
    type: partial.type,
  };
}
