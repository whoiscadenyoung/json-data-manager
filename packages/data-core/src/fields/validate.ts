/**
 * Validation: `null` when a value fits its field, else a message. Exact
 * mirror of 0039's `field_value_error` / `entry_data_error` (the database
 * re-validates every base-table row write). JSON null always passes —
 * `required` is an export-schema property, not a cell constraint.
 */
import { DATE_RE, DATETIME_RE, EMAIL_RE, URL_RE } from "./coerce.js";
import { fieldStorage, isJsonObject, listItem } from "./registry.js";
import type { FieldDef, JsonObject, JsonValue } from "./types.js";

function num(config: JsonObject, key: string): number | undefined {
  const value = config[key];
  if (typeof value === "number") return value;
  if (typeof value === "string" && value.trim() !== "" && !Number.isNaN(Number(value))) {
    return Number(value);
  }
  return undefined;
}

function optionValues(field: FieldDef): JsonValue[] {
  const options = field.config.options;
  if (!Array.isArray(options)) return [];
  return options.map((o) => (isJsonObject(o) ? (o.value ?? null) : null));
}

const STRING_FORMATS: Partial<Record<FieldDef["type"], [RegExp, string]>> = {
  date: [DATE_RE, "expected a date (YYYY-MM-DD)"],
  datetime: [DATETIME_RE, "expected an ISO date-time"],
  email: [EMAIL_RE, "expected an email address"],
  url: [URL_RE, "expected a URL"],
};

function stringError(field: FieldDef, value: JsonValue): string | null {
  const name = field.name;
  if (typeof value !== "string") return `${name}: expected text`;
  const format = STRING_FORMATS[field.type];
  if (format !== undefined && !format[0].test(value)) return `${name}: ${format[1]}`;
  if (field.type === "single_select" && !optionValues(field).includes(value)) {
    return `${name}: "${value}" is not an option`;
  }
  return stringConstraintError(field, value);
}

function stringConstraintError(field: FieldDef, value: string): string | null {
  const name = field.name;
  const length = Array.from(value).length;
  const min = num(field.config, "minLength");
  const max = num(field.config, "maxLength");
  if (min !== undefined && length < min) return `${name}: shorter than ${min} characters`;
  if (max !== undefined && length > max) return `${name}: longer than ${max} characters`;
  const pattern = field.config.pattern;
  if (typeof pattern === "string" && !new RegExp(pattern).test(value)) {
    return `${name}: does not match the pattern`;
  }
  return null;
}

function numberError(field: FieldDef, value: JsonValue): string | null {
  const name = field.name;
  if (typeof value !== "number") return `${name}: expected a number`;
  const whole = field.type === "integer" || field.type === "year";
  if (whole && !Number.isInteger(value)) return `${name}: expected a whole number`;
  if (field.type === "year" && (value < 1 || value > 9999)) return `${name}: expected a year`;
  return rangeError(field, value);
}

function rangeError(field: FieldDef, value: number): string | null {
  const min = num(field.config, "minimum");
  const max = num(field.config, "maximum");
  if (min !== undefined && value < min) return `${field.name}: less than ${min}`;
  if (max !== undefined && value > max) return `${field.name}: greater than ${max}`;
  return null;
}

function hasDuplicates(values: JsonValue[]): boolean {
  const seen = new Set(values.map((v) => JSON.stringify(v)));
  return seen.size !== values.length;
}

function isYear(value: JsonValue): boolean {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 9999;
}

function arrayItemsError(field: FieldDef, value: JsonValue[]): string | null {
  const name = field.name;
  if (field.type === "multi_select") {
    const allowed = optionValues(field);
    const bad = value.find((v) => typeof v !== "string" || !allowed.includes(v));
    if (bad === undefined) return null;
    return `${name}: "${typeof bad === "string" ? bad : JSON.stringify(bad)}" is not an option`;
  }
  if (field.type === "year_list") {
    return value.every(isYear) ? null : `${name}: expected a list of years`;
  }
  const item = listItem(field);
  if (item === undefined) return null;
  for (const element of value) {
    const error = validateValue(item, element);
    if (error !== null) return error;
  }
  return null;
}

function arrayError(field: FieldDef, value: JsonValue): string | null {
  const name = field.name;
  if (!Array.isArray(value)) return `${name}: expected a list`;
  const min = num(field.config, "minItems");
  const max = num(field.config, "maxItems");
  if (min !== undefined && value.length < min) return `${name}: fewer than ${min} items`;
  if (max !== undefined && value.length > max) return `${name}: more than ${max} items`;
  if ((field.type === "multi_select" || field.type === "year_list") && hasDuplicates(value)) {
    return `${name}: duplicate items`;
  }
  return arrayItemsError(field, value);
}

function objectError(field: FieldDef, value: JsonValue): string | null {
  if (!isJsonObject(value)) return `${field.name}: expected an object`;
  for (const [key, child] of Object.entries(value)) {
    const def = field.children.find((c) => c.key === key);
    if (def === undefined) return `${field.name}: unknown field "${key}"`;
    const error = validateValue(def, child);
    if (error !== null) return error;
  }
  return null;
}

type Check = (field: FieldDef, value: JsonValue) => string | null;

const CHECKS: Partial<Record<FieldDef["type"], Check>> = {
  checkbox: (field, value) =>
    typeof value === "boolean" ? null : `${field.name}: expected true or false`,
  currency: numberError,
  date: stringError,
  datetime: stringError,
  email: stringError,
  integer: numberError,
  json: () => null,
  list: arrayError,
  long_text: stringError,
  multi_select: arrayError,
  number: numberError,
  object: objectError,
  percent: numberError,
  phone: stringError,
  rich_text: stringError,
  single_select: stringError,
  text: stringError,
  url: stringError,
  year: numberError,
  year_list: arrayError,
};

/** One value against its field (recursing into objects and list items). */
export function validateValue(field: FieldDef, value: JsonValue | undefined): string | null {
  if (value === undefined || value === null) return null;
  const check = CHECKS[field.type];
  if (check === undefined) return `${field.name}: a ${field.type} field stores nothing in row data`;
  return check(field, value);
}

/** A whole row's `data` against the table's top-level fields. */
export function validateEntryData(fields: readonly FieldDef[], data: JsonValue): string | null {
  if (!isJsonObject(data)) return "Row data must be a JSON object.";
  for (const [key, value] of Object.entries(data)) {
    const field = fields.find((f) => f.key === key);
    if (field === undefined) return `Unknown field "${key}".`;
    const error = validateValue(field, value);
    if (error !== null) return error;
  }
  return null;
}

/** Whether a field type keeps its value in entry `data`. */
export function isStoredInData(field: FieldDef): boolean {
  return fieldStorage(field.type) === "data";
}
