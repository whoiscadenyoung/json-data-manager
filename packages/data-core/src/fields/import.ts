/**
 * JSON Schema → fields, losslessly (docs/bases-design.md §4).
 *
 * The guarantee: `fieldsToJsonSchema(jsonSchemaToFields(s))` deep-equals `s`
 * for every property schema. Each property is mapped to the closest modelled
 * type, then verified by recompiling it:
 *   - keywords the compiler does not emit are kept verbatim in
 *     `schemaExtras` (`oneOf`, `$defs`, `if/then`, custom `x-` keywords…);
 *   - a `required` list the field flags can't reproduce exactly (order,
 *     unknown names) is kept in extras too (extras win on merge);
 *   - if the compiler would emit a keyword the source lacks, or emits a
 *     different value, the property falls back to a `json` field whose
 *     extras hold the whole schema (the grid edits it as raw JSON).
 * Root normalisation: the root always compiles with `type: "object"` and a
 * `properties` object; every other root keyword lands in the root extras.
 */
import { fieldToJsonSchema, fieldsToJsonSchema } from "./compile.js";
import { FIELD_TYPE_INFO, isFieldType, isJsonObject, jsonEqual, makeField } from "./registry.js";
import type { FieldDef, FieldType, JsonObject, JsonValue } from "./types.js";
import { LIST_ITEM_KEY } from "./types.js";

export interface SchemaImport {
  fields: FieldDef[];
  /** Root-level keywords other than type/properties (→ `datasets.schema_extras`). */
  extras: JsonObject;
}

const X_FIELD_TYPES: Readonly<Record<string, FieldType>> = {
  "created-by": "created_by",
  "created-time": "created_time",
  location: "location",
  "long-text": "long_text",
  phone: "phone",
  "updated-by": "updated_by",
  "updated-time": "updated_time",
  year: "year",
  "year-list": "year_list",
};

const STRING_FORMATS: Readonly<Record<string, FieldType>> = {
  date: "date",
  "date-time": "datetime",
  email: "email",
  uri: "url",
};

const COMPUTED = new Set<string>(["count", "lookup", "rollup"]);

interface Candidate {
  type: FieldType;
  config: JsonObject;
  children: FieldDef[];
}

/** `type` (with a trailing "null" for nullable) → [base type, nullable]. */
function baseType(schema: JsonObject): [string | undefined, boolean] {
  const t = schema.type;
  if (typeof t === "string") return [t, false];
  if (Array.isArray(t) && t.length === 2 && typeof t[0] === "string" && t[1] === "null") {
    return [t[0], true];
  }
  return [undefined, false];
}

function stringEnum(
  values: JsonValue | undefined,
  allowTrailingNull: boolean,
): string[] | undefined {
  if (!Array.isArray(values)) return undefined;
  const body = allowTrailingNull && values.at(-1) === null ? values.slice(0, -1) : values;
  return body.every((v): v is string => typeof v === "string") ? body : undefined;
}

function selectOptions(values: string[], xOptions: JsonValue | undefined): JsonValue[] {
  if (
    Array.isArray(xOptions) &&
    xOptions.length === values.length &&
    xOptions.every((o, i) => isJsonObject(o) && o.value === values[i])
  ) {
    return xOptions;
  }
  return values.map((value) => ({ value }));
}

function stringCandidate(schema: JsonObject, nullable: boolean): Candidate {
  if (schema.contentMediaType === "text/markdown") {
    return { children: [], config: {}, type: "rich_text" };
  }
  const format = typeof schema.format === "string" ? STRING_FORMATS[schema.format] : undefined;
  if (format !== undefined) return { children: [], config: {}, type: format };
  const values = stringEnum(schema.enum, nullable);
  if (values !== undefined) {
    return {
      children: [],
      config: { options: selectOptions(values, schema["x-options"]) },
      type: "single_select",
    };
  }
  return { children: [], config: {}, type: "text" };
}

function numberCandidate(schema: JsonObject): Candidate {
  const config: JsonObject = {};
  if (schema["x-precision"] !== undefined) config.precision = schema["x-precision"];
  if (schema["x-format"] === "currency") {
    if (schema["x-currency"] !== undefined) config.currency = schema["x-currency"];
    return { children: [], config, type: "currency" };
  }
  return { children: [], config, type: schema["x-format"] === "percent" ? "percent" : "number" };
}

function arrayCandidate(schema: JsonObject): Candidate {
  const items = schema.items;
  if (schema.uniqueItems === true && isJsonObject(items) && items.type === "string") {
    const values = stringEnum(items.enum, false);
    if (values !== undefined) {
      return {
        children: [],
        config: { options: selectOptions(values, schema["x-options"]) },
        type: "multi_select",
      };
    }
  }
  const children = items === undefined ? [] : [jsonSchemaToField(LIST_ITEM_KEY, items, 0)];
  return { children, config: {}, type: "list" };
}

function objectCandidate(schema: JsonObject): Candidate {
  const properties = isJsonObject(schema.properties) ? schema.properties : {};
  const required = new Set(
    Array.isArray(schema.required) ? schema.required.filter((r) => typeof r === "string") : [],
  );
  const children = Object.entries(properties).map(([key, sub], index) => {
    const child = jsonSchemaToField(key, sub, index);
    child.required = required.has(key);
    return child;
  });
  return { children, config: {}, type: "object" };
}

function annotatedCandidate(schema: JsonObject): Candidate | undefined {
  const computed = schema["x-computed"];
  if (isJsonObject(computed) && isFieldType(computed.type) && COMPUTED.has(computed.type)) {
    const { type: _type, ...config } = computed;
    return { children: [], config, type: computed.type };
  }
  const link = schema["x-link"];
  if (isJsonObject(link)) {
    const config: JsonObject = { target_dataset_id: link.dataset ?? null };
    if (schema.maxItems === 1) config.allow_multiple = false;
    return { children: [], config, type: "link" };
  }
  const xField =
    typeof schema["x-field"] === "string" ? X_FIELD_TYPES[schema["x-field"]] : undefined;
  if (xField !== undefined) return { children: [], config: {}, type: xField };
  return undefined;
}

function candidateOf(schema: JsonObject): Candidate {
  const annotated = annotatedCandidate(schema);
  if (annotated !== undefined) return annotated;
  const [type, nullable] = baseType(schema);
  switch (type) {
    case "string":
      return stringCandidate(schema, nullable);
    case "number":
      return numberCandidate(schema);
    case "integer":
      return { children: [], config: {}, type: "integer" };
    case "boolean":
      return { children: [], config: {}, type: "checkbox" };
    case "array":
      return arrayCandidate(schema);
    case "object":
      return objectCandidate(schema);
    default:
      return { children: [], config: {}, type: "json" };
  }
}

function withSchemaConfig(candidate: Candidate, schema: JsonObject): JsonObject {
  const config = { ...candidate.config };
  for (const key of FIELD_TYPE_INFO[candidate.type].constraintKeys) {
    if (schema[key] !== undefined) config[key] = schema[key];
  }
  if (baseType(schema)[1]) config.nullable = true;
  return config;
}

function jsonFallback(key: string, schema: JsonObject, position: number): FieldDef {
  const { title, description, ...rest } = schema;
  const extras: JsonObject = { ...rest };
  if (title !== undefined && typeof title !== "string") extras.title = title;
  if (description !== undefined && typeof description !== "string")
    extras.description = description;
  return makeField({
    description: typeof description === "string" && description !== "" ? description : null,
    key,
    name: typeof title === "string" ? title : key,
    position,
    schemaExtras: extras,
    type: "json",
  });
}

/** Verify the candidate field; compute its extras or fall back to `json`. */
function settle(field: FieldDef, schema: JsonObject, position: number): FieldDef {
  const compiled = fieldToJsonSchema(field);
  for (const key of Object.keys(compiled)) {
    if (!Object.hasOwn(schema, key)) return jsonFallback(field.key, schema, position);
  }
  const extras: JsonObject = {};
  for (const [key, value] of Object.entries(schema)) {
    if (!Object.hasOwn(compiled, key)) {
      extras[key] = value;
    } else if (!jsonEqual(compiled[key], value)) {
      if (key !== "required") return jsonFallback(field.key, schema, position);
      extras[key] = value;
    }
  }
  return { ...field, schemaExtras: extras };
}

/** One property schema → a field (with its subtree). */
export function jsonSchemaToField(key: string, schema: JsonValue, position: number): FieldDef {
  if (!isJsonObject(schema)) {
    // Boolean schemas (`true`/`false`) have no object form to keep; `true` ≡ {}.
    return makeField({ key, position, type: "json" });
  }
  const candidate = candidateOf(schema);
  const field = makeField({
    children: candidate.children,
    config: withSchemaConfig(candidate, schema),
    description:
      typeof schema.description === "string" && schema.description !== ""
        ? schema.description
        : null,
    key,
    name: typeof schema.title === "string" ? schema.title : key,
    position,
    type: candidate.type,
  });
  return settle(field, schema, position);
}

/** A table's root schema → its top-level fields + root extras. */
export function jsonSchemaToFields(schema: JsonObject): SchemaImport {
  const root = objectCandidate(schema);
  const extras: JsonObject = {};
  for (const [key, value] of Object.entries(schema)) {
    if (key !== "type" && key !== "properties" && key !== "required") extras[key] = value;
  }
  const compiled = fieldsToJsonSchema(root.children);
  if (schema.required !== undefined && !jsonEqual(compiled.required, schema.required)) {
    extras.required = schema.required;
  }
  return { extras, fields: root.children };
}
