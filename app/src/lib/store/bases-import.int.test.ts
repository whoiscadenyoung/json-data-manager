// Integration tests — Bases phase 7 (#378, migration 0048): import_base_tables
// creates tables, field trees, rows and links in ONE batch, and refuses
// contributors.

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

const PAYLOAD = {
  links: [
    { field: "manufacturer", from: "f1", table: "features", to: ["gm"] },
    { field: "parent_group", from: "cad", table: "makers", to: ["gm"] },
  ],
  tables: [
    {
      fields: [
        { key: "name", name: "Name", type: "text" },
        { config: { target: "makers" }, key: "parent_group", name: "Parent group", type: "link" },
      ],
      primary: "name",
      ref: "makers",
      rows: [
        { data: { name: "GM" }, ref: "gm" },
        { data: { name: "Cadillac" }, ref: "cad" },
      ],
      title: "Manufacturers",
    },
    {
      fields: [
        { key: "feature_name", name: "Feature name", type: "text" },
        { key: "hands_free", name: "Hands free", type: "checkbox" },
        {
          children: [
            {
              children: [{ key: "url", name: "URL", type: "url" }],
              key: "[]",
              name: "Item",
              type: "object",
            },
          ],
          key: "links",
          name: "Links",
          type: "list",
        },
        {
          config: { allow_multiple: false, inverse_name: "Features", target: "makers" },
          key: "manufacturer",
          name: "Manufacturer",
          type: "link",
        },
        {
          config: { link: "manufacturer" },
          key: "maker_count",
          name: "Maker count",
          type: "count",
        },
      ],
      primary: "feature_name",
      ref: "features",
      rows: [
        {
          data: {
            feature_name: "Super Cruise",
            hands_free: true,
            links: [{ url: "https://gm.com" }],
          },
          ref: "f1",
        },
        { data: { feature_name: "ProPILOT Assist", hands_free: false }, ref: "f2" },
      ],
      title: "Features",
    },
  ],
};

async function seedBase(): Promise<string> {
  await s().begin();
  await s().asUser(ALICE);
  const project = crypto.randomUUID();
  await s().expectOk(
    `insert into public.projects (id, title, created_by) values (${sqlLit(project)}, 'import int', ${sqlLit(ALICE)})`,
  );
  await s().expectOk(
    `insert into public.project_members (project_id, user_id, role) values (${sqlLit(project)}, ${sqlLit(BOB)}, 'contributor')`,
  );
  return String(await one(`select public.create_base(${sqlLit(project)}, 'CAV')`));
}

function must<T>(value: T | undefined | null): T {
  if (value === undefined || value === null) throw new Error("missing value");
  return value;
}

describe.skipIf(!dbUp())("import_base_tables (0048)", () => {
  test("creates tables, nested fields, rows and links in one batch", async () => {
    const base = await seedBase();
    const result = JSON.parse(
      String(
        await one(
          `select public.import_base_tables(${sqlLit(base)}, ${sqlLit(PAYLOAD)}::jsonb)::text`,
        ),
      ),
    ) as { tables: Record<string, string>; rows: number; links: number; batch_id: string };
    expect(result).toMatchObject({ links: 2, rows: 4 });
    const features = String(result.tables.features);
    expect(
      await one(
        `select string_agg(key || ':' || type, ',' order by position, key) from public.fields where dataset_id = ${sqlLit(features)} and parent_field_id is null`,
      ),
    ).toBe("feature_name:text,hands_free:checkbox,links:list,manufacturer:link,maker_count:count");
    expect(
      await one(
        `select f.key from public.datasets d join public.fields f on f.id = d.primary_field_id where d.id = ${sqlLit(features)}`,
      ),
    ).toBe("feature_name");
    const page = JSON.parse(
      String(
        await one(
          `select public.table_rows(${sqlLit(features)}, null, '[{"path":"feature_name","dir":"desc"}]'::jsonb)::text`,
        ),
      ),
    ) as { rows: Array<{ data: Record<string, unknown>; computed: Record<string, unknown> }> };
    expect(page.rows.map((r) => r.data.feature_name)).toEqual(["Super Cruise", "ProPILOT Assist"]);
    expect(Object.values(must(page.rows[0]).computed ?? {})).toEqual([1]);
    expect(
      await one(
        `select count(distinct batch_id)::text from public.change_log where base_id = ${sqlLit(base)} and batch_id = ${sqlLit(result.batch_id)}`,
      ),
    ).toBe("1");
    expect(
      await one(
        `select count(*)::text from public.change_log where batch_id = ${sqlLit(result.batch_id)} and after ? 'import'`,
      ),
    ).toBe("1");
  });

  test("contributors cannot import", async () => {
    const base = await seedBase();
    await s().asUser(BOB);
    expect(
      await s().denied(
        `select public.import_base_tables(${sqlLit(base)}, ${sqlLit(PAYLOAD)}::jsonb)`,
      ),
    ).toMatch(/Only base managers/);
  });
});
