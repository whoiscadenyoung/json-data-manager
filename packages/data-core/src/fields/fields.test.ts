import { describe, expect, it } from "vitest";

import {
  canChangeFieldType,
  coerceForField,
  COERCE_CORPUS,
  compressYears,
  FIELD_TYPE_INFO,
  FIELD_TYPES,
  fieldToJsonSchema,
  fieldTreeFromRows,
  fieldsToJsonSchema,
  formatValue,
  jsonSchemaToField,
  jsonSchemaToFields,
  makeField,
  SCHEMA_CORPUS,
  validateEntryData,
  validateValue,
  VALIDATE_CORPUS,
} from "./index.js";
import type { FieldDef, FieldRow } from "./index.js";

describe("JSON Schema round trip (conformance corpus)", () => {
  for (const testCase of SCHEMA_CORPUS) {
    it(`round-trips: ${testCase.name}`, () => {
      const { fields, extras } = jsonSchemaToFields(testCase.schema);
      expect(fieldsToJsonSchema(fields, extras)).toStrictEqual(testCase.schema);
    });

    it(`maps types: ${testCase.name}`, () => {
      const { fields } = jsonSchemaToFields(testCase.schema);
      const types = Object.fromEntries(fields.map((f) => [f.key, f.type]));
      expect(types).toMatchObject(testCase.types);
    });
  }

  it("keeps unmodelled keywords in schemaExtras on the nearest field", () => {
    const { fields, extras } = jsonSchemaToFields(SCHEMA_CORPUS[1].schema);
    expect(Object.keys(extras).toSorted()).toStrictEqual(["$defs", "$schema", "title"]);
    const kind = fields.find((f) => f.key === "kind");
    expect(kind).toMatchObject({
      config: { options: [{ value: "a" }, { value: "b" }] },
      schemaExtras: { "x-custom": { weight: 3 } },
      type: "single_select",
    });
    const contact = fields.find((f) => f.key === "contact");
    expect(contact).toMatchObject({ name: "Contact", type: "json" });
    expect(contact === undefined ? undefined : Object.keys(contact.schemaExtras)).toStrictEqual([
      "oneOf",
    ]);
  });

  it("models nested objects and list items as child fields", () => {
    const { fields } = jsonSchemaToFields(SCHEMA_CORPUS[0].schema);
    const links = fields.find((f) => f.key === "links");
    expect(
      links === undefined ? undefined : links.children.map((c) => [c.key, c.type]),
    ).toStrictEqual([["[]", "object"]]);
    const specs = fields.find((f) => f.key === "specs");
    expect(
      specs === undefined ? undefined : specs.children.map((c) => [c.key, c.type, c.required]),
    ).toStrictEqual([
      ["battery", "object", false],
      ["range_km", "number", true],
    ]);
  });

  it("treats a boolean property schema as raw JSON", () => {
    expect(jsonSchemaToField("x", true, 0).type).toBe("json");
  });
});

describe("compiler", () => {
  it("emits title only when the name differs from the key", () => {
    expect(fieldToJsonSchema(makeField({ key: "a", type: "text" }))).toStrictEqual({
      type: "string",
    });
    expect(fieldToJsonSchema(makeField({ key: "a", name: "A", type: "text" }))).toStrictEqual({
      title: "A",
      type: "string",
    });
  });

  it("orders properties by position then key and merges extras last", () => {
    const fields: FieldDef[] = [
      makeField({ key: "b", position: 1, type: "text" }),
      makeField({ key: "a", position: 1, required: true, type: "number" }),
      makeField({ key: "z", position: 0, schemaExtras: { type: "integer" }, type: "number" }),
    ];
    const schema = fieldsToJsonSchema(fields, { title: "T" });
    expect(Object.keys(schema.properties as object)).toStrictEqual(["z", "a", "b"]);
    expect(schema).toMatchObject({ required: ["a"], title: "T" });
    expect((schema.properties as Record<string, unknown>).z).toStrictEqual({ type: "integer" });
  });

  it("covers every field type", () => {
    for (const type of FIELD_TYPES) {
      const schema = fieldToJsonSchema(makeField({ key: "k", type }));
      expect(typeof schema).toBe("object");
      // Every compiled single field imports back to the same type.
      expect(jsonSchemaToField("k", schema, 0).type).toBe(type === "json" ? "json" : type);
    }
  });
});

describe("coercion (conformance corpus)", () => {
  for (const c of COERCE_CORPUS) {
    it(`${c.type} ← ${JSON.stringify(c.value)}`, () => {
      expect(coerceForField(c.value, c.type, c.config)).toStrictEqual(c.expected);
    });
  }
});

describe("validation (conformance corpus)", () => {
  for (const c of VALIDATE_CORPUS) {
    it(`${c.type} ${c.valid ? "accepts" : "rejects"} ${JSON.stringify(c.value)}`, () => {
      const error = validateValue(makeField({ config: c.config, key: "f", type: c.type }), c.value);
      expect(error === null).toBe(c.valid);
    });
  }

  it("validates nested objects and list items against child fields", () => {
    const links = makeField({
      children: [
        makeField({
          children: [makeField({ key: "url", type: "url" })],
          key: "[]",
          type: "object",
        }),
      ],
      key: "links",
      type: "list",
    });
    expect(validateValue(links, [{ url: "https://x.y" }])).toBeNull();
    expect(validateValue(links, [{ url: "nope" }])).toBe("url: expected a URL");
    expect(validateValue(links, [{ other: 1 }])).toBe('[]: unknown field "other"');
  });

  it("rejects unknown keys and non-stored fields in row data", () => {
    const fields = [makeField({ key: "a", type: "text" }), makeField({ key: "l", type: "link" })];
    expect(validateEntryData(fields, { a: "x" })).toBeNull();
    expect(validateEntryData(fields, { b: 1 })).toBe('Unknown field "b".');
    expect(validateEntryData(fields, { l: [] })).toMatch(/stores nothing/);
  });
});

describe("format", () => {
  it("compresses year lists into ranges", () => {
    expect(compressYears([2027, 2023, 2024, 2025, 2025])).toBe("2023–2025, 2027");
    expect(compressYears([])).toBe("");
  });

  it("formats numbers, checkboxes, links and nested values", () => {
    const currency = makeField({
      config: { currency: "USD", precision: 2 },
      key: "p",
      type: "currency",
    });
    expect(formatValue(currency, 1234.5)).toBe("$1,234.50");
    expect(formatValue(makeField({ key: "s", type: "percent" }), 12.5)).toBe("12.5%");
    expect(formatValue(makeField({ key: "c", type: "checkbox" }), true)).toBe("Yes");
    expect(
      formatValue(makeField({ key: "l", type: "link" }), [
        { id: "1", label: "GM" },
        { id: "2", label: "Ford" },
      ]),
    ).toBe("GM, Ford");
    expect(formatValue(makeField({ key: "o", type: "object" }), { a: 1, b: 2 })).toBe("2 fields");
    expect(formatValue(makeField({ key: "y", type: "year_list" }), [2023, 2024])).toBe("2023–2024");
  });
});

const row = (id: string, parent: string | null, key: string, type: FieldRow["type"]): FieldRow => ({
  config: {},
  dataset_id: "d",
  description: null,
  id,
  key,
  name: key,
  parent_field_id: parent,
  position: 0,
  required: false,
  schema_extras: {},
  type,
});

describe("registry", () => {
  it("has an entry per type and a storage for each", () => {
    expect(Object.keys(FIELD_TYPE_INFO).toSorted()).toStrictEqual([...FIELD_TYPES].toSorted());
  });

  it("limits type changes to stored fields; object/list only from json", () => {
    expect(canChangeFieldType("text", "number")).toBe(true);
    expect(canChangeFieldType("json", "object")).toBe(true);
    expect(canChangeFieldType("text", "object")).toBe(false);
    expect(canChangeFieldType("link", "text")).toBe(false);
    expect(canChangeFieldType("object", "json")).toBe(true);
  });

  it("builds the tree from flat rows", () => {
    const tree = fieldTreeFromRows([
      row("1", null, "specs", "object"),
      row("2", "1", "range", "number"),
      row("3", null, "name", "text"),
    ]);
    expect(tree.map((f) => [f.key, f.children.map((c) => c.key)])).toStrictEqual([
      ["specs", ["range"]],
      ["name", []],
    ]);
  });
});
