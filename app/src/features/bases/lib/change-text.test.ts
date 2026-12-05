import { describe, expect, it } from "vitest";

import type { ActivityBatch, ChangeLogRow } from "@/lib/store/bases";

import {
  canRevert,
  describeRow,
  lastChangeByPath,
  shortValue,
  summarizeBatch,
} from "./change-text";

function row(partial: Partial<ChangeLogRow>): ChangeLogRow {
  return {
    actor: "u1",
    after: null,
    at: "2026-12-05T00:00:00Z",
    batch_id: "b1",
    before: null,
    dataset_id: "t1",
    entry_id: "e1",
    field_id: null,
    field_path: null,
    id: 1,
    op: "update",
    ...partial,
  };
}

const batch: ActivityBatch = {
  actor: "u1",
  at: "2026-12-05T00:00:00Z",
  batch_id: "b1",
  count: 4,
  datasets: ["t1"],
  last_at: "2026-12-05T00:00:00Z",
  ops: { link: 1, update: 3 },
  rows: [],
};

describe("change text", () => {
  it("summarizes a batch by op and table", () => {
    expect(summarizeBatch(batch, () => "Models")).toBe("edited 3 cells, linked a record in Models");
  });

  it("describes rows with field names and short values", () => {
    expect(describeRow(row({ after: 410, before: 400, field_id: "f" }), () => "Range")).toBe(
      "Range: 400 → 410",
    );
    expect(describeRow(row({ field_path: ["specs", "km"] }), () => null)).toBe("specs.km: — → —");
    expect(shortValue("x".repeat(50), 10)).toBe("xxxxxxxxx…");
  });

  it("finds the latest change per path in a newest-first list", () => {
    const latest = lastChangeByPath([
      row({ field_path: ["range"], id: 3 }),
      row({ field_path: ["range"], id: 2 }),
      row({ field_path: ["name"], id: 1 }),
    ]);
    expect([...latest].map(([path, r]) => [path, r.id])).toStrictEqual([
      ["range", 3],
      ["name", 1],
    ]);
  });

  it("lets contributors revert only their own data batches", () => {
    const contributor = { canEditData: true, canEditSchema: false };
    expect(canRevert(batch, "u1", contributor)).toBe(true);
    expect(canRevert(batch, "u2", contributor)).toBe(false);
    expect(canRevert(batch, "u2", { canEditData: true, canEditSchema: true })).toBe(true);
    expect(canRevert({ actor: "u1", ops: { schema: 1 } }, "u1", contributor)).toBe(false);
  });
});
