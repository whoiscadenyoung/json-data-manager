/**
 * The field-model conformance corpus. Two implementations of the same rules
 * exist — this package (TypeScript) and the database (0039/0043 SQL) — and
 * both must agree on every case here:
 *   - SCHEMA_CORPUS: JSON Schema → fields → JSON Schema round-trips exactly,
 *     and the SQL compiler produces the same schema from the same fields;
 *   - COERCE_CORPUS: `coerceForField` ≡ `field_coerce_for`;
 *   - VALIDATE_CORPUS: `validateValue` ≡ `field_value_error` (valid or not).
 * Shipped (not a test fixture) so the app's parity int test can import it.
 */
import type { FieldType, JsonObject, JsonValue } from "./types.js";

export interface SchemaCase {
  name: string;
  schema: JsonObject;
  /** Expected field type per top-level key (a spot check of the mapping). */
  types: Record<string, FieldType>;
}

export interface CoerceCase {
  type: FieldType;
  config?: JsonObject;
  value: JsonValue;
  expected: JsonValue;
}

export interface ValidateCase {
  type: FieldType;
  config?: JsonObject;
  value: JsonValue;
  valid: boolean;
}

const TARGET = "7d6c9c8e-0000-4000-8000-00000000c0de";
const LINK = "7d6c9c8e-0000-4000-8000-00000000f1e1";
const TARGET_FIELD = "7d6c9c8e-0000-4000-8000-00000000f1e2";

export const SCHEMA_CORPUS: readonly SchemaCase[] = [
  {
    name: "CAV feature table (every scalar type)",
    schema: {
      properties: {
        availability: {
          enum: ["Standard", "Optional", "Package"],
          title: "Availability",
          type: "string",
          "x-options": [
            { color: "green", value: "Standard" },
            { color: "blue", value: "Optional" },
            { color: "amber", value: "Package" },
          ],
        },
        conditions: {
          contentMediaType: "text/markdown",
          description: "Where hands-free driving is permitted.",
          title: "Hands-free conditions",
          type: "string",
        },
        contact: { format: "email", type: "string" },
        founded: { title: "Founded", type: "integer", "x-field": "year" },
        hands_free: { title: "Hands free", type: "boolean" },
        launched: { format: "date", type: "string" },
        links: {
          items: {
            properties: {
              label: { type: "string" },
              url: { format: "uri", type: "string" },
            },
            required: ["url"],
            type: "object",
          },
          title: "Links",
          type: "array",
        },
        model_years: {
          items: { type: "integer" },
          title: "Model years",
          type: "array",
          "x-field": "year-list",
        },
        name: { maxLength: 120, minLength: 1, title: "Name", type: "string" },
        notes: { type: "string", "x-field": "long-text" },
        phone: { type: "string", "x-field": "phone" },
        price: { type: "number", "x-currency": "USD", "x-format": "currency", "x-precision": 2 },
        seats: { maximum: 9, minimum: 1, type: ["integer", "null"] },
        share: { type: "number", "x-format": "percent" },
        specs: {
          properties: {
            battery: { properties: { kwh: { type: "number" } }, type: "object" },
            range_km: { minimum: 0, type: "number" },
          },
          required: ["range_km"],
          type: "object",
        },
        tags: {
          items: { enum: ["ev", "luxury"], type: "string" },
          type: "array",
          uniqueItems: true,
        },
        updated: { format: "date-time", type: "string" },
        website: { format: "uri", type: "string" },
      },
      required: ["name"],
      type: "object",
    },
    types: {
      availability: "single_select",
      conditions: "rich_text",
      contact: "email",
      founded: "year",
      hands_free: "checkbox",
      launched: "date",
      links: "list",
      model_years: "year_list",
      name: "text",
      notes: "long_text",
      phone: "phone",
      price: "currency",
      seats: "integer",
      share: "percent",
      specs: "object",
      tags: "multi_select",
      updated: "datetime",
      website: "url",
    },
  },
  {
    name: "oneOf, $defs, $ref and custom keywords",
    schema: {
      $defs: { Thing: { properties: { id: { type: "string" } }, type: "object" } },
      $schema: "https://json-schema.org/draft/2020-12/schema",
      properties: {
        contact: {
          oneOf: [
            { format: "email", type: "string" },
            { properties: { phone: { type: "string" } }, type: "object" },
          ],
          title: "Contact",
        },
        kind: { enum: ["a", "b"], type: "string", "x-custom": { weight: 3 } },
        legacy: { type: "string", "x-reference": { cardinality: "one", datasetId: TARGET } },
        thing: { $ref: "#/$defs/Thing" },
      },
      title: "Things",
      type: "object",
    },
    types: { contact: "json", kind: "single_select", legacy: "text", thing: "json" },
  },
  {
    name: "conditionals, additionalProperties, patternProperties",
    schema: {
      properties: {
        dims: {
          additionalProperties: false,
          else: { properties: { h: { type: "number" } } },
          if: { properties: { unit: { const: "mm" } } },
          properties: { unit: { type: "string" }, w: { type: "number" } },
          // oxlint-disable-next-line unicorn/no-thenable -- JSON Schema's if/then keyword, not a promise
          then: { properties: { w: { maximum: 10000 } } },
          type: "object",
        },
        extra: { patternProperties: { "^x_": { type: "string" } }, type: "object" },
        matrix: { items: { items: { type: "number" }, type: "array" }, type: "array" },
      },
      type: "object",
    },
    types: { dims: "object", extra: "object", matrix: "list" },
  },
  {
    name: "nullable and near-miss shapes",
    schema: {
      properties: {
        maybe: { enum: ["x", "y", null], type: ["string", "null"] },
        mixed: { type: ["string", "number", "null"] },
        no_null_option: { enum: ["x"], type: ["string", "null"] },
        numbers_enum: { enum: [1, 2], type: "integer" },
        plain_list: { type: "array" },
        plain_object: { type: "object" },
        uuid_text: { format: "uuid", type: "string" },
      },
      required: ["plain_list", "maybe"],
      type: "object",
    },
    types: {
      maybe: "single_select",
      mixed: "json",
      no_null_option: "json",
      numbers_enum: "integer",
      plain_list: "list",
      plain_object: "object",
      uuid_text: "text",
    },
  },
  {
    name: "compiled link, computed and system fields",
    schema: {
      properties: {
        created: {
          format: "date-time",
          readOnly: true,
          type: "string",
          "x-field": "created-time",
        },
        maker: {
          items: { format: "uuid", type: "string" },
          maxItems: 1,
          title: "Manufacturer",
          type: "array",
          "x-link": { dataset: TARGET },
        },
        maker_kind: {
          readOnly: true,
          "x-computed": { link_field_id: LINK, target_field_id: TARGET_FIELD, type: "lookup" },
        },
        maker_count: { readOnly: true, "x-computed": { link_field_id: LINK, type: "count" } },
      },
      type: "object",
    },
    types: { created: "created_time", maker: "link", maker_count: "count", maker_kind: "lookup" },
  },
];

export const COERCE_CORPUS: readonly CoerceCase[] = [
  { expected: "42", type: "text", value: 42 },
  { expected: "true", type: "text", value: true },
  { expected: "a, 1, false", type: "text", value: ["a", 1, false, null, { x: 1 }] },
  { expected: null, type: "text", value: { a: 1 } },
  { expected: "  keep  ", type: "long_text", value: "  keep  " },
  { expected: 1234.5, type: "number", value: "$1,234.50" },
  { expected: 50, type: "percent", value: "50%" },
  { expected: 1, type: "number", value: true },
  { expected: null, type: "number", value: "abc" },
  { expected: 1000, type: "number", value: "1e3" },
  { expected: 3, type: "integer", value: 2.5 },
  { expected: -3, type: "integer", value: -2.5 },
  { expected: 2025, type: "year", value: "MY2025" },
  { expected: 2024, type: "year", value: "2024" },
  { expected: null, type: "year", value: 12345 },
  { expected: true, type: "checkbox", value: "Yes" },
  { expected: false, type: "checkbox", value: "off" },
  { expected: true, type: "checkbox", value: 2 },
  { expected: null, type: "checkbox", value: "maybe" },
  { expected: "EV", type: "single_select", value: "  EV " },
  { expected: "a", type: "single_select", value: [null, "a", "b"] },
  { expected: null, type: "single_select", value: "   " },
  { expected: ["a", "b"], type: "multi_select", value: "a, b; a\nb" },
  { expected: ["x", "1"], type: "multi_select", value: ["x", 1, "x", ""] },
  { expected: ["only"], type: "multi_select", value: "only" },
  {
    config: { options: [{ value: "a" }] },
    expected: ["a"],
    type: "multi_select",
    value: ["a", "b"],
  },
  { config: { options: [{ value: "a" }] }, expected: null, type: "single_select", value: "b" },
  { expected: [2023, 2024, 2025, 2027], type: "year_list", value: "2023-2025, 2027" },
  { expected: [2019, 2020], type: "year_list", value: "2020–2019, 2019, 2020" },
  { expected: [2020, 2021], type: "year_list", value: [2021, "2020", 2021] },
  { expected: [2022], type: "year_list", value: 2022 },
  { expected: "2024-03-05", type: "date", value: "2024-03-05T10:00:00Z" },
  { expected: null, type: "date", value: "2024-13-05" },
  { expected: "2024-03-05T00:00:00Z", type: "datetime", value: "2024-03-05" },
  { expected: "2024-03-05T10:00:00+02:00", type: "datetime", value: "2024-03-05T10:00:00+02:00" },
  { expected: null, type: "datetime", value: 1700000000 },
  { expected: "https://a.example/x", type: "url", value: " https://a.example/x " },
  { expected: null, type: "url", value: "not a url" },
  { expected: "a@b.co", type: "email", value: "a@b.co" },
  { expected: null, type: "email", value: "a@b" },
  { expected: { a: 1 }, type: "json", value: { a: 1 } },
  { expected: null, type: "object", value: [1] },
  { expected: [1], type: "list", value: [1] },
  { expected: null, type: "link", value: "x" },
];

export const VALIDATE_CORPUS: readonly ValidateCase[] = [
  { type: "text", valid: true, value: "hi" },
  { type: "text", valid: false, value: 3 },
  { config: { maxLength: 2 }, type: "text", valid: false, value: "abc" },
  { config: { pattern: "^[a-z]+$" }, type: "text", valid: false, value: "ABC" },
  { type: "number", valid: true, value: 1.5 },
  { type: "number", valid: false, value: "1.5" },
  { type: "integer", valid: false, value: 1.5 },
  { config: { minimum: 0 }, type: "number", valid: false, value: -1 },
  { type: "year", valid: false, value: 0 },
  { type: "year", valid: true, value: 2025 },
  { type: "checkbox", valid: false, value: "true" },
  { config: { options: [{ value: "a" }] }, type: "single_select", valid: true, value: "a" },
  { config: { options: [{ value: "a" }] }, type: "single_select", valid: false, value: "b" },
  { config: { options: [{ value: "a" }] }, type: "multi_select", valid: false, value: ["a", "a"] },
  { config: { options: [{ value: "a" }] }, type: "multi_select", valid: true, value: ["a"] },
  { type: "year_list", valid: true, value: [2023, 2024] },
  { type: "year_list", valid: false, value: [2023, "2024"] },
  { type: "date", valid: true, value: "2024-02-29" },
  { type: "date", valid: false, value: "2024-2-29" },
  { type: "datetime", valid: true, value: "2024-02-29T23:59:59.5Z" },
  { type: "url", valid: true, value: "mailto://x" },
  { type: "email", valid: false, value: "no at" },
  { type: "json", valid: true, value: { anything: [1] } },
  { type: "object", valid: false, value: "x" },
  { config: { maxItems: 1 }, type: "list", valid: false, value: [1, 2] },
  { type: "text", valid: true, value: null },
];
