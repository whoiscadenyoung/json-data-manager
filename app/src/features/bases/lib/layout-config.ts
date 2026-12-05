import type { JsonObject, JsonValue } from "@caden/data-core/fields";

import type { RowFilter, RowSort } from "@/lib/store/bases";

/**
 * A table layout's view state (Bases phase 8, #379; design §5): what
 * `table_layouts.config` stores and the grid/gallery/kanban read. Pure.
 *
 *   grid    — visible fields (hidden ids), widths, sort, filters, expanded
 *             Objects, group-by field
 *   gallery — + the card's cover (a URL field) and its shown fields
 *   kanban  — + the single-select field whose options are the columns
 *
 * `table_rows(p_layout)` already reads `filters` and `sort` from the config,
 * so a saved layout filters server-side the same way.
 */
export interface LayoutConfig {
  hidden: string[];
  widths: Record<string, number>;
  sort: RowSort[];
  filters: RowFilter[];
  expanded: string[];
  /** Grid: rows grouped by this field key (sorted by it first). */
  group: string | null;
  /** Kanban: the single-select field key whose options are the columns. */
  stackBy: string | null;
  /** Gallery: the URL field shown as the card's cover image. */
  cover: string | null;
}

export const EMPTY_LAYOUT: LayoutConfig = {
  cover: null,
  expanded: [],
  filters: [],
  group: null,
  hidden: [],
  sort: [],
  stackBy: null,
  widths: {},
};

function strings(value: JsonValue | undefined): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

function stringOrNull(value: JsonValue | undefined): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

function isObject(value: JsonValue | undefined): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sortsOf(value: JsonValue | undefined): RowSort[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.flatMap((item) =>
    isObject(item) && typeof item.path === "string"
      ? [{ dir: item.dir === "desc" ? "desc" : "asc", path: item.path } satisfies RowSort]
      : [],
  );
}

const OPS = new Set<RowFilter["op"]>([
  "eq",
  "neq",
  "contains",
  "not_contains",
  "starts_with",
  "gt",
  "gte",
  "lt",
  "lte",
  "in",
  "not_in",
  "has_any",
  "has_all",
  "is_empty",
  "is_not_empty",
  "linked_to",
]);

function filtersOf(value: JsonValue | undefined): RowFilter[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.flatMap((item) => {
    if (!isObject(item) || typeof item.path !== "string" || typeof item.op !== "string") {
      return [];
    }
    const op = [...OPS].find((candidate) => candidate === item.op);
    if (op === undefined) {
      return [];
    }
    return [
      item.value === undefined
        ? { op, path: item.path }
        : { op, path: item.path, value: item.value },
    ];
  });
}

function widthsOf(value: JsonValue | undefined): Record<string, number> {
  if (!isObject(value)) {
    return {};
  }
  return Object.fromEntries(
    Object.entries(value).filter(
      (entry): entry is [string, number] => typeof entry[1] === "number",
    ),
  );
}

/** A stored config (any shape) → a complete LayoutConfig. */
export function parseLayoutConfig(config: JsonObject | null | undefined): LayoutConfig {
  const c = config ?? {};
  return {
    cover: stringOrNull(c.cover),
    expanded: strings(c.expanded),
    filters: filtersOf(c.filters),
    group: stringOrNull(c.group),
    hidden: strings(c.hidden),
    sort: sortsOf(c.sort),
    stackBy: stringOrNull(c.stack_by),
    widths: widthsOf(c.widths),
  };
}

/** A LayoutConfig → what `table_layouts.config` stores (snake_case, `table_rows`-compatible). */
export function serializeLayoutConfig(layout: LayoutConfig): JsonObject {
  return {
    cover: layout.cover,
    expanded: layout.expanded,
    filters: layout.filters.map((filter) =>
      filter.value === undefined ? { op: filter.op, path: filter.path } : { ...filter },
    ) as JsonValue[],
    group: layout.group,
    hidden: layout.hidden,
    sort: layout.sort.map((entry) => ({ ...entry })),
    stack_by: layout.stackBy,
    widths: layout.widths,
  };
}

/** Whether two layouts differ (the "unsaved changes" badge). */
export function layoutChanged(left: LayoutConfig, right: LayoutConfig): boolean {
  return (
    JSON.stringify(serializeLayoutConfig(left)) !== JSON.stringify(serializeLayoutConfig(right))
  );
}

/**
 * The sort `table_rows` gets: the group field first (rows of a group stay
 * together), then the layout's own sort.
 */
export function effectiveSort(layout: LayoutConfig): RowSort[] {
  if (layout.group === null) {
    return layout.sort;
  }
  const group = layout.group;
  return [{ dir: "asc", path: group }, ...layout.sort.filter((entry) => entry.path !== group)];
}

/** Kanban columns: the field's options in order, then "No value". */
export function kanbanColumns(
  options: readonly string[],
): Array<{ id: string; label: string; value: string | null }> {
  return [
    ...options.map((option) => ({ id: `opt:${option}`, label: option, value: option })),
    { id: "none", label: "No value", value: null },
  ];
}
