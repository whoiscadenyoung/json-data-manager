import type { JsonValue } from "@caden/data-core/fields";

import type { ActivityBatch, ChangeLogRow } from "@/lib/store/bases";

/**
 * Change log rows as text (Bases phase 6, #377; design §8): the activity
 * feed's batch summaries, the record history lines and the per-field "who
 * changed this" lookup. Pure.
 */

/** A JSON value shortened for one line ("—" for nothing). */
export function shortValue(value: JsonValue | undefined, max = 40): string {
  if (value === undefined || value === null || value === "") {
    return "—";
  }
  const text = typeof value === "string" ? value : JSON.stringify(value);
  const line = text.replaceAll(/\s+/g, " ");
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

/** Each op as "<verb> a <thing>" / "<verb> <n> <things>". */
const VERB: Record<ChangeLogRow["op"], [verb: string, one: string, many: string]> = {
  delete: ["deleted", "a row", "rows"],
  insert: ["added", "a row", "rows"],
  link: ["linked", "a record", "records"],
  schema: ["changed", "the schema", "schema items"],
  unlink: ["unlinked", "a record", "records"],
  update: ["edited", "a cell", "cells"],
};

const ORDER: ChangeLogRow["op"][] = ["insert", "update", "delete", "link", "unlink", "schema"];

/** "edited 3 cells, linked 2 records in Models". */
export function summarizeBatch(batch: ActivityBatch, tableTitle: (id: string) => string): string {
  const parts = ORDER.flatMap((op) => {
    const n = batch.ops[op] ?? 0;
    if (n === 0) {
      return [];
    }
    const [verb, one, many] = VERB[op];
    return [n === 1 ? `${verb} ${one}` : `${verb} ${String(n)} ${many}`];
  });
  const tables = batch.datasets.map(tableTitle).filter((title) => title !== "");
  const where = tables.length === 0 ? "" : ` in ${tables.join(", ")}`;
  return `${parts.join(", ")}${where}`;
}

/** One change log row as a history line ("Range: 400 → 410"). */
export function describeRow(
  row: ChangeLogRow,
  fieldName: (id: string | null) => string | null,
): string {
  const field = fieldName(row.field_id) ?? (row.field_path ?? []).join(".");
  switch (row.op) {
    case "insert": {
      return "Created the record";
    }
    case "delete": {
      return "Deleted the record";
    }
    case "update": {
      return `${field}: ${shortValue(row.before)} → ${shortValue(row.after)}`;
    }
    case "link": {
      return `${field}: linked a record`;
    }
    case "unlink": {
      return `${field}: unlinked a record`;
    }
    default: {
      return "Changed the schema";
    }
  }
}

/** The latest update per top-level field path in a newest-first history ("who changed this"). */
export function lastChangeByPath(rows: readonly ChangeLogRow[]): Map<string, ChangeLogRow> {
  const latest = new Map<string, ChangeLogRow>();
  for (const row of rows) {
    const path = row.op === "update" && row.field_path !== null ? row.field_path.join(".") : null;
    if (path !== null && !latest.has(path)) {
      latest.set(path, row);
    }
  }
  return latest;
}

/** May this user revert this batch? Managers/owners any; contributors their own (§14.2). */
export function canRevert(
  batch: Pick<ActivityBatch, "actor" | "ops">,
  me: string,
  access: { canEditData: boolean; canEditSchema: boolean },
): boolean {
  const dataOnly = Object.keys(batch.ops).some((op) => op !== "schema");
  if (!dataOnly || !access.canEditData) {
    return false;
  }
  return access.canEditSchema || batch.actor === me;
}
