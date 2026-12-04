/**
 * `@caden/data-core/fields` — the Bases field type registry
 * (docs/bases-design.md §3.2/§4). Pure: validate, coerce, format and
 * to/from JSON Schema for every v1 field type. The database mirrors the
 * compiler, validator and coercer in SQL (supabase/migrations/0039, 0043);
 * `conformance.ts` is the shared corpus both implementations must agree on.
 */
export {
  coerceForField,
  coerceNumber,
  coerceValue,
  coerceYear,
  coerceYearList,
  valueToText,
} from "./coerce.js";
export { fieldToJsonSchema, fieldsToJsonSchema } from "./compile.js";
export { COERCE_CORPUS, SCHEMA_CORPUS, VALIDATE_CORPUS } from "./conformance.js";
export type { CoerceCase, SchemaCase, ValidateCase } from "./conformance.js";
export { compressYears, formatValue } from "./format.js";
export { jsonSchemaToField, jsonSchemaToFields } from "./import.js";
export type { SchemaImport } from "./import.js";
export {
  canChangeFieldType,
  FIELD_TYPE_INFO,
  fieldStorage,
  isFieldType,
  jsonEqual,
  listItem,
  makeField,
  sortedChildren,
} from "./registry.js";
export type { FieldTypeInfo } from "./registry.js";
export { fieldTreeFromRows, walkFields } from "./tree.js";
export { FIELD_TYPES, LIST_ITEM_KEY, ROLLUP_FNS } from "./types.js";
export type {
  FieldDef,
  FieldRow,
  FieldStorage,
  FieldType,
  JsonObject,
  JsonValue,
  RollupFn,
  SelectOption,
} from "./types.js";
export { isStoredInData, validateEntryData, validateValue } from "./validate.js";
