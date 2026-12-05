import { makeField } from "@caden/data-core/fields";
import { describe, expect, it } from "vitest";

import { emptyRow, resolveRaw } from "./grid-model";
import { itemsFromRows, listColumnsOf, listItemOf } from "./list-items";

const objectList = makeField({
  children: [
    makeField({
      children: [
        makeField({ id: "l", key: "label", name: "Label", position: 0, type: "text" }),
        makeField({ id: "u", key: "url", name: "URL", position: 1, type: "url" }),
      ],
      id: "i",
      key: "[]",
      name: "Item",
      position: 0,
      type: "object",
    }),
  ],
  id: "links",
  key: "links",
  name: "Links",
  position: 0,
  type: "list",
});

const scalarList = makeField({
  children: [makeField({ id: "s", key: "[]", name: "Item", position: 0, type: "integer" })],
  id: "nums",
  key: "nums",
  name: "Nums",
  position: 0,
  type: "list",
});

describe("list sub-grid", () => {
  it("uses an Object item's fields as columns, one Value column for scalars", () => {
    const item = listItemOf(objectList);
    expect(item === undefined ? [] : listColumnsOf(item).map((c) => c.id)).toStrictEqual([
      "label",
      "url",
    ]);
    const scalar = listItemOf(scalarList);
    expect(scalar === undefined ? [] : listColumnsOf(scalar).map((c) => c.id)).toStrictEqual([
      "value",
    ]);
  });

  it("rebuilds object items over the originals and drops blank rows", () => {
    const item = listItemOf(objectList);
    if (item === undefined) throw new Error("no item");
    const columns = listColumnsOf(item);
    const [label, url] = columns;
    if (label === undefined || url === undefined) throw new Error("no columns");
    const edited = {
      ...emptyRow("item-0", columns),
      label: resolveRaw(label, "Docs", false),
      url: resolveRaw(url, "", false),
    };
    const items = itemsFromRows({
      columns,
      originals: new Map([["item-0", { extra: 1, label: "Old", url: "https://a.b" }]]),
      rows: [edited, emptyRow("new", columns)],
      scalar: false,
    });
    expect(items).toStrictEqual([{ extra: 1, label: "Docs" }]);
  });

  it("writes scalar items as plain values", () => {
    const item = listItemOf(scalarList);
    if (item === undefined) throw new Error("no item");
    const columns = listColumnsOf(item);
    const [value] = columns;
    if (value === undefined) throw new Error("no column");
    const rows = [
      { ...emptyRow("a", columns), value: resolveRaw(value, "7", false) },
      { ...emptyRow("b", columns), value: resolveRaw(value, "", false) },
    ];
    expect(itemsFromRows({ columns, originals: new Map(), rows, scalar: true })).toStrictEqual([7]);
  });
});
