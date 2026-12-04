import { makeField, type FieldDef } from "@caden/data-core/fields";
import type { GridRow } from "@caden/ui/niko-table/grid/types/grid-cell";
import { describe, expect, it } from "vitest";

import type { TableRow } from "@/lib/store/bases";

import {
  allColumnsOf,
  changeTypeTargets,
  coercionPreview,
  diffRows,
  emptyRow,
  gridColumnsOf,
  positionBetween,
  resolveRaw,
  rowFromRecord,
  type GridColumn,
} from "./grid-model";

const name = makeField({ id: "f-name", key: "name", name: "Name", position: 0, type: "text" });
const price = makeField({
  config: { currency: "USD" },
  id: "f-price",
  key: "price",
  name: "Price",
  position: 2,
  type: "currency",
});
const tags = makeField({
  config: { options: [{ value: "red" }, { value: "blue" }] },
  id: "f-tags",
  key: "tags",
  name: "Tags",
  position: 3,
  type: "multi_select",
});
const specs = makeField({
  children: [
    makeField({ id: "f-range", key: "range_km", name: "Range km", position: 0, type: "integer" }),
    makeField({ id: "f-ev", key: "ev", name: "EV", position: 1, type: "checkbox" }),
  ],
  id: "f-specs",
  key: "specs",
  name: "Specs",
  position: 1,
  type: "object",
});
const makers = makeField({
  config: { target_dataset_id: "t2" },
  id: "f-makers",
  key: "makers",
  name: "Makers",
  position: 4,
  type: "link",
});
const FIELDS: FieldDef[] = [price, tags, specs, makers, name];

function column(columns: readonly GridColumn[], id: string): GridColumn {
  const found = columns.find((candidate) => candidate.id === id);
  if (found === undefined) {
    throw new Error(`no column ${id}`);
  }
  return found;
}

const record: TableRow = {
  computed: {},
  created_at: "2026-12-01T00:00:00Z",
  created_by: null,
  data: { name: "Ioniq", price: 41000, specs: { ev: true, range_km: 488 }, tags: ["red"] },
  id: "r1",
  links: { "f-makers": [{ id: "m1", label: "Hyundai" }] },
  updated_at: "2026-12-01T00:00:00Z",
  updated_by: null,
};

describe("grid columns", () => {
  it("puts the primary field first and keeps Objects collapsed unless expanded", () => {
    const columns = gridColumnsOf({ fields: FIELDS, primaryFieldId: "f-name" });
    expect(columns.map((c) => c.id)).toStrictEqual(["name", "specs", "price", "tags", "makers"]);
    expect(column(columns, "specs")).toMatchObject({ editable: false, expandable: true });
    expect(column(columns, "makers")).toMatchObject({ editable: false, kind: "readonly" });
  });

  it("expands an Object into its child columns and hides hidden ids", () => {
    const columns = gridColumnsOf({
      expanded: new Set(["specs"]),
      fields: FIELDS,
      hidden: new Set(["tags"]),
      primaryFieldId: "f-name",
    });
    expect(columns.map((c) => c.id)).toStrictEqual([
      "name",
      "specs.range_km",
      "specs.ev",
      "price",
      "makers",
    ]);
    expect(column(columns, "specs.ev")).toMatchObject({
      editable: true,
      label: "Specs › EV",
      parentId: "f-specs",
      parentPath: "specs",
      path: ["specs", "ev"],
    });
  });

  it("allColumnsOf holds summaries and children at once", () => {
    expect(allColumnsOf(FIELDS, "f-name").map((c) => c.id)).toStrictEqual([
      "name",
      "specs",
      "specs.range_km",
      "specs.ev",
      "price",
      "tags",
      "makers",
    ]);
  });
});

describe("cells", () => {
  const all = allColumnsOf(FIELDS, "f-name");

  it("builds a row from a table_rows record", () => {
    const row = rowFromRecord(record, all);
    expect(row["name"]).toStrictEqual({ raw: "Ioniq", status: "valid", value: "Ioniq" });
    expect(row["specs.range_km"]).toMatchObject({ raw: "488", status: "valid" });
    expect(row["specs.ev"]).toMatchObject({ raw: "true" });
    expect(row["specs"]).toMatchObject({ raw: "2 fields" });
    expect(row["tags"]).toMatchObject({ raw: "red" });
    expect(row["makers"]).toMatchObject({ raw: "Hyundai" });
  });

  it("resolves typed text through the field registry", () => {
    const priceColumn = column(all, "price");
    expect(resolveRaw(priceColumn, "$1,200.50", false)).toMatchObject({
      raw: "1200.5",
      status: "valid",
    });
    expect(resolveRaw(priceColumn, "lots", false)).toMatchObject({ status: "invalid" });
    expect(resolveRaw(priceColumn, "  ", false)).toMatchObject({ status: "empty" });
    expect(resolveRaw(column(all, "specs.ev"), "yes", false)).toMatchObject({ raw: "true" });
  });

  it("only lets option adders type new select options", () => {
    const tagsColumn = column(all, "tags");
    expect(resolveRaw(tagsColumn, "red; green", false)).toMatchObject({
      error: '"green" is not an option of Tags',
      status: "invalid",
    });
    expect(resolveRaw(tagsColumn, "red; green", true)).toMatchObject({
      raw: "red, green",
      status: "valid",
    });
  });
});

describe("diffRows — one commit, one batch", () => {
  const all = allColumnsOf(FIELDS, "f-name");
  const loaded = rowFromRecord(record, all);
  const baseline = new Map<string, GridRow>([[loaded.id, loaded]]);

  it("writes only changed, valid editable cells", () => {
    const edited: GridRow = {
      ...loaded,
      name: resolveRaw(column(all, "name"), "Ioniq 5", false),
      price: resolveRaw(column(all, "price"), "nope", false),
      "specs.range_km": resolveRaw(column(all, "specs.range_km"), "", false),
    };
    expect(diffRows(baseline, [edited], all)).toStrictEqual({
      creates: [],
      deletes: [],
      updates: [
        { entry: "r1", path: ["name"], value: "Ioniq 5" },
        { entry: "r1", path: ["specs", "range_km"], value: null },
      ],
    });
  });

  it("creates new rows with their valid cells and deletes missing ones", () => {
    const fresh: GridRow = {
      ...emptyRow("r2", all),
      name: resolveRaw(column(all, "name"), "Kona", false),
      tags: resolveRaw(column(all, "tags"), "blue", false),
    };
    expect(diffRows(baseline, [fresh], all)).toStrictEqual({
      creates: [
        {
          cells: [
            { path: ["name"], value: "Kona" },
            { path: ["tags"], value: ["blue"] },
          ],
          id: "r2",
        },
      ],
      deletes: ["r1"],
      updates: [],
    });
  });

  it("is empty for an untouched row", () => {
    expect(diffRows(baseline, [loaded], all)).toStrictEqual({
      creates: [],
      deletes: [],
      updates: [],
    });
  });
});

describe("schema helpers", () => {
  it("previews a type change with the shared coercer", () => {
    const preview = coercionPreview(name, "integer", ["12", "abc", null, "3.6"]);
    expect(preview).toStrictEqual({
      cleared: 1,
      samples: [
        { after: "12", before: "12" },
        { after: "", before: "abc" },
        { after: "4", before: "3.6" },
      ],
      total: 3,
    });
  });

  it("offers JSON only for Objects and nothing for links", () => {
    expect(changeTypeTargets("object")).toStrictEqual(["json"]);
    expect(changeTypeTargets("link")).toStrictEqual([]);
    expect(changeTypeTargets("text")).not.toContain("text");
  });

  it("positions inserted fields between their neighbours", () => {
    expect(positionBetween(1, 2)).toBe(1.5);
    expect(positionBetween(undefined, 2)).toBe(1);
    expect(positionBetween(3, undefined)).toBe(4);
    expect(positionBetween(undefined, undefined)).toBe(0);
  });
});
