import { compressYears } from "@caden/data-core/fields";

/**
 * The year-list editor's model (Bases phase 5, #376; design §2/§3.2): a
 * year list is stored as sorted integers (`[2023, 2024, 2025, 2027]`), entered
 * as a range plus exceptions, shown compressed ("2023–2025, 2027").
 */

/** A year list as the editor shows it: the span it covers and the years missing inside it. */
export interface YearRange {
  from: number;
  to: number;
  /** Years inside from..to that are NOT in the list. */
  exceptions: number[];
}

/** The widest span a range may cover (matches data-core's range coercion cap). */
export const MAX_SPAN = 200;

/** Sorted unique years. */
export function normalizeYears(years: readonly number[]): number[] {
  return [...new Set(years.filter((year) => Number.isInteger(year)))].toSorted((a, b) => a - b);
}

/** Stored years → range + exceptions (null = empty list). */
export function rangeOf(years: readonly number[]): YearRange | null {
  const sorted = normalizeYears(years);
  const from = sorted[0];
  const to = sorted.at(-1);
  if (from === undefined || to === undefined) {
    return null;
  }
  const have = new Set(sorted);
  const exceptions: number[] = [];
  for (let year = from; year <= to; year += 1) {
    if (!have.has(year)) {
      exceptions.push(year);
    }
  }
  return { exceptions, from, to };
}

/** Range + exceptions → stored years (null = an invalid range). */
export function yearsOf(range: YearRange): number[] | null {
  const { from, to } = range;
  if (!Number.isInteger(from) || !Number.isInteger(to) || from > to || to - from > MAX_SPAN) {
    return null;
  }
  const skip = new Set(range.exceptions);
  const years: number[] = [];
  for (let year = from; year <= to; year += 1) {
    if (!skip.has(year)) {
      years.push(year);
    }
  }
  return years;
}

/** Toggle one year in a list (an exception chip click). */
export function toggleYear(years: readonly number[], year: number): number[] {
  return years.includes(year)
    ? years.filter((candidate) => candidate !== year)
    : normalizeYears([...years, year]);
}

/** The compressed display ("2023–2025, 2027"), empty for no years. */
export function yearsLabel(years: readonly number[]): string {
  return compressYears(normalizeYears(years));
}
