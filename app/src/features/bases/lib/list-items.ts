import {
  LIST_ITEM_KEY,
  type FieldDef,
  type JsonObject,
  type JsonValue,
} from "@caden/data-core/fields";
import type { CellState } from "@caden/ui/niko-table/grid/types/grid-cell";

import type { TableRow } from "@/lib/store/bases";

import { gridColumnsOf, jsonOf, type BaseGridRow, type GridColumn } from "./grid-model";

/**
 * List fields as inline sub-grids (Bases phase 5, #376): items ⇄ grid rows.
 * An Object item's fields are the columns; a scalar item sits under one
 * "Value" column.
 */

/** The pseudo key a scalar list item lives under while it is a grid row. */
export const VALUE_KEY = "value";

export const EMPTY: CellState<string> = { raw: "", status: "empty", value: null };

/** A list field's item definition (its `[]` child). */
export function listItemOf(field: FieldDef): FieldDef | undefined {
  return field.children.find((child) => child.key === LIST_ITEM_KEY);
}

/** The sub-grid's columns: an Object item's fields, or one "Value" column for scalars. */
export function listColumnsOf(item: FieldDef): GridColumn[] {
  if (item.type === "object") {
    return gridColumnsOf({ fields: item.children, primaryFieldId: null });
  }
  const valueField: FieldDef = { ...item, key: VALUE_KEY, name: "Value" };
  return gridColumnsOf({ fields: [valueField], primaryFieldId: null });
}

export function itemRecord(id: string, data: JsonObject): TableRow {
  return {
    computed: {},
    created_at: "",
    created_by: null,
    data,
    id,
    links: {},
    updated_at: "",
    updated_by: null,
  };
}

export function isObject(value: JsonValue | undefined): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Set a value at a path inside a JSON object (null removes the key). */
function setAt(data: JsonObject, path: readonly string[], value: JsonValue): JsonObject {
  const [head, ...rest] = path;
  if (head === undefined) {
    return data;
  }
  if (rest.length === 0) {
    const next = Object.fromEntries(Object.entries(data).filter(([key]) => key !== head));
    if (value !== null) {
      next[head] = value;
    }
    return next;
  }
  const child = data[head];
  return { ...data, [head]: setAt(isObject(child) ? child : {}, rest, value) };
}

function cellOf(row: BaseGridRow, id: string): CellState<string> {
  const cell = row[id];
  return typeof cell === "object" ? cell : EMPTY;
}

/** One row's cells written over a base object (invalid cells keep the base's value). */
function rowData(row: BaseGridRow, columns: readonly GridColumn[], base: JsonObject): JsonObject {
  let data = base;
  for (const column of columns) {
    const cell = cellOf(row, column.id);
    if (cell.status !== "invalid") {
      data = setAt(data, column.path, cell.status === "empty" ? null : jsonOf(column, cell.raw));
    }
  }
  return data;
}

/**
 * Grid rows → the list value. Object items keep keys the grid doesn't show
 * (the original item is the base); blank rows are dropped.
 */
export function itemsFromRows(args: {
  rows: readonly BaseGridRow[];
  columns: readonly GridColumn[];
  originals: ReadonlyMap<string, JsonValue>;
  scalar: boolean;
}): JsonValue[] {
  const items: JsonValue[] = [];
  const editable = args.columns.filter((candidate) => candidate.editable);
  for (const row of args.rows) {
    const original = args.originals.get(row.id);
    const data = rowData(row, editable, !args.scalar && isObject(original) ? original : {});
    if (args.scalar) {
      const value = data[VALUE_KEY];
      if (value !== undefined && value !== null) {
        items.push(value);
      }
    } else if (Object.keys(data).length > 0) {
      items.push(data);
    }
  }
  return items;
}
