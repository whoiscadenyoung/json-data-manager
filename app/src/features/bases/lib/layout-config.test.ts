import { describe, expect, it } from "vitest";

import {
  EMPTY_LAYOUT,
  effectiveSort,
  kanbanColumns,
  layoutChanged,
  parseLayoutConfig,
  serializeLayoutConfig,
} from "./layout-config";

describe("layout config", () => {
  it("round-trips through the stored shape and drops junk", () => {
    const layout = {
      ...EMPTY_LAYOUT,
      filters: [{ op: "contains" as const, path: "name", value: "a" }],
      group: "kind",
      hidden: ["notes"],
      sort: [{ dir: "desc" as const, path: "range" }],
      stackBy: "status",
      widths: { name: 240 },
    };
    expect(parseLayoutConfig(serializeLayoutConfig(layout))).toStrictEqual(layout);
    expect(
      parseLayoutConfig({
        filters: [{ op: "drop table", path: "x" }],
        hidden: [1, "a"],
        widths: { a: "x" },
      }),
    ).toStrictEqual({ ...EMPTY_LAYOUT, hidden: ["a"] });
  });

  it("sorts by the group field first and detects changes", () => {
    const layout = {
      ...EMPTY_LAYOUT,
      group: "kind",
      sort: [{ dir: "desc" as const, path: "range" }],
    };
    expect(effectiveSort(layout)).toStrictEqual([
      { dir: "asc", path: "kind" },
      { dir: "desc", path: "range" },
    ]);
    expect(layoutChanged(layout, { ...layout })).toBe(false);
    expect(layoutChanged(layout, { ...layout, hidden: ["x"] })).toBe(true);
  });

  it("lists kanban columns with a No value column last", () => {
    expect(kanbanColumns(["Standard", "Optional"]).map((c) => c.label)).toStrictEqual([
      "Standard",
      "Optional",
      "No value",
    ]);
  });
});
