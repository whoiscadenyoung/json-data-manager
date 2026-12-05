// Integration tests — Bases phase 6 (#377, migration 0047) against a
// Supabase Postgres: change log surfaces and undo. Same wire-client pattern
// as bases-links.int.test.ts (one rolled-back transaction per test).
//
//   * base_activity groups by batch and filters by actor/table;
//   * revert_batch undoes cells, created/deleted rows and links as ONE new
//     batch; conflicts stop it unless forced; contributors revert only their
//     own batches, managers anyone's;
//   * restore_record rewinds one record (cells + links) to a log point.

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

async function json<T>(sql: string): Promise<T> {
  return JSON.parse(String(await one(sql))) as T;
}

interface Seed {
  base: string;
  makers: string;
  models: string;
  maker: string;
}

async function seed(): Promise<Seed> {
  await s().begin();
  await s().asUser(ALICE);
  const project = crypto.randomUUID();
  await s().expectOk(
    `insert into public.projects (id, title, created_by) values (${sqlLit(project)}, 'history int', ${sqlLit(ALICE)})`,
  );
  await s().expectOk(
    `insert into public.project_members (project_id, user_id, role) values (${sqlLit(project)}, ${sqlLit(BOB)}, 'contributor')`,
  );
  const base = String(await one(`select public.create_base(${sqlLit(project)}, 'CAV')`));
  const makers = String(
    await one(`select id::text from public.datasets where base_id = ${sqlLit(base)}`),
  );
  const models = String(await one(`select public.create_base_table(${sqlLit(base)}, 'Models')`));
  await s().expectOk(`select public.add_field(${sqlLit(models)}, 'Range', 'integer')`);
  const maker = String(
    await one(
      `select public.add_field(${sqlLit(models)}, 'Maker', 'link', ${sqlLit({ target_dataset_id: makers })}::jsonb)::text`,
    ),
  );
  return { base, maker, makers, models };
}

function apply(
  dataset: string,
  args: { creates?: unknown; updates?: unknown; deletes?: string[]; links?: unknown },
): string {
  const deletes = `array[${(args.deletes ?? []).map((id) => sqlLit(id)).join(", ")}]::uuid[]`;
  return `select public.apply_row_changes(${sqlLit(dataset)}, ${sqlLit(args.creates ?? [])}::jsonb, ${sqlLit(args.updates ?? [])}::jsonb, ${deletes}, ${sqlLit(crypto.randomUUID())}, ${sqlLit(args.links ?? [])}::jsonb)::text`;
}

async function row(dataset: string, data: object): Promise<string> {
  return String(
    await one(
      `insert into public.entries (dataset_id, data) values (${sqlLit(dataset)}, ${sqlLit(data)}::jsonb) returning id::text`,
    ),
  );
}

describe.skipIf(!dbUp())("change log undo (0047)", () => {
  test("revert_batch undoes cells, rows and links as one new batch", async () => {
    const { maker, makers, models } = await seed();
    const gm = await row(makers, { name: "GM" });
    const bolt = await row(models, { name: "Bolt", range: 400 });
    const gone = await row(models, { name: "Old" });
    await s().asUser(BOB);
    const fresh = crypto.randomUUID();
    const change = await json<{ batch_id: string }>(
      apply(models, {
        creates: [{ cells: [{ path: ["name"], value: "Kona" }], id: fresh }],
        deletes: [gone],
        links: [{ entry: bolt, field: maker, to: [gm] }],
        updates: [{ entry: bolt, path: ["range"], value: 410 }],
      }),
    );
    const result = await json<{ batch_id: string; conflicts: unknown[]; reverted: number }>(
      `select public.revert_batch(${sqlLit(change.batch_id)})::text`,
    );
    expect(result.conflicts).toEqual([]);
    expect(result.batch_id).not.toBe(change.batch_id);
    expect(await one(`select data->>'range' from public.entries where id = ${sqlLit(bolt)}`)).toBe(
      "400",
    );
    expect(await one(`select count(*)::text from public.entries where id = ${sqlLit(fresh)}`)).toBe(
      "0",
    );
    expect(await one(`select data->>'name' from public.entries where id = ${sqlLit(gone)}`)).toBe(
      "Old",
    );
    expect(
      await one(
        `select count(*)::text from public.record_links where from_entry = ${sqlLit(bolt)}`,
      ),
    ).toBe("0");
    expect(
      await one(
        `select count(distinct batch_id)::text from public.change_log where batch_id = ${sqlLit(result.batch_id)}`,
      ),
    ).toBe("1");
  });

  test("a later edit of the same cell is a conflict unless forced", async () => {
    const { models } = await seed();
    const bolt = await row(models, { name: "Bolt", range: 400 });
    const first = await json<{ batch_id: string }>(
      apply(models, { updates: [{ entry: bolt, path: ["range"], value: 410 }] }),
    );
    await s().expectOk(apply(models, { updates: [{ entry: bolt, path: ["range"], value: 420 }] }));
    const blocked = await json<{ batch_id: string | null; conflicts: unknown[] }>(
      `select public.revert_batch(${sqlLit(first.batch_id)})::text`,
    );
    expect(blocked.batch_id).toBeNull();
    expect(blocked.conflicts).toHaveLength(1);
    expect(await one(`select data->>'range' from public.entries where id = ${sqlLit(bolt)}`)).toBe(
      "420",
    );
    await s().expectOk(`select public.revert_batch(${sqlLit(first.batch_id)}, true)`);
    expect(await one(`select data->>'range' from public.entries where id = ${sqlLit(bolt)}`)).toBe(
      "400",
    );
  });

  test("contributors revert only their own batches", async () => {
    const { models } = await seed();
    const bolt = await row(models, { name: "Bolt" });
    const alices = await json<{ batch_id: string }>(
      apply(models, { updates: [{ entry: bolt, path: ["range"], value: 1 }] }),
    );
    await s().asUser(BOB);
    expect(await s().denied(`select public.revert_batch(${sqlLit(alices.batch_id)})`)).toMatch(
      /Only managers/,
    );
  });

  test("restore_record rewinds a record to a log point; base_activity groups batches", async () => {
    const { base, models } = await seed();
    const bolt = await row(models, { name: "Bolt", range: 400 });
    await s().expectOk(apply(models, { updates: [{ entry: bolt, path: ["range"], value: 410 }] }));
    const mark = String(
      await one(`select max(id)::text from public.change_log where entry_id = ${sqlLit(bolt)}`),
    );
    await s().expectOk(apply(models, { updates: [{ entry: bolt, path: ["range"], value: 420 }] }));
    await s().expectOk(
      apply(models, { updates: [{ entry: bolt, path: ["name"], value: "Bolt EV" }] }),
    );
    await s().expectOk(`select public.restore_record(${sqlLit(bolt)}, ${mark})`);
    expect(await one(`select data::text from public.entries where id = ${sqlLit(bolt)}`)).toBe(
      '{"name": "Bolt", "range": 410}',
    );
    const feed = await json<Array<{ count: number; ops: Record<string, number> }>>(
      `select public.base_activity(${sqlLit(base)}, 3, null, null, ${sqlLit(models)})::text`,
    );
    expect(feed).toHaveLength(3);
    expect(feed[0]).toMatchObject({ count: 2, ops: { update: 2 } });
  });
});
