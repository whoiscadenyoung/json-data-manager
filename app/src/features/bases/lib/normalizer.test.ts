// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import path from "node:path";

import { findImportParser } from "@caden/json-cms/react";
import { describe, expect, it } from "vitest";

import {
  buildImport,
  defaultPlan,
  inferColumnType,
  jsonRecordsImport,
  keyOf,
  parentChildren,
  previewImport,
  splitCell,
  type SheetPlan,
  type SheetRow,
} from "./normalizer";

async function cavRows(): Promise<SheetRow[]> {
  const file = path.resolve(__dirname, "../../../../../seed-data/cav-features-sample.csv");
  const csv = new File([readFileSync(file, "utf8")], "cav.csv", { type: "text/csv" });
  const parser = findImportParser(csv);
  if (parser === undefined) throw new Error("no csv parser");
  const result = await parser.parse(csv);
  const sheet = result.sheets[0];
  if (sheet === undefined) throw new Error("no sheet");
  return sheet.rows as SheetRow[];
}

const CAV_PLAN: SheetPlan = {
  columns: {
    "Equipped Models": {
      delimiters: ";",
      kind: "link",
      linkTo: "parent",
      parentPattern: false,
      table: "Models",
    },
    "Feature Name": { kind: "keep", type: "text" },
    "Hands Free Conditions": { kind: "keep", type: "rich_text" },
    "Hands Free?": { kind: "keep", type: "checkbox" },
    "Lateral Capabilities": {
      delimiters: ",;",
      kind: "link",
      linkTo: "parent",
      parentPattern: false,
      table: "Capabilities",
      tag: { field: "Type", value: "Lateral" },
    },
    "Link 1": { group: "Links", kind: "list" },
    "Link 2": { group: "Links", kind: "list" },
    "Longitudinal Capabilities": {
      delimiters: ",;",
      kind: "link",
      linkTo: "parent",
      parentPattern: false,
      table: "Capabilities",
      tag: { field: "Type", value: "Longitudinal" },
    },
    OEM: {
      delimiters: ",;",
      kind: "link",
      linkTo: "parent",
      parentPattern: true,
      table: "Manufacturers",
    },
  },
  primary: "Feature Name",
  title: "Features",
};

function must<T>(value: T | undefined | null): T {
  if (value === undefined || value === null) throw new Error("missing value");
  return value;
}

describe("normalizer helpers", () => {
  it("splits cells outside parentheses and reads the Parent (children) pattern", () => {
    expect(splitCell("GM (Chevrolet, Buick), Ford", ",;")).toEqual([
      "GM (Chevrolet, Buick)",
      "Ford",
    ]);
    expect(parentChildren("GM (Chevrolet, Buick, GMC)")).toEqual({
      children: ["Chevrolet", "Buick", "GMC"],
      parent: "GM",
    });
    expect(parentChildren("Nissan")).toEqual({ children: [], parent: "Nissan" });
  });

  it("infers column types and keys", () => {
    expect(inferColumnType(["Yes", "No", ""])).toBe("checkbox");
    expect(inferColumnType(["1,200", "3"])).toBe("number");
    expect(inferColumnType(["https://a.b", null])).toBe("url");
    expect(keyOf("Hands Free?")).toBe("hands_free");
    expect(keyOf("2024 sales")).toBe("f_2024_sales");
  });
});

describe("CAV sheet → CAV base in one import", () => {
  it("builds Features, Manufacturers (with parent groups), Capabilities (typed) and Models", async () => {
    const rows = await cavRows();
    expect(rows).toHaveLength(2);
    expect(Object.keys(defaultPlan("Features", rows).columns)).toHaveLength(9);
    const payload = buildImport(rows, CAV_PLAN);
    const preview = previewImport(payload);
    expect(preview.tables.map((t) => [t.title, t.rows])).toEqual([
      ["Features", 2],
      ["Manufacturers", 6],
      ["Capabilities", 5],
      ["Models", 10],
    ]);
    const [features, makers, capabilities] = payload.tables;
    expect(must(features).fields.map((f) => `${f.key}:${f.type}`)).toEqual([
      "feature_name:text",
      "oem:link",
      "hands_free:checkbox",
      "hands_free_conditions:rich_text",
      "longitudinal_capabilities:link",
      "lateral_capabilities:link",
      "equipped_models:link",
      "links:list",
    ]);
    const superCruise = must(features).rows.find((row) => row.data.feature_name === "Super Cruise");
    expect(must(superCruise).data).toMatchObject({
      hands_free: true,
      links: [
        "https://www.gm.com/super-cruise",
        "https://www.cadillac.com/ownership/vehicle-technology/super-cruise",
      ],
    });
    // GM's brands point at GM through the self-link
    expect(must(makers).fields.map((f) => f.key)).toEqual(["name", "parent_group"]);
    expect(payload.links.filter((l) => l.field === "parent_group")).toHaveLength(4);
    const oem = payload.links.find((l) => l.field === "oem" && l.from === must(superCruise).ref);
    const gm = must(makers).rows.find((row) => row.data.name === "GM");
    expect(must(oem).to).toEqual([must(gm).ref]);
    // one Capabilities table, each record tagged with its column's type
    expect(
      must(must(capabilities).rows.find((row) => row.data.name === "Lane Centering")).data.type,
    ).toBeDefined();
    expect(
      must(must(capabilities).rows.find((row) => row.data.name === "Adaptive Cruise Control")).data,
    ).toEqual({
      name: "Adaptive Cruise Control",
      type: "Longitudinal",
    });
  });
});

describe("JSON records", () => {
  it("keeps Objects and Lists nested and re-keys the data", () => {
    const payload = jsonRecordsImport("Models", [
      { "Model Name": "Bolt", specs: { range: 400 }, years: [2023, 2024] },
      { "Model Name": "Lyriq", links: [{ url: "https://x.y" }] },
    ]);
    const table = payload.tables[0];
    expect(must(table).fields.map((f) => `${f.key}:${f.type}`)).toEqual([
      "model_name:text",
      "specs:object",
      "years:list",
      "links:list",
    ]);
    expect(must(must(table).rows[0]).data).toEqual({
      model_name: "Bolt",
      specs: { range: 400 },
      years: [2023, 2024],
    });
    expect(must(table).primary).toBe("model_name");
  });
});
