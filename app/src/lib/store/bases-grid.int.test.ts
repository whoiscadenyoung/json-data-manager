// Integration tests — Bases phase 3 (#374, migration 0045) against the local
// Supabase Postgres: the editable grid's write path. Same wire-client
// pattern as bases.int.test.ts (one rolled-back transaction per test).
//
//   * apply_row_changes — creates (client-chosen ids), cell updates through
//     set_cell (nested paths, new select options) and deletes in ONE
//     change_log batch;
//   * rows of another table are refused; viewers are refused.

import crypto from "node:crypto";

import { afterAll, afterEach, beforeEach, describe, expect, test } from "vitest";

import {
  ALICE,
  BOB,
  CAROL,
  DB_URL,
  dbUp,
  ensureUsers,
  sqlLit,
  WireSession,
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

interface Seed {
  base: string;
  models: string;
  other: string;
}

/** ALICE's base (BOB contributor, CAROL viewer): Models with name, tags, specs.range_km. */
async function seed(): Promise<Seed> {
  await s().begin();
  await s().asUser(ALICE);
  const project = crypto.randomUUID();
  await s().expectOk(
    `insert into public.projects (id, title, created_by) values (${sqlLit(project)}, 'grid int', ${sqlLit(ALICE)})`,
  );
  await s().expectOk(
    `insert into public.project_members (project_id, user_id, role) values
       (${sqlLit(project)}, ${sqlLit(BOB)}, 'contributor'),
       (${sqlLit(project)}, ${sqlLit(CAROL)}, 'viewer')`,
  );
  const base = String(await one(`select public.create_base(${sqlLit(project)}, 'CAV')`));
  const models = String(
    await one(`select id::text from public.datasets where base_id = ${sqlLit(base)}`),
  );
  const other = String(await one(`select public.create_base_table(${sqlLit(base)}, 'Other')`));
  await s().expectOk(
    `select public.add_field(${sqlLit(models)}, 'Tags', 'multi_select', '{"options":[{"value":"ev"}]}'::jsonb)`,
  );
  const specs = String(
    await one(`select public.add_field(${sqlLit(models)}, 'Specs', 'object')::text`),
  );
  await s().expectOk(
    `select public.add_field(${sqlLit(models)}, 'Range km', 'integer', '{}'::jsonb, ${sqlLit(specs)})`,
  );
  return { base, models, other };
}

function call(dataset: string, creates: unknown, updates: unknown, deletes: string[]): string {
  const ids = `array[${deletes.map((id) => sqlLit(id)).join(", ")}]::uuid[]`;
  return `select public.apply_row_changes(${sqlLit(dataset)}, ${sqlLit(creates)}::jsonb, ${sqlLit(updates)}::jsonb, ${ids})::text`;
}

describe.skipIf(!dbUp())("apply_row_changes (0045)", () => {
  test("one call creates, updates and deletes rows in one change_log batch", async () => {
    const { models } = await seed();
    const kept = String(
      await one(
        `insert into public.entries (dataset_id, data) values (${sqlLit(models)}, '{"name":"Ioniq"}') returning id::text`,
      ),
    );
    const gone = String(
      await one(
        `insert into public.entries (dataset_id, data) values (${sqlLit(models)}, '{"name":"Old"}') returning id::text`,
      ),
    );
    const fresh = crypto.randomUUID();
    await s().asUser(BOB);
    const result = JSON.parse(
      String(
        await one(
          call(
            models,
            [
              {
                cells: [
                  { path: ["name"], value: "Kona" },
                  { path: ["specs", "range_km"], value: 400 },
                ],
                id: fresh,
              },
            ],
            [{ entry: kept, path: ["tags"], value: ["ev"] }],
            [gone],
          ),
        ),
      ),
    ) as { batch_id: string; created: string[]; deleted: number; updated: number };
    expect(result).toMatchObject({ created: [fresh], deleted: 1, updated: 1 });
    expect(await one(`select data::text from public.entries where id = ${sqlLit(fresh)}`)).toBe(
      '{"name": "Kona", "specs": {"range_km": 400}}',
    );
    expect(await one(`select data->>'tags' from public.entries where id = ${sqlLit(kept)}`)).toBe(
      '["ev"]',
    );
    expect(await one(`select count(*)::text from public.entries where id = ${sqlLit(gone)}`)).toBe(
      "0",
    );
    expect(
      await one(
        `select count(distinct batch_id)::text from public.change_log where entry_id in (${sqlLit(fresh)}, ${sqlLit(kept)}, ${sqlLit(gone)}) and op <> 'schema'`,
      ),
    ).toBe("1");
  });

  test("refuses rows of another table, contributors' new options and viewers", async () => {
    const { models, other } = await seed();
    const row = String(
      await one(
        `insert into public.entries (dataset_id, data) values (${sqlLit(other)}, '{}') returning id::text`,
      ),
    );
    await s().asUser(BOB);
    expect(await s().denied(call(models, [], [], [row]))).toMatch(/not in this table/);
    expect(
      await s().denied(call(models, [], [{ entry: row, path: ["name"], value: "x" }], [])),
    ).toMatch(/not in this table/);
    expect(
      await s().denied(call(models, [{ cells: [{ path: ["tags"], value: ["new"] }] }], [], [])),
    ).toMatch(/only managers can add options/);
    await s().asUser(CAROL);
    expect(await s().denied(call(models, [{ cells: [] }], [], []))).toMatch(/not edit its data/);
  });
});
