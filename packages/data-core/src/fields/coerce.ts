/**
 * Coercion: any JSON value → a value of the target field type, or `null`
 * (meaning "drop the value"). Used for change-type previews, paste and import.
 * Exact mirror of 0039's `field_coerce` and 0043's `field_coerce_for`; the
 * parity int test runs the conformance corpus through both.
 */
import { isJsonObject } from "./registry.js";
import type { FieldType, JsonObject, JsonValue } from "./types.js";

export const DATE_RE = /^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$/;
export const DATETIME_RE =
  /^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])T([01][0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9](\.[0-9]+)?)?(Z|[+-]([01][0-9]|2[0-3]):[0-5][0-9])$/;
export const URL_RE = /^[A-Za-z][A-Za-z0-9+.-]*:\/\/\S+$/;
export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const NUMBER_TEXT_RE = /^[+-]?([0-9]+\.?[0-9]*|\.[0-9]+)([eE][+-]?[0-9]+)?$/;
const STRIP_RE = /[\s,$€£%]/g;
const YEAR_RANGE_RE = /^([0-9]{4})\s*[-–]\s*([0-9]{4})$/;
const TRUTHY = new Set(["true", "yes", "y", "1", "checked", "x", "on"]);
const FALSY = new Set(["false", "no", "n", "0", "", "off", "unchecked"]);

function isScalar(value: JsonValue): value is string | number | boolean {
  return typeof value === "string" || typeof value === "number" || typeof value === "boolean";
}

/** A value's text form (arrays join their scalars with ", "); objects have none. */
export function valueToText(value: JsonValue): string | null {
  if (isScalar(value)) return String(value);
  if (Array.isArray(value)) {
    const joined = value.filter(isScalar).map(String).join(", ");
    return joined === "" ? null : joined;
  }
  return null;
}

export function coerceNumber(value: JsonValue): number | null {
  if (typeof value === "number") return value;
  if (typeof value === "boolean") return value ? 1 : 0;
  if (typeof value === "string") {
    const stripped = value.replace(STRIP_RE, "");
    return NUMBER_TEXT_RE.test(stripped) ? Number(stripped) : null;
  }
  return null;
}

/** Round half away from zero (Postgres `round(numeric)`). */
function roundHalfAway(n: number): number {
  return Math.sign(n) * Math.round(Math.abs(n));
}

export function coerceYear(value: JsonValue): number | null {
  let n = coerceNumber(value);
  if (n === null && typeof value === "string") {
    const match = /([0-9]{4})/.exec(value);
    if (match !== null) n = Number(match[1]);
  }
  if (n === null) return null;
  const year = roundHalfAway(n);
  return year >= 1 && year <= 9999 ? year : null;
}

function coerceCheckbox(value: JsonValue): boolean | null {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  if (typeof value === "string") {
    const text = value.trim().toLowerCase();
    if (TRUTHY.has(text)) return true;
    if (FALSY.has(text)) return false;
  }
  return null;
}

function coerceSingleSelect(value: JsonValue): string | null {
  if (Array.isArray(value)) {
    const first = value.find(isScalar);
    return first === undefined ? null : coerceSingleSelect(first);
  }
  const text = valueToText(value);
  if (text === null) return null;
  const trimmed = text.trim();
  return trimmed === "" ? null : trimmed;
}

function uniqueNonEmpty(parts: string[]): string[] | null {
  const out: string[] = [];
  for (const part of parts) {
    const trimmed = part.trim();
    if (trimmed !== "" && !out.includes(trimmed)) out.push(trimmed);
  }
  return out.length > 0 ? out : null;
}

function coerceMultiSelect(value: JsonValue): string[] | null {
  if (Array.isArray(value)) return uniqueNonEmpty(value.filter(isScalar).map(String));
  if (typeof value === "string") return uniqueNonEmpty(value.split(/[,;\n]/));
  const text = valueToText(value);
  return text === null ? null : uniqueNonEmpty([text]);
}

function yearsOfToken(token: string): (number | null)[] {
  const range = YEAR_RANGE_RE.exec(token);
  if (range === null) return [coerceYear(token)];
  const a = Number(range[1]);
  const b = Number(range[2]);
  if (a > b || b - a > 200) return [];
  return Array.from({ length: b - a + 1 }, (_, i) => a + i);
}

export function coerceYearList(value: JsonValue): number[] | null {
  let years: (number | null)[];
  if (Array.isArray(value)) years = value.map(coerceYear);
  else if (typeof value === "string")
    years = value.split(/[,;]/).flatMap((t) => yearsOfToken(t.trim()));
  else years = [coerceYear(value)];
  const unique = [...new Set(years.filter((y): y is number => y !== null))].toSorted(
    (x, y) => x - y,
  );
  return unique.length > 0 ? unique : null;
}

function coerceDate(value: JsonValue): string | null {
  if (typeof value !== "string") return null;
  let text = value.trim();
  if (/^[0-9]{4}-[0-9]{2}-[0-9]{2}T/.test(text)) text = text.slice(0, 10);
  return DATE_RE.test(text) ? text : null;
}

function coerceDatetime(value: JsonValue): string | null {
  if (typeof value !== "string") return null;
  const text = value.trim();
  if (DATE_RE.test(text)) return `${text}T00:00:00Z`;
  return DATETIME_RE.test(text) ? text : null;
}

function matching(value: JsonValue, re: RegExp): string | null {
  const text = valueToText(value);
  if (text === null) return null;
  const trimmed = text.trim();
  return re.test(trimmed) ? trimmed : null;
}

type Coercer = (value: JsonValue) => JsonValue;

const COERCERS: Partial<Record<FieldType, Coercer>> = {
  checkbox: coerceCheckbox,
  currency: coerceNumber,
  date: coerceDate,
  datetime: coerceDatetime,
  email: (v) => matching(v, EMAIL_RE),
  integer: (v) => {
    const n = coerceNumber(v);
    return n === null ? null : roundHalfAway(n);
  },
  json: (v) => v,
  list: (v) => (Array.isArray(v) ? v : null),
  long_text: valueToText,
  multi_select: coerceMultiSelect,
  number: coerceNumber,
  object: (v) => (isJsonObject(v) ? v : null),
  percent: coerceNumber,
  phone: valueToText,
  rich_text: valueToText,
  single_select: coerceSingleSelect,
  text: valueToText,
  url: (v) => matching(v, URL_RE),
  year: coerceYear,
  year_list: coerceYearList,
};

/** Coerce to `type`; `null` = no usable value. Link/computed/system types → null. */
export function coerceValue(value: JsonValue | undefined, type: FieldType): JsonValue {
  if (value === undefined || value === null) return null;
  const coercer = COERCERS[type];
  return coercer === undefined ? null : coercer(value);
}

function optionValues(config: JsonObject): JsonValue[] {
  const options = config.options;
  if (!Array.isArray(options)) return [];
  return options.map((o) => (isJsonObject(o) ? (o.value ?? null) : null));
}

/**
 * Coerce for a field config: like `coerceValue`, then — when the config
 * carries `options` — drop select values that are not options.
 */
export function coerceForField(
  value: JsonValue | undefined,
  type: FieldType,
  config: JsonObject = {},
): JsonValue {
  const coerced = coerceValue(value, type);
  if (coerced === null || !Object.hasOwn(config, "options")) return coerced;
  if (type !== "single_select" && type !== "multi_select") return coerced;
  const allowed = optionValues(config);
  if (type === "single_select") return allowed.includes(coerced) ? coerced : null;
  const kept = Array.isArray(coerced) ? coerced.filter((v) => allowed.includes(v)) : [];
  return kept.length > 0 ? kept : null;
}
