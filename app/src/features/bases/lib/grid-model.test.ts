import { makeField, type FieldDef } from "@caden/data-core/fields";
import type { CellState, GridRow } from "@caden/ui/niko-table/grid/types/grid-cell";
import { describe, expect, it } from "vitest";

import type { TableRow } from "@/lib/store/bases";

import {
  allColumnsOf,
  changeTypeTargets,
  coercionPreview,
  diffRows,
  emptyRow,
  gridColumnsOf,
  linkCell,
  linkItemsOf,
  missingLabels,
  positionBetween,
  resolveLinkWrites,
  resolveRaw,
  rowFromRecord,
  splitLabels,
  unresolvedLabels,
  withDerivedCells,
  type GridColumn,
  type PendingLink,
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
    expect(column(columns, "makers")).toMatchObject({ editable: true, kind: "link" });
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
    expect(linkItemsOf(row["makers"] as CellState<string>)).toStrictEqual([
      { id: "m1", label: "Hyundai" },
    ]);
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
      changes: {
        creates: [],
        deletes: [],
        links: [],
        updates: [
          { entry: "r1", path: ["name"], value: "Ioniq 5" },
          { entry: "r1", path: ["specs", "range_km"], value: null },
        ],
      },
      links: [],
    });
  });

  it("creates new rows with their valid cells and deletes missing ones", () => {
    const fresh: GridRow = {
      ...emptyRow("r2", all),
      name: resolveRaw(column(all, "name"), "Kona", false),
      tags: resolveRaw(column(all, "tags"), "blue", false),
    };
    expect(diffRows(baseline, [fresh], all)).toStrictEqual({
      changes: {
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
        links: [],
        updates: [],
      },
      links: [],
    });
  });

  it("is empty for an untouched row", () => {
    expect(diffRows(baseline, [loaded], all)).toStrictEqual({
      changes: { creates: [], deletes: [], links: [], updates: [] },
      links: [],
    });
  });

  it("turns a changed link cell into a pending link write (pasted labels unresolved)", () => {
    const makersColumn = column(all, "makers");
    const pasted: GridRow = {
      ...loaded,
      makers: resolveRaw(makersColumn, "Kia; hyundai, Kia", false),
    };
    const diff = diffRows(baseline, [pasted], all);
    expect(diff.changes.updates).toStrictEqual([]);
    expect(diff.links).toStrictEqual([
      {
        columnId: "makers",
        entry: "r1",
        fieldId: "f-makers",
        items: [
          { id: null, label: "Kia" },
          { id: null, label: "hyundai" },
        ],
        targetId: "t2",
      },
    ]);
  });

  it("re-picking a same-named record still writes (ids differ)", () => {
    const repicked: GridRow = { ...loaded, makers: linkCell([{ id: "m9", label: "Hyundai" }]) };
    expect(diffRows(baseline, [repicked], all).links).toHaveLength(1);
  });

  it("new rows carry their link cells as pending writes", () => {
    const fresh: GridRow = { ...emptyRow("r2", all), makers: linkCell([{ id: "m1", label: "H" }]) };
    const diff = diffRows(new Map(), [fresh], all);
    expect(diff.changes.creates).toStrictEqual([{ cells: [], id: "r2" }]);
    expect(diff.links.map((link) => link.entry)).toStrictEqual(["r2"]);
  });
});

describe("link writes", () => {
  const pending: PendingLink[] = [
    {
      columnId: "makers",
      entry: "r1",
      fieldId: "f-makers",
      items: [
        { id: "m1", label: "Hyundai" },
        { id: null, label: "kia" },
        { id: null, label: "Rivian" },
      ],
      targetId: "t2",
    },
    {
      columnId: "makers",
      entry: "r2",
      fieldId: "f-makers",
      items: [
        { id: null, label: "rivian " },
        { create: true, id: null, label: "Lucid" },
      ],
      targetId: "t2",
    },
  ];
  const matches = new Map([
    [
      "f-makers",
      [
        { id: "m2", label: "kia", matched: "Kia" },
        { id: null, label: "Rivian", matched: null },
        { id: null, label: "Lucid", matched: null },
      ],
    ],
  ]);

  it("collects each field's unresolved labels once", () => {
    expect(unresolvedLabels(pending)).toStrictEqual(
      new Map([["f-makers", ["kia", "Rivian", "Lucid"]]]),
    );
  });

  it("asks only about unmatched labels the user did not explicitly create", () => {
    expect(missingLabels(pending, matches)).toStrictEqual([
      { fieldId: "f-makers", labels: ["Rivian"], targetId: "t2" },
    ]);
  });

  it("creates one record per missing label and links every row to it", () => {
    let n = 0;
    const result = resolveLinkWrites({
      createMissing: true,
      links: pending,
      matches,
      newId: () => `new${String((n += 1))}`,
    });
    expect(result.creates).toStrictEqual([
      { cells: [], dataset: "t2", id: "new1", primary: "Rivian" },
      { cells: [], dataset: "t2", id: "new2", primary: "Lucid" },
    ]);
    expect(result.links).toStrictEqual([
      { entry: "r1", field: "f-makers", to: ["m1", "m2", "new1"] },
      { entry: "r2", field: "f-makers", to: ["new1", "new2"] },
    ]);
  });

  it("drops unmatched pasted labels when the user declines (picker creates still happen)", () => {
    const result = resolveLinkWrites({
      createMissing: false,
      links: pending,
      matches,
      newId: () => "new",
    });
    expect(result.creates.map((create) => create.primary)).toStrictEqual(["Lucid"]);
    expect(result.links.map((link) => link.to)[0]).toStrictEqual(["m1", "m2"]);
  });

  it("splitLabels dedupes case-insensitively and keeps order", () => {
    expect(splitLabels(" GM, ford;\nGm ,Tesla ")).toStrictEqual(["GM", "ford", "Tesla"]);
  });

  it("a single link keeps only the first pasted label", () => {
    const single: GridColumn = {
      ...column(allColumnsOf(FIELDS, "f-name"), "makers"),
      field: { ...makers, config: { allow_multiple: false, target_dataset_id: "t2" } },
    };
    expect(linkItemsOf(resolveRaw(single, "A, B", false))).toStrictEqual([
      { id: null, label: "A" },
    ]);
  });

  it("withDerivedCells refreshes link and computed cells, keeps stored ones", () => {
    const all = allColumnsOf(FIELDS, "f-name");
    const row = {
      ...rowFromRecord(record, all),
      name: resolveRaw(column(all, "name"), "Mine", false),
    };
    const fresh: TableRow = { ...record, data: { name: "Server" }, links: { "f-makers": [] } };
    const next = withDerivedCells(row, fresh, all);
    expect(next["name"]).toMatchObject({ raw: "Mine" });
    expect(next["makers"]).toMatchObject({ status: "empty" });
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
