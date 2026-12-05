import { makeField } from "@caden/data-core/fields";
import { describe, expect, it } from "vitest";

import type { BaseTableRow, TableRow } from "@/lib/store/bases";

import { baseSheets, buildBaseExport, recordsJson, type TableMaterial } from "./base-export";

function table(id: string, title: string, primaryFieldId: string): BaseTableRow {
  return {
    baseId: "b",
    createdAt: "",
    description: null,
    entryCount: 0,
    id,
    isJunction: false,
    primaryFieldId,
    title,
  };
}

function row(id: string, data: TableRow["data"], links: TableRow["links"] = {}): TableRow {
  return {
    computed: {},
    created_at: "",
    created_by: null,
    data,
    id,
    links,
    updated_at: "",
    updated_by: null,
  };
}

const makers: TableMaterial = {
  fields: [
    makeField({ id: "mn", key: "name", name: "Name", position: 0, type: "text" }),
    makeField({
      config: { inverse_field_id: "mm", is_inverse: true, target_dataset_id: "models" },
      id: "mi",
      key: "models",
      name: "Models",
      position: 1,
      type: "link",
    }),
  ],
  rows: [row("gm", { name: "GM" })],
  table: table("makers", "Manufacturers", "mn"),
};

const models: TableMaterial = {
  fields: [
    makeField({ id: "on", key: "name", name: "Name", position: 0, type: "text" }),
    makeField({
      children: [
        makeField({ id: "sr", key: "range_km", name: "Range km", position: 0, type: "integer" }),
      ],
      id: "os",
      key: "specs",
      name: "Specs",
      position: 1,
      type: "object",
    }),
    makeField({
      children: [
        makeField({
          children: [makeField({ id: "lu", key: "url", name: "URL", position: 0, type: "url" })],
          id: "li",
          key: "[]",
          name: "Item",
          position: 0,
          type: "object",
        }),
      ],
      id: "ol",
      key: "links",
      name: "Links",
      position: 2,
      type: "list",
    }),
    makeField({
      config: { allow_multiple: false, inverse_field_id: "mi", target_dataset_id: "makers" },
      id: "mm",
      key: "maker",
      name: "Maker",
      position: 3,
      type: "link",
    }),
  ],
  rows: [
    row(
      "bolt",
      { links: [{ url: "https://a.b" }], name: "Bolt", specs: { range_km: 400 } },
      { mm: [{ id: "gm", label: "GM" }] },
    ),
  ],
  table: table("models", "Models", "on"),
};

function must<T>(value: T | undefined | null): T {
  if (value === undefined || value === null) throw new Error("missing value");
  return value;
}

describe("base export", () => {
  it("builds a payload import_base_tables takes back (inverse links left to the import)", () => {
    const out = buildBaseExport("CAV", [makers, models]);
    expect(out.tables.map((t) => [t.title, t.primary, t.fields.map((f) => f.key)])).toEqual([
      ["Manufacturers", "name", ["name"]],
      ["Models", "name", ["name", "specs", "links", "maker"]],
    ]);
    expect(must(out.tables[1]).fields[3]).toEqual({
      config: {
        allow_multiple: false,
        inverse_allow_multiple: true,
        inverse_name: "Models",
        target: "makers",
      },
      key: "maker",
      name: "Maker",
      type: "link",
    });
    expect(out.links).toEqual([{ field: "maker", from: "bolt", table: "models", to: ["gm"] }]);
    const defs = out.schema.$defs as Record<string, { properties: Record<string, unknown> }>;
    expect(must(defs.Models).properties.maker).toMatchObject({
      items: { $ref: "#/$defs/Manufacturers" },
    });
  });

  it("expands links N levels and flattens to sheets", () => {
    expect(must(recordsJson("models", [makers, models], 1)[0]).maker).toEqual([
      { _id: "gm", models: [], name: "GM" },
    ]);
    const sheets = baseSheets([makers, models]);
    expect(sheets.map((s) => s.name)).toEqual(["Manufacturers", "Models", "Models.links"]);
    expect(must(sheets[1]).rows[0]).toEqual({
      _id: "bolt",
      maker: "GM",
      name: "Bolt",
      "specs.range_km": 400,
    });
    expect(must(sheets[2]).rows[0]).toEqual({ _index: 0, _parent: "bolt", url: "https://a.b" });
  });
});
