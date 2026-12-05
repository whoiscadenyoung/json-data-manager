// Integration tests — Bases phase 4 (#375, migration 0046) against a
// Supabase Postgres: link fields end to end. Same wire-client pattern as
// bases-grid.int.test.ts (one rolled-back transaction per test).
//
//   * add_field link → inverse on the target; self-links with a named inverse;
//   * apply_row_changes creates a record in the TARGET table (primary set)
//     and links to it, in one change_log batch;
//   * set_links honours the inverse side's allow_multiple (a one-to-many link
//     moves the target);
//   * link_candidates / link_match_labels;
//   * table_rows: lookup, rollup, count, link filters and sorts.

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

function present<T>(value: T | undefined): T {
  if (value === undefined) throw new Error("missing row");
  return value;
}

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
  makers: string;
  models: string;
  /** Models → Manufacturer (one), inverse Manufacturers → Models (many). */
  maker: string;
  inverse: string;
}

/** ALICE's base (BOB contributor): Manufacturers and Models with a one-to-many link. */
async function seed(): Promise<Seed> {
  await s().begin();
  await s().asUser(ALICE);
  const project = crypto.randomUUID();
  await s().expectOk(
    `insert into public.projects (id, title, created_by) values (${sqlLit(project)}, 'links int', ${sqlLit(ALICE)})`,
  );
  await s().expectOk(
    `insert into public.project_members (project_id, user_id, role) values (${sqlLit(project)}, ${sqlLit(BOB)}, 'contributor')`,
  );
  const base = String(await one(`select public.create_base(${sqlLit(project)}, 'CAV')`));
  const makers = String(
    await one(`select id::text from public.datasets where base_id = ${sqlLit(base)}`),
  );
  await s().expectOk(
    `update public.datasets set title = 'Manufacturers' where id = ${sqlLit(makers)}`,
  );
  const models = String(await one(`select public.create_base_table(${sqlLit(base)}, 'Models')`));
  await s().expectOk(`select public.add_field(${sqlLit(models)}, 'Range', 'integer')`);
  const maker = String(
    await one(
      `select public.add_field(${sqlLit(models)}, 'Manufacturer', 'link', ${sqlLit({
        allow_multiple: false,
        inverse_name: "Models",
        target_dataset_id: makers,
      })}::jsonb)::text`,
    ),
  );
  const inverse = String(
    await one(`select config->>'inverse_field_id' from public.fields where id = ${sqlLit(maker)}`),
  );
  return { inverse, maker, makers, models };
}

async function row(dataset: string, name: string, extra: object = {}): Promise<string> {
  return String(
    await one(
      `insert into public.entries (dataset_id, data) values (${sqlLit(dataset)}, ${sqlLit({ name, ...extra })}::jsonb) returning id::text`,
    ),
  );
}

function apply(dataset: string, args: { creates?: unknown; links?: unknown }): string {
  return `select public.apply_row_changes(${sqlLit(dataset)}, ${sqlLit(args.creates ?? [])}::jsonb, '[]'::jsonb, '{}'::uuid[], null, ${sqlLit(args.links ?? [])}::jsonb)::text`;
}

describe.skipIf(!dbUp())("link fields (0046)", () => {
  test("add_field pairs an inverse on the target; self-links take a named inverse", async () => {
    const { inverse, maker, makers } = await seed();
    const inv = await json<{ name: string; dataset_id: string; config: Record<string, unknown> }>(
      `select jsonb_build_object('name', name, 'dataset_id', dataset_id, 'config', config)::text from public.fields where id = ${sqlLit(inverse)}`,
    );
    expect(inv.name).toBe("Models");
    expect(inv.dataset_id).toBe(makers);
    expect(inv.config).toMatchObject({ inverse_field_id: maker, is_inverse: true });

    const parent = String(
      await one(
        `select public.add_field(${sqlLit(makers)}, 'Parent group', 'link', ${sqlLit({
          allow_multiple: false,
          inverse_name: "Brands",
          target_dataset_id: makers,
        })}::jsonb)::text`,
      ),
    );
    expect(
      await one(
        `select string_agg(name, ',' order by position) from public.fields where dataset_id = ${sqlLit(makers)} and type = 'link'`,
      ),
    ).toBe("Models,Parent group,Brands");
    const gm = await row(makers, "GM");
    const cadillac = await row(makers, "Cadillac");
    await s().asUser(BOB);
    await s().expectOk(apply(makers, { links: [{ entry: cadillac, field: parent, to: [gm] }] }));
    const page = await json<{ rows: Array<{ id: string; links: Record<string, unknown> }> }>(
      `select public.table_rows(${sqlLit(makers)}, null, '[{"path":"name","dir":"asc"}]'::jsonb)::text`,
    );
    const brands = String(
      await one(
        `select config->>'inverse_field_id' from public.fields where id = ${sqlLit(parent)}`,
      ),
    );
    expect(present(page.rows.find((r) => r.id === gm)).links[brands]).toEqual([
      { id: cadillac, label: "Cadillac" },
    ]);
  });

  test("apply_row_changes creates a target record inline and links it in one batch", async () => {
    const { maker, makers, models } = await seed();
    const escalade = await row(models, "Escalade");
    const fresh = crypto.randomUUID();
    await s().asUser(BOB);
    const result = await json<{ created: string[]; linked: number; batch_id: string }>(
      apply(models, {
        creates: [{ dataset: makers, id: fresh, primary: "Cadillac" }],
        links: [{ entry: escalade, field: maker, to: [fresh] }],
      }),
    );
    expect(result).toMatchObject({ created: [fresh], linked: 1 });
    expect(await one(`select data->>'name' from public.entries where id = ${sqlLit(fresh)}`)).toBe(
      "Cadillac",
    );
    expect(
      await one(
        `select count(distinct batch_id)::text from public.change_log where entry_id in (${sqlLit(fresh)}, ${sqlLit(escalade)})`,
      ),
    ).toBe("1");
    // a single link field refuses two targets
    expect(
      await s().denied(
        apply(models, {
          links: [{ entry: escalade, field: maker, to: [fresh, fresh, crypto.randomUUID()] }],
        }),
      ),
    ).toMatch(/at most one/);
  });

  test("the inverse side's allow_multiple=false moves the target", async () => {
    const { inverse, makers, models } = await seed();
    const gm = await row(makers, "GM");
    const ford = await row(makers, "Ford");
    const bolt = await row(models, "Bolt");
    await s().asUser(BOB);
    // from the many side (Manufacturers.Models): Bolt can have one Manufacturer
    await s().expectOk(apply(makers, { links: [{ entry: gm, field: inverse, to: [bolt] }] }));
    await s().expectOk(apply(makers, { links: [{ entry: ford, field: inverse, to: [bolt] }] }));
    expect(
      await one(
        `select string_agg(from_entry::text, ',') from public.record_links where to_entry = ${sqlLit(bolt)} or from_entry = ${sqlLit(bolt)}`,
      ),
    ).toBe(bolt);
    expect(
      await one(
        `select to_entry::text from public.record_links where from_entry = ${sqlLit(bolt)}`,
      ),
    ).toBe(ford);
  });

  test("link_candidates searches the primary field; link_match_labels matches exactly", async () => {
    const { maker, makers } = await seed();
    const gm = await row(makers, "GM");
    const cad = await row(makers, "Cadillac");
    await row(makers, "Chevrolet");
    await s().asUser(BOB);
    const found = await json<Array<{ id: string; label: string }>>(
      `select public.link_candidates(${sqlLit(maker)}, 'c')::text`,
    );
    expect(found.map((c) => c.label)).toEqual(["Cadillac", "Chevrolet"]);
    const all = await json<Array<{ id: string }>>(
      `select public.link_candidates(${sqlLit(maker)}, '', 20, array[${sqlLit(gm)}]::uuid[])::text`,
    );
    expect(all.map((c) => c.id)).not.toContain(gm);
    const matched = await json<Array<{ label: string; id: string | null }>>(
      `select public.link_match_labels(${sqlLit(maker)}, array[' cadillac', 'Buick'])::text`,
    );
    expect(matched).toEqual([
      { id: cad, label: " cadillac", matched: "Cadillac" },
      { id: null, label: "Buick", matched: null },
    ]);
  });

  test("table_rows computes lookup, rollup and count, and filters/sorts through links", async () => {
    const { inverse, maker, makers, models } = await seed();
    await s().expectOk(`select public.add_field(${sqlLit(makers)}, 'Country', 'text')`);
    const country = String(
      await one(
        `select id::text from public.fields where dataset_id = ${sqlLit(makers)} and key = 'country'`,
      ),
    );
    const range = String(
      await one(
        `select id::text from public.fields where dataset_id = ${sqlLit(models)} and key = 'range'`,
      ),
    );
    const lookup = String(
      await one(
        `select public.add_field(${sqlLit(models)}, 'Maker country', 'lookup', ${sqlLit({ link_field_id: maker, target_field_id: country })}::jsonb)::text`,
      ),
    );
    const total = String(
      await one(
        `select public.add_field(${sqlLit(makers)}, 'Total range', 'rollup', ${sqlLit({ fn: "sum", link_field_id: inverse, target_field_id: range })}::jsonb)::text`,
      ),
    );
    const count = String(
      await one(
        `select public.add_field(${sqlLit(makers)}, 'Model count', 'count', ${sqlLit({ link_field_id: inverse })}::jsonb)::text`,
      ),
    );
    const gm = await row(makers, "GM", { country: "US" });
    const vw = await row(makers, "VW", { country: "DE" });
    const bolt = await row(models, "Bolt", { range: 400 });
    const blazer = await row(models, "Blazer", { range: 450 });
    const id4 = await row(models, "ID.4", { range: 500 });
    await s().asUser(BOB);
    await s().expectOk(
      apply(models, {
        links: [
          { entry: bolt, field: maker, to: [gm] },
          { entry: blazer, field: maker, to: [gm] },
          { entry: id4, field: maker, to: [vw] },
        ],
      }),
    );
    const makersPage = await json<{
      rows: Array<{ id: string; computed: Record<string, unknown> }>;
    }>(`select public.table_rows(${sqlLit(makers)})::text`);
    const gmRow = present(makersPage.rows.find((r) => r.id === gm));
    expect(gmRow.computed[total]).toBe(850);
    expect(gmRow.computed[count]).toBe(2);

    const filtered = await json<{ rows: Array<{ id: string; computed: Record<string, unknown> }> }>(
      `select public.table_rows(${sqlLit(models)}, '[{"path":"manufacturer","op":"contains","value":"gm"}]'::jsonb, '[{"path":"range","dir":"desc"}]'::jsonb)::text`,
    );
    expect(filtered.rows.map((r) => r.id)).toEqual([blazer, bolt]);
    expect(present(filtered.rows[0]).computed[lookup]).toEqual(["US"]);

    const byLookup = await json<{ rows: Array<{ id: string }> }>(
      `select public.table_rows(${sqlLit(models)}, '[{"path":"maker_country","op":"eq","value":"DE"}]'::jsonb)::text`,
    );
    expect(byLookup.rows.map((r) => r.id)).toEqual([id4]);
    const linkedTo = await json<{ rows: Array<{ id: string }> }>(
      `select public.table_rows(${sqlLit(models)}, ${sqlLit([{ op: "linked_to", path: "manufacturer", value: [vw] }])}::jsonb)::text`,
    );
    expect(linkedTo.rows.map((r) => r.id)).toEqual([id4]);
    const sorted = await json<{ rows: Array<{ id: string }> }>(
      `select public.table_rows(${sqlLit(models)}, null, '[{"path":"maker_country","dir":"asc"},{"path":"name","dir":"asc"}]'::jsonb)::text`,
    );
    expect(sorted.rows.map((r) => r.id)).toEqual([id4, blazer, bolt]);
  });
});
