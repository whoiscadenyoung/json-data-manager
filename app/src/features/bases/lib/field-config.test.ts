import { makeField } from "@caden/data-core/fields";
import { describe, expect, it } from "vitest";

import {
  computedConfig,
  defaultInverseName,
  linkConfig,
  linkFieldsOf,
  lookupTargetsOf,
} from "./field-config";

describe("link field config", () => {
  it("builds add_field's link config with the inverse settings", () => {
    expect(
      linkConfig({ inverseMany: true, inverseName: " Models ", many: false, targetId: "t2" }),
    ).toStrictEqual({
      allow_multiple: false,
      inverse_allow_multiple: true,
      inverse_name: "Models",
      target_dataset_id: "t2",
    });
    expect(
      linkConfig({ inverseMany: false, inverseName: "", many: true, targetId: "t2" }),
    ).not.toHaveProperty("inverse_name");
  });

  it("suggests the source title, or a distinct name for a self-link", () => {
    const base = { fieldName: "Parent group", sourceId: "t1", sourceTitle: "Manufacturers" };
    expect(defaultInverseName({ ...base, targetId: "t2" })).toBe("Manufacturers");
    expect(defaultInverseName({ ...base, targetId: "t1" })).toBe("Parent group (linked from)");
  });
});

describe("computed field config", () => {
  const link = makeField({ id: "l1", key: "maker", name: "Maker", position: 1, type: "link" });
  const text = makeField({ id: "n1", key: "name", name: "Name", position: 0, type: "text" });
  const count = makeField({ id: "c1", key: "n", name: "N", position: 2, type: "count" });

  it("offers link fields to go through and stored fields to read", () => {
    expect(linkFieldsOf([text, link, count]).map((field) => field.id)).toStrictEqual(["l1"]);
    expect(lookupTargetsOf([text, link, count]).map((field) => field.id)).toStrictEqual(["n1"]);
  });

  it("needs a link, and a target field except for counts", () => {
    const fn = "sum" as const;
    expect(
      computedConfig({ fn, linkFieldId: null, targetFieldId: null, type: "count" }),
    ).toBeNull();
    expect(
      computedConfig({ fn, linkFieldId: "l1", targetFieldId: null, type: "count" }),
    ).toStrictEqual({ link_field_id: "l1" });
    expect(
      computedConfig({ fn, linkFieldId: "l1", targetFieldId: null, type: "lookup" }),
    ).toBeNull();
    expect(
      computedConfig({ fn: "concat", linkFieldId: "l1", targetFieldId: "n1", type: "rollup" }),
    ).toStrictEqual({ fn: "concat", link_field_id: "l1", target_field_id: "n1" });
    expect(
      computedConfig({ fn, linkFieldId: "l1", targetFieldId: "n1", type: "lookup" }),
    ).toStrictEqual({ link_field_id: "l1", target_field_id: "n1" });
  });
});
