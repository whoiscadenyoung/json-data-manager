// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";

vi.mock("#/env", () => ({
  env: { VITE_SUPABASE_ANON_KEY: "test-anon-key", VITE_SUPABASE_URL: "http://127.0.0.1:54321" },
}));

import { addMember, create, createTable, maxRole, renameTable } from "./bases";
import { firstArg, queryAt, stubSupabase } from "./test-support";

function present<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) {
    throw new Error("Expected a value.");
  }
  return value;
}

describe("bases store — RPC and write shapes (#373)", () => {
  it("create calls create_base with the project and details", async () => {
    const { client, queries, respond } = stubSupabase();
    respond(() => ({ data: "b1" }));
    const id = await create(
      { description: "About", icon: "🚗", name: "CAV", projectId: "p1" },
      { supabase: client },
    );
    expect(id).toBe("b1");
    const rpc = present(queryAt(queries, 0));
    expect(rpc.rpc).toBe("create_base");
    expect(rpc.rpcArgs).toStrictEqual({
      p_description: "About",
      p_icon: "🚗",
      p_name: "CAV",
      p_project: "p1",
    });
  });

  it("refuses blank names before any request", async () => {
    const { client, queries } = stubSupabase();
    await expect(create({ name: "  ", projectId: "p1" }, { supabase: client })).rejects.toThrow(
      /needs a name/,
    );
    await expect(createTable({ baseId: "b1", title: "" }, { supabase: client })).rejects.toThrow(
      /needs a name/,
    );
    await expect(renameTable({ tableId: "t1", title: " " }, { supabase: client })).rejects.toThrow(
      /needs a name/,
    );
    expect(queries).toHaveLength(0);
  });

  it("createTable calls create_base_table with the trimmed title", async () => {
    const { client, queries, respond } = stubSupabase();
    respond(() => ({ data: "t1" }));
    await createTable({ baseId: "b1", title: " Models " }, { supabase: client });
    const rpc = present(queryAt(queries, 0));
    expect(rpc.rpc).toBe("create_base_table");
    expect(rpc.rpcArgs).toStrictEqual({ p_base: "b1", p_title: "Models" });
  });

  it("addMember resolves the email through base_invite_resolve, then upserts the grant", async () => {
    const { client, queries, respond } = stubSupabase();
    respond((query) =>
      query.rpc === "base_invite_resolve"
        ? { data: "u2" }
        : {
            data: {
              baseId: "b1",
              profile: { id: "u2", image: null, name: "Bo" },
              role: "contributor",
              userId: "u2",
            },
          },
    );
    const row = await addMember(
      { baseId: "b1", email: "bo@example.com", role: "contributor" },
      { supabase: client },
    );
    expect(present(row).userId).toBe("u2");
    expect(present(queryAt(queries, 0)).rpcArgs).toStrictEqual({
      p_base: "b1",
      p_email: "bo@example.com",
    });
    const upsert = present(queryAt(queries, 1));
    expect(upsert.table).toBe("base_members");
    expect(firstArg(upsert, "upsert")).toStrictEqual({
      base_id: "b1",
      role: "contributor",
      user_id: "u2",
    });
  });

  it("addMember throws for an unknown email", async () => {
    const { client, respond } = stubSupabase();
    respond(() => ({ data: null }));
    await expect(
      addMember({ baseId: "b1", email: "x@example.com", role: "viewer" }, { supabase: client }),
    ).rejects.toThrow(/No account/);
  });

  it("maxRole picks the higher grant", () => {
    expect(maxRole("viewer", "contributor")).toBe("contributor");
    expect(maxRole("owner", "manager")).toBe("owner");
    expect(maxRole(undefined, "viewer")).toBe("viewer");
    expect(maxRole(undefined, undefined)).toBeUndefined();
  });
});
