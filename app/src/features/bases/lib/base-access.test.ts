import { describe, expect, it, vi } from "vitest";

// The store's import chain validates `#/env` at import time (CI has no .env.local).
vi.mock("#/env", () => ({
  env: { VITE_SUPABASE_ANON_KEY: "test-anon-key", VITE_SUPABASE_URL: "http://127.0.0.1:54321" },
}));

import type { BaseTableRow } from "@/lib/store/bases";
import type { ProjectMemberRow } from "@/lib/store/project-members";

import {
  baseAccess,
  hiddenTableCount,
  landingTableId,
  tableAfterRemoval,
  visibleTables,
} from "./base-access";
import { mergeAccessRows } from "./member-rows";

function table(id: string, isJunction = false): BaseTableRow {
  return {
    baseId: "b1",
    createdAt: "",
    description: null,
    entryCount: 0,
    id,
    isJunction,
    primaryFieldId: null,
    title: id,
  };
}

describe("baseAccess — the §9 ladder", () => {
  it.each([
    [null, false, false, false],
    ["viewer", false, false, false],
    ["contributor", true, false, false],
    ["manager", true, true, false],
    ["owner", true, true, true],
  ] as const)("%s → data %s, schema %s, manage %s", (role, data, schema, manage) => {
    expect(baseAccess(role)).toStrictEqual({
      canEditData: data,
      canEditSchema: schema,
      canManage: manage,
      role,
    });
  });
});

describe("table tabs", () => {
  const tables = [table("a"), table("j", true), table("b")];

  it("hides junctions unless shown or open", () => {
    expect(visibleTables(tables, false, "a").map((row) => row.id)).toStrictEqual(["a", "b"]);
    expect(visibleTables(tables, false, "j").map((row) => row.id)).toStrictEqual(["a", "j", "b"]);
    expect(visibleTables(tables, true, undefined)).toHaveLength(3);
    expect(hiddenTableCount(tables)).toBe(1);
  });

  it("lands on the first non-junction table, else the first table, else nothing", () => {
    expect(landingTableId([table("j", true), table("a")])).toBe("a");
    expect(landingTableId([table("j", true)])).toBe("j");
    expect(landingTableId([])).toBeUndefined();
  });

  it("after a deletion opens the left neighbour, else the landing table", () => {
    expect(tableAfterRemoval(tables, "b")).toBe("a");
    expect(tableAfterRemoval(tables, "a")).toBe("b");
    expect(tableAfterRemoval([table("a")], "a")).toBeUndefined();
  });
});

function profile(id: string, name: string) {
  return { id, image: null, name };
}

describe("mergeAccessRows — effective role = max(project, base)", () => {
  it("merges per person and sorts by effective role", () => {
    const projectMembers = [
      { profile: profile("u1", "Ann"), role: "owner", userId: "u1" },
      { profile: profile("u2", "Bo"), role: "viewer", userId: "u2" },
      { profile: profile("u3", "Cy"), role: "manager", userId: "u3" },
    ] as unknown as ProjectMemberRow[];
    const rows = mergeAccessRows(projectMembers, [
      {
        addedBy: null,
        baseId: "b1",
        createdAt: "",
        profile: profile("u2", "Bo"),
        role: "manager",
        userId: "u2",
      },
      {
        addedBy: null,
        baseId: "b1",
        createdAt: "",
        profile: profile("u3", "Cy"),
        role: "viewer",
        userId: "u3",
      },
      {
        addedBy: null,
        baseId: "b1",
        createdAt: "",
        profile: profile("u4", "Di"),
        role: "contributor",
        userId: "u4",
      },
    ]);
    expect(rows.map((row) => [row.userId, row.effective])).toStrictEqual([
      ["u1", "owner"],
      ["u2", "manager"],
      ["u3", "manager"],
      ["u4", "contributor"],
    ]);
    expect(rows[3]).toMatchObject({ baseRole: "contributor", projectRole: undefined });
  });
});
