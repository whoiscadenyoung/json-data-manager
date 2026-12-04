/**
 * Fields → JSON Schema 2020-12 (docs/bases-design.md §4). Standard keywords
 * first, our semantics in `x-` keywords. This is the exact mirror of 0039's
 * `field_compile` / `dataset_compile_schema` — the database keeps
 * `datasets.json_schema` as this projection, and the parity int test pins the
 * two together.
 */
import { FIELD_TYPE_INFO, isJsonObject, listItem, sortedChildren } from "./registry.js";
import type { FieldDef, FieldType, JsonObject, JsonValue } from "./types.js";

const TYPE_BASE: Readonly<Record<FieldType, JsonObject>> = {
  checkbox: { type: "boolean" },
  count: { readOnly: true },
  created_by: { format: "uuid", readOnly: true, type: "string", "x-field": "created-by" },
  created_time: { format: "date-time", readOnly: true, type: "string", "x-field": "created-time" },
  currency: { type: "number", "x-format": "currency" },
  date: { format: "date", type: "string" },
  datetime: { format: "date-time", type: "string" },
  email: { format: "email", type: "string" },
  integer: { type: "integer" },
  json: {},
  link: { items: { format: "uuid", type: "string" }, type: "array" },
  list: { type: "array" },
  location: { type: "object", "x-field": "location" },
  long_text: { type: "string", "x-field": "long-text" },
  lookup: { readOnly: true },
  multi_select: { type: "array", uniqueItems: true },
  number: { type: "number" },
  object: { type: "object" },
  percent: { type: "number", "x-format": "percent" },
  phone: { type: "string", "x-field": "phone" },
  rich_text: { contentMediaType: "text/markdown", type: "string" },
  rollup: { readOnly: true },
  single_select: { type: "string" },
  text: { type: "string" },
  updated_by: { format: "uuid", readOnly: true, type: "string", "x-field": "updated-by" },
  updated_time: { format: "date-time", readOnly: true, type: "string", "x-field": "updated-time" },
  url: { format: "uri", type: "string" },
  year: { type: "integer", "x-field": "year" },
  year_list: { items: { type: "integer" }, type: "array", "x-field": "year-list" },
};

function optionsOf(config: JsonObject): JsonValue[] {
  const options = config.options;
  return Array.isArray(options) ? options : [];
}

function selectKeywords(field: FieldDef): JsonObject {
  const options = optionsOf(field.config);
  const values: JsonValue[] = options.map((o) => (isJsonObject(o) ? (o.value ?? null) : null));
  const out: JsonObject = {};
  if (field.type === "single_select") {
    out.enum = field.config.nullable === true ? [...values, null] : values;
  } else {
    out.items = { enum: values, type: "string" };
  }
  if (options.some((o) => isJsonObject(o) && Object.keys(o).some((k) => k !== "value"))) {
    out["x-options"] = options;
  }
  return out;
}

function numberKeywords(field: FieldDef): JsonObject {
  const c = field.config;
  const out: JsonObject = {};
  if (c.precision !== undefined) out["x-precision"] = c.precision;
  if (field.type === "currency" && c.currency !== undefined) out["x-currency"] = c.currency;
  return out;
}

function linkKeywords(field: FieldDef): JsonObject {
  const out: JsonObject = { "x-link": { dataset: field.config.target_dataset_id ?? null } };
  if (field.config.allow_multiple === false) out.maxItems = 1;
  return out;
}

function computedKeywords(field: FieldDef): JsonObject {
  const { nullable: _nullable, ...rest } = field.config;
  return { "x-computed": { type: field.type, ...rest } };
}

const TYPE_KEYWORDS: Partial<Record<FieldType, (field: FieldDef) => JsonObject>> = {
  count: computedKeywords,
  currency: numberKeywords,
  link: linkKeywords,
  lookup: computedKeywords,
  multi_select: selectKeywords,
  number: numberKeywords,
  percent: numberKeywords,
  rollup: computedKeywords,
  single_select: selectKeywords,
};

function typeKeywords(field: FieldDef): JsonObject {
  const build = TYPE_KEYWORDS[field.type];
  return build === undefined ? {} : build(field);
}

function childKeywords(field: FieldDef): JsonObject {
  const out: JsonObject = {};
  if (field.type === "object") {
    const properties: JsonObject = {};
    const required: JsonValue[] = [];
    for (const child of sortedChildren(field.children)) {
      properties[child.key] = fieldToJsonSchema(child);
      if (child.required) required.push(child.key);
    }
    if (Object.keys(properties).length > 0) out.properties = properties;
    if (required.length > 0) out.required = required;
  } else if (field.type === "list") {
    const item = listItem(field);
    if (item !== undefined) out.items = fieldToJsonSchema(item);
  }
  return out;
}

/** One field (and its subtree) → its JSON Schema property. */
export function fieldToJsonSchema(field: FieldDef): JsonObject {
  const schema: JsonObject = { ...TYPE_BASE[field.type], ...typeKeywords(field) };
  for (const key of FIELD_TYPE_INFO[field.type].constraintKeys) {
    const value = field.config[key];
    if (value !== undefined) schema[key] = value;
  }
  Object.assign(schema, childKeywords(field));
  if (field.config.nullable === true && typeof schema.type === "string") {
    schema.type = [schema.type, "null"];
  }
  if (field.name !== field.key) schema.title = field.name;
  if (field.description !== null && field.description !== "") {
    schema.description = field.description;
  }
  return { ...schema, ...field.schemaExtras };
}

/** A table's top-level fields → its root schema (+ root-level extras). */
export function fieldsToJsonSchema(
  fields: readonly FieldDef[],
  extras: JsonObject = {},
): JsonObject {
  const properties: JsonObject = {};
  const required: JsonValue[] = [];
  for (const field of sortedChildren(fields)) {
    properties[field.key] = fieldToJsonSchema(field);
    if (field.required) required.push(field.key);
  }
  const root: JsonObject = { properties, type: "object" };
  if (required.length > 0) root.required = required;
  return { ...root, ...extras };
}
