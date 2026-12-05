// Integration tests — Bases phase 9 (#380, migration 0049): publish_base
// freezes every table (rows via dataset_versions, fields, links) at one
// change_log mark; later edits don't touch the version; the diff is the
// change_log between marks; contributors can't publish.

import crypto from "node:crypto";

import { afterAll, afterEach, beforeEach, describe, expect, test } from "vitest";

import { ALICE, BOB, DB_URL, dbUp, ensureUsers, sqlLit, WireSession } from "./int-helpers.int.test";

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

function must<T>(value: T | undefined | null): T {
  if (value === undefined || value === null) throw new Error("missing value");
  return value;
}

describe.skipIf(!dbUp())("base versions (0049)", () => {
  test("publish freezes rows, fields and links; the diff spans later changes", async () => {
    await s().begin();
    await s().asUser(ALICE);
    const project = crypto.randomUUID();
    await s().expectOk(
      `insert into public.projects (id, title, created_by) values (${sqlLit(project)}, 'versions int', ${sqlLit(ALICE)})`,
    );
    await s().expectOk(
      `insert into public.project_members (project_id, user_id, role) values (${sqlLit(project)}, ${sqlLit(BOB)}, 'contributor')`,
    );
    const base = String(await one(`select public.create_base(${sqlLit(project)}, 'CAV')`));
    const makers = String(
      await one(`select id::text from public.datasets where base_id = ${sqlLit(base)}`),
    );
    const models = String(await one(`select public.create_base_table(${sqlLit(base)}, 'Models')`));
    const maker = String(
      await one(
        `select public.add_field(${sqlLit(models)}, 'Maker', 'link', ${sqlLit({ target_dataset_id: makers })}::jsonb)::text`,
      ),
    );
    const gm = String(
      await one(
        `insert into public.entries (dataset_id, data) values (${sqlLit(makers)}, '{"name":"GM"}') returning id::text`,
      ),
    );
    const bolt = String(
      await one(
        `insert into public.entries (dataset_id, data) values (${sqlLit(models)}, '{"name":"Bolt"}') returning id::text`,
      ),
    );
    await s().expectOk(
      `select public.set_links(${sqlLit(bolt)}, ${sqlLit(maker)}, array[${sqlLit(gm)}]::uuid[], ${sqlLit(crypto.randomUUID())})`,
    );

    const v1 = String(await one(`select public.publish_base(${sqlLit(base)}, 'First')::text`));
    expect(await one(`select lifecycle from public.bases where id = ${sqlLit(base)}`)).toBe(
      "published",
    );
    expect(
      await one(
        `select count(*)::text from public.base_version_tables where version_id = ${sqlLit(v1)}`,
      ),
    ).toBe("2");

    // a later edit changes the live row, not the frozen one
    await s().expectOk(
      `select public.set_cell(${sqlLit(bolt)}, array['name'], '"Bolt EUV"'::jsonb, ${sqlLit(crypto.randomUUID())})`,
    );
    const frozen = JSON.parse(
      String(await one(`select public.base_version_rows(${sqlLit(v1)}, ${sqlLit(models)})::text`)),
    ) as { total: number; rows: Array<{ data: { name: string }; links: Record<string, unknown> }> };
    expect(frozen.total).toBe(1);
    const row = must(frozen.rows[0]);
    expect(row.data.name).toBe("Bolt");
    expect(row.links[maker]).toEqual([{ id: gm, label: "GM" }]);

    const diff = JSON.parse(
      String(
        await one(`select public.base_version_diff(${sqlLit(base)}, ${sqlLit(v1)}, null)::text`),
      ),
    ) as { total: number; rows: Array<{ op: string; after: unknown }> };
    expect(diff.total).toBe(1);
    expect(must(diff.rows[0])).toMatchObject({ after: "Bolt EUV", op: "update" });

    const v2 = String(await one(`select public.publish_base(${sqlLit(base)})::text`));
    expect(await one(`select label from public.base_versions where id = ${sqlLit(v2)}`)).toBe("v2");
    expect(
      await one(
        `select count(*)::text from public.tags where dataset_id = ${sqlLit(models)} and name like 'base:%' and retired_at is null`,
      ),
    ).toBe("2");

    await s().asUser(BOB);
    expect(await s().denied(`select public.publish_base(${sqlLit(base)})`)).toMatch(
      /Only base managers/,
    );
  });
});
