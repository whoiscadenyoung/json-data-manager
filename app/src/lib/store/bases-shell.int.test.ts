// Integration tests — Bases phase 2 (#373, migration 0044) against the local
// Supabase Postgres: the base shell's database half. Same wire-client
// pattern as bases.int.test.ts (one rolled-back transaction per test).
//
//   * create_base — project manager+ only; makes the base AND its first blank
//     table (primary Text field) in one call; the creator owns the base;
//   * base tables are project_artifacts memberships of the base's project,
//     born and removed with the table, never removed on their own;
//   * base_invite_resolve — base owners only.

import crypto from "node:crypto";

import { afterAll, afterEach, beforeEach, describe, expect, test } from "vitest";

import {
  ALICE,
  BOB,
  CAROL,
  DB_URL,
  dbUp,
  ensureUsers,
  WireSession,
  sqlLit,
} from "./int-helpers.int.test";

let session: WireSession | undefined;

function s(): WireSession {
  if (session === undefined) throw new Error("integration session not connected");
  return session;
}

beforeEach(async () => {
  if (dbUp() && !session) {
    session = await WireSession.connect(DB_URL);
    await ensureUsers(session);
  }
});

afterAll(async () => {
  if (session) await session.close();
  session = undefined;
});

afterEach(async () => {
  if (session) await session.rollbackIfOpen();
});

async function one(sql: string): Promise<string | null> {
  const rows = await s().expectOk(sql);
  const first = rows[0];
  if (first === undefined) throw new Error(`no rows: ${sql}`);
  return Object.values(first)[0] ?? null;
}

/** ALICE's project with BOB as manager and CAROL as contributor. */
async function project(): Promise<string> {
  await s().begin();
  await s().asUser(ALICE);
  const id = crypto.randomUUID();
  await s().expectOk(
    `insert into public.projects (id, title, created_by) values (${sqlLit(id)}, 'shell int', ${sqlLit(ALICE)})`,
  );
  await s().expectOk(
    `insert into public.project_members (project_id, user_id, role) values
       (${sqlLit(id)}, ${sqlLit(BOB)}, 'manager'),
       (${sqlLit(id)}, ${sqlLit(CAROL)}, 'contributor')`,
  );
  return id;
}

async function createBase(projectId: string, name: string): Promise<string> {
  const id = await one(`select public.create_base(${sqlLit(projectId)}, ${sqlLit(name)}, 'about')`);
  if (id === null) throw new Error("create_base returned null");
  return id;
}

describe.skipIf(!dbUp())("create_base (0044)", () => {
  test("a manager creates a base with one blank table and owns it; a contributor cannot", async () => {
    const projectId = await project();
    await s().asUser(BOB);
    const base = await createBase(projectId, "  CAV  ");
    expect(
      await one(`select name || '|' || description from public.bases where id = ${sqlLit(base)}`),
    ).toBe("CAV|about");
    expect(await one(`select public.base_role(${sqlLit(base)}, ${sqlLit(BOB)})`)).toBe("owner");
    expect(await one(`select title from public.datasets where base_id = ${sqlLit(base)}`)).toBe(
      "Table 1",
    );
    expect(
      await one(
        `select f.type || '|' || f.name from public.datasets d join public.fields f on f.id = d.primary_field_id where d.base_id = ${sqlLit(base)}`,
      ),
    ).toBe("text|Name");

    // The base owner (not the project owner) may delete it and manage members.
    expect(await one(`select public.can_manage_base(${sqlLit(base)})::text`)).toBe("true");

    await s().asUser(CAROL);
    expect(await s().denied(`select public.create_base(${sqlLit(projectId)}, 'Nope')`)).toMatch(
      /Only project managers/,
    );
  });
});

describe.skipIf(!dbUp())("base tables in the project catalog (0044)", () => {
  test("tables join project_artifacts at birth, leave at deletion, and never leave alone", async () => {
    const projectId = await project();
    const base = await createBase(projectId, "CAV");
    const second = await one(`select public.create_base_table(${sqlLit(base)}, 'Models')`);
    if (second === null) throw new Error("no table");
    const memberships = async (): Promise<number> =>
      await s().count(
        `select count(*) from public.project_artifacts pa join public.datasets d on d.id::text = pa.artifact_id
         where pa.project_id = ${sqlLit(projectId)} and d.base_id = ${sqlLit(base)} and pa.role = 'owned'`,
      );
    expect(await memberships()).toBe(2);
    expect(
      await one(`select artifact_count::text from public.projects where id = ${sqlLit(projectId)}`),
    ).toBe("2");

    // Removing the membership alone is refused (even for the project owner).
    expect(
      await s().denied(
        `delete from public.project_artifacts where project_id = ${sqlLit(projectId)} and artifact_id = ${sqlLit(second)}`,
      ),
    ).toMatch(/stays in its project/);

    // A contributor cannot delete a table (schema); a manager can, and the membership goes with it.
    await s().asUser(CAROL);
    expect(await s().denied(`delete from public.datasets where id = ${sqlLit(second)}`)).toMatch(
      /0 rows/,
    );
    await s().asUser(BOB);
    await s().expectOk(`delete from public.datasets where id = ${sqlLit(second)}`);
    expect(await memberships()).toBe(1);

    // Deleting the base (its owner — ALICE created it) takes every membership.
    await s().asUser(ALICE);
    await s().expectOk(`delete from public.bases where id = ${sqlLit(base)}`);
    expect(
      await s().count(
        `select count(*) from public.project_artifacts where project_id = ${sqlLit(projectId)}`,
      ),
    ).toBe(0);
  });

  test("deleting the project still cascades its base tables' memberships", async () => {
    const projectId = await project();
    await createBase(projectId, "CAV");
    await s().expectOk(`delete from public.projects where id = ${sqlLit(projectId)}`);
    await s().asAdmin();
    expect(
      await s().count(
        `select count(*) from public.project_artifacts where project_id = ${sqlLit(projectId)}`,
      ),
    ).toBe(0);
  });
});

describe.skipIf(!dbUp())("base members (0044)", () => {
  test("base_invite_resolve answers base owners only", async () => {
    const projectId = await project();
    const base = await createBase(projectId, "CAV");
    expect(
      await one(`select public.base_invite_resolve(${sqlLit(base)}, 'Carol@Int.Test')::text`),
    ).toBe(CAROL);
    expect(
      await one(
        `select coalesce(public.base_invite_resolve(${sqlLit(base)}, 'nobody@int.test')::text, 'none')`,
      ),
    ).toBe("none");
    // BOB is a project manager, not a base owner.
    await s().asUser(BOB);
    expect(
      await s().denied(`select public.base_invite_resolve(${sqlLit(base)}, 'carol@int.test')`),
    ).toMatch(/Only base owners/);
    // The owner raises CAROL to manager on this base only.
    await s().asUser(ALICE);
    await s().expectOk(
      `insert into public.base_members (base_id, user_id, role) values (${sqlLit(base)}, ${sqlLit(CAROL)}, 'manager')`,
    );
    await s().asUser(CAROL);
    expect(await one(`select public.can_edit_base_schema(${sqlLit(base)})::text`)).toBe("true");
    expect(await one(`select public.can_manage_base(${sqlLit(base)})::text`)).toBe("false");
  });
});
