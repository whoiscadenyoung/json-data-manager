/**
 * Display formatting for a field value (grid cells, tooltips, exports to
 * text). Pure and locale-stable by default (`en-US`).
 */
import { isJsonObject } from "./registry.js";
import type { FieldDef, JsonValue } from "./types.js";

/** `[2023, 2024, 2025, 2027]` → "2023–2025, 2027" (en dash ranges). */
export function compressYears(years: readonly number[]): string {
  const sorted = [...new Set(years)].toSorted((a, b) => a - b);
  const parts: string[] = [];
  let start = sorted[0];
  let prev = start;
  for (const year of [...sorted.slice(1), Number.NaN]) {
    if (year === prev + 1) {
      prev = year;
    } else if (start !== undefined) {
      parts.push(start === prev ? String(start) : `${start}–${prev}`);
      start = year;
      prev = year;
    }
  }
  return parts.join(", ");
}

function formatNumber(field: FieldDef, value: number, locale: string): string {
  const precision = typeof field.config.precision === "number" ? field.config.precision : undefined;
  const digits =
    precision === undefined
      ? {}
      : { maximumFractionDigits: precision, minimumFractionDigits: precision };
  if (field.type === "currency") {
    const currency = typeof field.config.currency === "string" ? field.config.currency : "USD";
    try {
      return new Intl.NumberFormat(locale, { currency, style: "currency", ...digits }).format(
        value,
      );
    } catch {
      return `${value} ${currency}`;
    }
  }
  const text = new Intl.NumberFormat(locale, digits).format(value);
  return field.type === "percent" ? `${text}%` : text;
}

function labelsOf(value: JsonValue[]): string {
  return value
    .map((v) => (isJsonObject(v) && typeof v.label === "string" ? v.label : formatScalar(v)))
    .join(", ");
}

function formatScalar(value: JsonValue): string {
  if (value === null) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return JSON.stringify(value);
}

type Formatter = (field: FieldDef, value: JsonValue, locale: string) => string;

const asNumber: Formatter = (field, value, locale) =>
  typeof value === "number" ? formatNumber(field, value, locale) : formatScalar(value);

const FORMATTERS: Partial<Record<FieldDef["type"], Formatter>> = {
  checkbox: (_field, value) => (value === true ? "Yes" : "No"),
  currency: asNumber,
  list: (_field, value) => (Array.isArray(value) ? `${value.length} items` : formatScalar(value)),
  number: asNumber,
  object: (_field, value) =>
    isJsonObject(value) ? `${Object.keys(value).length} fields` : formatScalar(value),
  percent: asNumber,
  year_list: (_field, value) =>
    Array.isArray(value) ? compressYears(value.filter((v) => typeof v === "number")) : "",
};

/**
 * A value as display text. Link and lookup values are the resolved arrays
 * `table_rows` returns (`[{id, label}]` / values).
 */
export function formatValue(
  field: FieldDef,
  value: JsonValue | undefined,
  locale = "en-US",
): string {
  if (value === undefined || value === null) return "";
  const format = FORMATTERS[field.type];
  if (format !== undefined) return format(field, value, locale);
  return Array.isArray(value) ? labelsOf(value) : formatScalar(value);
}
