// Integration tests — Bases phase 1 (#372, migrations 0037–0043) against the
// local Supabase Postgres. Same wire-client pattern as the other
// *.int.test.ts files: SQL spoken directly, roles switched inside a
// test-scoped transaction, everything rolled back. Skips when the stack is
// unreachable.
//
// The matrix (docs/bases-design.md §9/§14):
//   * role ladder — 'editor' is gone; a project contributor reads like a
//     viewer and writes no project content;
//   * contributor — writes rows, cells and links; never fields, tables,
//     types or shared layouts (personal layouts yes);
//   * viewer — reads the whole base, change_log included; writes nothing;
//   * base_members — effective role = max(project role, base role);
//   * json_schema — a trigger-maintained projection of `fields`;
//   * change_log — per-path diffs, batches, link pairs, schema diffs;
//   * table_rows — link labels, lookups/rollups/counts, dot-path filters,
//     sorts, keyset paging;
//   * schema RPCs — type change coercion, delete stripping data, link pairs.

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

/** First column of the first row. */
async function one(sql: string): Promise<string | null> {
  const rows = await s().expectOk(sql);
  const first = rows[0];
  if (first === undefined) throw new Error(`no rows: ${sql}`);
  return Object.values(first)[0] ?? null;
}

async function json<T>(sql: string): Promise<T> {
  const text = await one(sql);
  if (text === null) throw new Error(`null result: ${sql}`);
  return JSON.parse(text) as T;
}

function uuids(ids: readonly string[]): string {
  return `array[${ids.map((id) => sqlLit(id)).join(", ")}]::uuid[]`;
}

async function addField(
  dataset: string,
  name: string,
  type: string,
  config: Record<string, unknown> = {},
  parent: string | null = null,
): Promise<string> {
  const id = await one(
    `select public.add_field(${sqlLit(dataset)}, ${sqlLit(name)}, ${sqlLit(type)}, ${sqlLit(config)}::jsonb, ${parent === null ? "null" : sqlLit(parent)}) as id`,
  );
  if (id === null) throw new Error("add_field returned null");
  return id;
}

async function addRow(dataset: string, data: Record<string, unknown>): Promise<string> {
  const id = await one(
    `insert into public.entries (dataset_id, data) values (${sqlLit(dataset)}, ${sqlLit(data)}::jsonb) returning id::text`,
  );
  if (id === null) throw new Error("insert returned null");
  return id;
}

interface Seed {
  project: string;
  base: string;
  makers: string;
  models: string;
  fields: Record<string, string>;
}

/**
 * ALICE's project (BOB contributor) with one base: Manufacturers and Models,
 * Models carrying year / specs.range_km / links[] / tags / a single
 * Manufacturer link (inverse "Models") and a lookup + rollup + count.
 */
async function seed(): Promise<Seed> {
  await s().begin();
  await s().asUser(ALICE);
  const project = crypto.randomUUID();
  await s().expectOk(
    `insert into public.projects (id, title, created_by) values (${sqlLit(project)}, 'bases int', ${sqlLit(ALICE)})`,
  );
  await s().expectOk(
    `insert into public.project_members (project_id, user_id, role) values (${sqlLit(project)}, ${sqlLit(BOB)}, 'contributor')`,
  );
  const base = await one(
    `insert into public.bases (project_id, name) values (${sqlLit(project)}, 'CAV') returning id::text`,
  );
  if (base === null) throw new Error("no base");
  const makers = await one(`select public.create_base_table(${sqlLit(base)}, 'Manufacturers')`);
  const models = await one(`select public.create_base_table(${sqlLit(base)}, 'Models')`);
  if (makers === null || models === null) throw new Error("no tables");
  const fields: Record<string, string> = {};
  fields.kind = await addField(makers, "Kind", "single_select", {
    options: [{ value: "Group" }, { value: "Brand" }],
  });
  fields.founded = await addField(makers, "Founded", "year");
  fields.year = await addField(models, "Year", "year");
  fields.specs = await addField(models, "Specs", "object");
  fields.range = await addField(models, "Range km", "number", {}, fields.specs);
  fields.links = await addField(models, "Links", "list", { item_type: "object" });
  fields.item = String(
    await one(`select id::text from public.fields where parent_field_id = ${sqlLit(fields.links)}`),
  );
  fields.url = await addField(models, "URL", "url", {}, fields.item);
  fields.tags = await addField(models, "Tags", "multi_select", { options: [{ value: "ev" }] });
  fields.maker = await addField(models, "Manufacturer", "link", {
    allow_multiple: false,
    inverse_name: "Models",
    target_dataset_id: makers,
  });
  fields.inverse = String(
    await one(
      `select config ->> 'inverse_field_id' from public.fields where id = ${sqlLit(fields.maker)}`,
    ),
  );
  fields.makerKind = await addField(models, "Maker kind", "lookup", {
    link_field_id: fields.maker,
    target_field_id: fields.kind,
  });
  fields.modelCount = await addField(makers, "Model count", "count", {
    link_field_id: fields.inverse,
  });
  fields.yearSum = await addField(makers, "Year sum", "rollup", {
    fn: "max",
    link_field_id: fields.inverse,
    target_field_id: fields.year,
  });
  return { base, fields, makers, models, project };
}

describe.skipIf(!dbUp())("role ladder (0037)", () => {
  test("'editor' is gone; a project contributor reads like a viewer and writes no project content", async () => {
    const { project } = await seed();
    await s().asAdmin();
    expect(
      await s().denied(
        `insert into public.project_members (project_id, user_id, role, added_by) values (${sqlLit(project)}, ${sqlLit(CAROL)}, 'editor', ${sqlLit(ALICE)})`,
      ),
    ).toMatch(/project_members_role_check/);

    await s().asUser(BOB);
    expect(await one(`select public.can_view_project(${sqlLit(project)})::text`)).toBe("true");
    expect(await one(`select public.can_edit_project(${sqlLit(project)})::text`)).toBe("false");
    expect(
      await s().denied(
        `insert into public.bases (project_id, name) values (${sqlLit(project)}, 'nope')`,
      ),
    ).toMatch(/row-level security/i);
    expect(
      await s().denied(
        `insert into public.project_folders (project_id, name) values (${sqlLit(project)}, 'nope')`,
      ),
    ).toMatch(/row-level security/i);
  });
});

describe.skipIf(!dbUp())("base permissions (0038–0043)", () => {
  test("a contributor writes rows, cells and links but never fields, tables or shared layouts", async () => {
    const { base, fields, makers, models } = await seed();
    const gm = await addRow(makers, { name: "GM", kind: "Group" });

    await s().asUser(BOB);
    // Data: rows, cells, links.
    const escalade = await addRow(models, { name: "Escalade", year: 2024 });
    await s().expectOk(
      `select public.set_cell(${sqlLit(escalade)}, '{specs,range_km}', '460'::jsonb)`,
    );
    await s().expectOk(
      `select public.set_links(${sqlLit(escalade)}, ${sqlLit(fields.maker)}, ${uuids([gm])})`,
    );
    expect(
      await s().count(
        `select count(*) from public.record_links where field_id = ${sqlLit(fields.maker)}`,
      ),
    ).toBe(1);
    // Picking an existing option is data; adding one is schema.
    await s().expectOk(`select public.set_cell(${sqlLit(escalade)}, '{tags}', '["ev"]'::jsonb)`);
    expect(
      await s().denied(
        `select public.set_cell(${sqlLit(escalade)}, '{tags}', '["luxury"]'::jsonb)`,
      ),
    ).toMatch(/only managers can add options/);

    // Schema: fields, tables, types.
    expect(await s().denied(`select public.add_field(${sqlLit(models)}, 'X', 'text')`)).toMatch(
      /Only base managers/,
    );
    expect(await s().denied(`select public.rename_field(${sqlLit(fields.year)}, 'MY')`)).toMatch(
      /Only base managers/,
    );
    expect(
      await s().denied(`select public.change_field_type(${sqlLit(fields.year)}, 'text')`),
    ).toMatch(/Only base managers/);
    expect(await s().denied(`select public.delete_field(${sqlLit(fields.year)})`)).toMatch(
      /Only base managers/,
    );
    expect(
      await s().denied(`select public.create_base_table(${sqlLit(base)}, 'Variants')`),
    ).toMatch(/Only base managers/);
    expect(
      await s().denied(
        `insert into public.fields (dataset_id, key, name, type) values (${sqlLit(models)}, 'x', 'x', 'text')`,
      ),
    ).toMatch(/permission denied/);
    expect(
      await s().denied(`update public.datasets set title = 'Renamed' where id = ${sqlLit(models)}`),
    ).toMatch(/0 rows/);
    expect(await s().denied(`delete from public.datasets where id = ${sqlLit(models)}`)).toMatch(
      /0 rows/,
    );
    expect(
      await s().denied(
        `insert into public.datasets (title, base_id) values ('Sneaky', ${sqlLit(base)})`,
      ),
    ).toMatch(/row-level security/i);
    expect(
      await s().denied(`update public.bases set name = 'Mine' where id = ${sqlLit(base)}`),
    ).toMatch(/0 rows/);
    // A row can't smuggle a new field in through data.
    expect(
      await s().denied(
        `update public.entries set data = data || '{"secret": 1}'::jsonb where id = ${sqlLit(escalade)}`,
      ),
    ).toMatch(/Unknown field "secret"/);

    // Layouts: personal yes, shared no.
    await s().expectOk(
      `insert into public.table_layouts (dataset_id, name, owner_id) values (${sqlLit(models)}, 'Mine', ${sqlLit(BOB)})`,
    );
    expect(
      await s().denied(
        `insert into public.table_layouts (dataset_id, name) values (${sqlLit(models)}, 'Shared')`,
      ),
    ).toMatch(/row-level security/i);

    // The manager (ALICE) can do all of it.
    await s().asUser(ALICE);
    await s().expectOk(
      `select public.set_cell(${sqlLit(escalade)}, '{tags}', '["luxury"]'::jsonb)`,
    );
    await s().expectOk(
      `insert into public.table_layouts (dataset_id, name) values (${sqlLit(models)}, 'Shared')`,
    );
    // BOB's personal layout is invisible to ALICE.
    expect(
      await s().count(
        `select count(*) from public.table_layouts where dataset_id = ${sqlLit(models)}`,
      ),
    ).toBe(1);
  });

  test("contributors may add options only where the field allows it", async () => {
    const { fields, models } = await seed();
    await s().expectOk(
      `select public.update_field(${sqlLit(fields.tags)}, p_config => '{"options":[{"value":"ev"}],"contributors_can_add_options":true}'::jsonb)`,
    );
    const row = await addRow(models, { name: "Lyriq" });
    await s().asUser(BOB);
    await s().expectOk(`select public.set_cell(${sqlLit(row)}, '{tags}', '["ev","awd"]'::jsonb)`);
    const options = await json<{ value: string }[]>(
      `select config -> 'options' from public.fields where id = ${sqlLit(fields.tags)}`,
    );
    expect(options.map((o) => o.value)).toStrictEqual(["ev", "awd"]);
  });

  test("a viewer reads the whole base incl. change_log; base_members raises the role (max) and removal hides it", async () => {
    const { base, fields, makers, models } = await seed();
    const gm = await addRow(makers, { name: "GM" });
    const row = await addRow(models, { name: "Escalade" });
    await s().expectOk(
      `insert into public.base_members (base_id, user_id, role) values (${sqlLit(base)}, ${sqlLit(CAROL)}, 'viewer')`,
    );

    await s().asUser(CAROL); // no project seat: the base grant alone
    expect(await s().count(`select count(*) from public.bases where id = ${sqlLit(base)}`)).toBe(1);
    expect(
      await s().count(`select count(*) from public.datasets where base_id = ${sqlLit(base)}`),
    ).toBe(2);
    expect(
      await s().count(`select count(*) from public.fields where dataset_id = ${sqlLit(models)}`),
    ).toBeGreaterThan(5);
    expect(
      await s().count(`select count(*) from public.entries where dataset_id = ${sqlLit(models)}`),
    ).toBe(1);
    expect(
      await s().count(`select count(*) from public.change_log where base_id = ${sqlLit(base)}`),
    ).toBeGreaterThan(10);
    const page = await json<{ rows: unknown[] }>(`select public.table_rows(${sqlLit(models)})`);
    expect(page.rows).toHaveLength(1);
    expect(
      await s().denied(`select public.set_cell(${sqlLit(row)}, '{name}', '"X"'::jsonb)`),
    ).toMatch(/not edit its data/);
    expect(
      await s().denied(
        `insert into public.entries (dataset_id, data) values (${sqlLit(models)}, '{}'::jsonb)`,
      ),
    ).toMatch(/row-level security/i);
    expect(
      await s().denied(
        `insert into public.record_links (field_id, from_entry, to_entry, base_id) values (${sqlLit(fields.maker)}, ${sqlLit(row)}, ${sqlLit(gm)}, ${sqlLit(base)})`,
      ),
    ).toMatch(/row-level security/i);
    expect(
      await s().denied(
        `insert into public.table_layouts (dataset_id, name, owner_id) values (${sqlLit(models)}, 'Mine', ${sqlLit(CAROL)})`,
      ),
    ).toMatch(/row-level security/i);
    expect(
      await s().denied(
        `insert into public.change_log (base_id, op, batch_id) values (${sqlLit(base)}, 'schema', gen_random_uuid())`,
      ),
    ).toMatch(/permission denied/);

    // Base grant raised to contributor → data writes open (max of grants).
    await s().asUser(ALICE);
    await s().expectOk(
      `update public.base_members set role = 'contributor' where base_id = ${sqlLit(base)} and user_id = ${sqlLit(CAROL)}`,
    );
    await s().asUser(CAROL);
    await s().expectOk(`select public.set_cell(${sqlLit(row)}, '{name}', '"Escalade IQ"'::jsonb)`);
    // A project viewer seat does not LOWER the base grant.
    await s().asUser(ALICE);
    const project = await one(
      `select project_id::text from public.bases where id = ${sqlLit(base)}`,
    );
    await s().expectOk(
      `insert into public.project_members (project_id, user_id, role) values (${sqlLit(String(project))}, ${sqlLit(CAROL)}, 'viewer')`,
    );
    await s().asUser(CAROL);
    expect(await one(`select public.can_edit_base_data(${sqlLit(base)})::text`)).toBe("true");
    expect(await one(`select public.can_edit_base_schema(${sqlLit(base)})::text`)).toBe("false");

    // Removing every grant hides the base entirely.
    await s().asUser(ALICE);
    await s().expectOk(
      `delete from public.base_members where base_id = ${sqlLit(base)} and user_id = ${sqlLit(CAROL)}`,
    );
    await s().expectOk(
      `delete from public.project_members where project_id = ${sqlLit(String(project))} and user_id = ${sqlLit(CAROL)}`,
    );
    await s().asUser(CAROL);
    expect(await s().count(`select count(*) from public.bases where id = ${sqlLit(base)}`)).toBe(0);
    expect(
      await s().count(`select count(*) from public.change_log where base_id = ${sqlLit(base)}`),
    ).toBe(0);
    expect(
      await s().count(`select count(*) from public.entries where dataset_id = ${sqlLit(models)}`),
    ).toBe(0);
  });
});

describe.skipIf(!dbUp())("fields and the compiled schema (0039)", () => {
  test("json_schema follows every field change and refuses direct writes", async () => {
    const { fields, models } = await seed();
    const schema = await json<{ properties: Record<string, Record<string, unknown>> }>(
      `select json_schema from public.datasets where id = ${sqlLit(models)}`,
    );
    expect(schema.properties.specs).toStrictEqual({
      properties: { range_km: { title: "Range km", type: "number" } },
      title: "Specs",
      type: "object",
    });
    expect(schema.properties.links).toMatchObject({
      items: { properties: { url: { format: "uri", type: "string" } }, type: "object" },
      type: "array",
    });
    expect(schema.properties.manufacturer).toMatchObject({ maxItems: 1, "x-link": {} });

    await s().expectOk(`select public.rename_field(${sqlLit(fields.year)}, 'Model year')`);
    expect(
      await one(
        `select json_schema #>> '{properties,year,title}' from public.datasets where id = ${sqlLit(models)}`,
      ),
    ).toBe("Model year");
    // Clients never write fields directly; even the owner role can't change a key.
    expect(
      await s().denied(`update public.fields set name = 'x' where id = ${sqlLit(fields.year)}`),
    ).toMatch(/permission denied/);
    await s().asAdmin();
    expect(
      await s().denied(`update public.fields set key = 'my' where id = ${sqlLit(fields.year)}`),
    ).toMatch(/immutable/);
    await s().asUser(ALICE);
    expect(
      await s().denied(
        `update public.datasets set json_schema = '{}'::jsonb where id = ${sqlLit(models)}`,
      ),
    ).toMatch(/compiled from its fields/);
    // Root extras recompile.
    await s().asAdmin();
    await s().expectOk(
      `update public.datasets set schema_extras = '{"$comment":"hi"}'::jsonb where id = ${sqlLit(models)}`,
    );
    expect(
      await one(
        `select json_schema ->> '$comment' from public.datasets where id = ${sqlLit(models)}`,
      ),
    ).toBe("hi");
  });

  test("structure guards: list items are '[]', links are top-level, fields live on base tables", async () => {
    const { fields, models } = await seed();
    await s().asAdmin();
    expect(
      await s().denied(
        `insert into public.fields (dataset_id, parent_field_id, key, name, type) values (${sqlLit(models)}, ${sqlLit(fields.links)}, 'second', 'x', 'text')`,
      ),
    ).toMatch(/item definition has the key/);
    expect(
      await s().denied(
        `insert into public.fields (dataset_id, parent_field_id, key, name, type, config) values (${sqlLit(models)}, ${sqlLit(fields.specs)}, 'lnk', 'x', 'link', '{}')`,
      ),
    ).toMatch(/top-level only/);
    expect(
      await s().denied(
        `insert into public.fields (dataset_id, key, name, type) values (${sqlLit(models)}, 'a.b', 'x', 'text')`,
      ),
    ).toMatch(/fields_key_check/);
    const legacy = await one(
      `insert into public.datasets (title, created_by) values ('legacy', ${sqlLit(ALICE)}) returning id::text`,
    );
    expect(
      await s().denied(
        `insert into public.fields (dataset_id, key, name, type) values (${sqlLit(String(legacy))}, 'a', 'a', 'text')`,
      ),
    ).toMatch(/only on base tables/);
  });
});

describe.skipIf(!dbUp())("change_log (0041)", () => {
  test("per-path diffs, explicit batches, link pairs and schema diffs; append-only", async () => {
    const { base, fields, makers, models } = await seed();
    const gm = await addRow(makers, { name: "GM" });
    const row = await addRow(models, { name: "Escalade", specs: { range_km: 400 } });
    const batch = crypto.randomUUID();
    await s().asUser(BOB);
    await s().expectOk(
      `select public.set_cells('[{"entry":${JSON.stringify(row)},"path":["specs","range_km"],"value":460},{"entry":${JSON.stringify(row)},"path":["year"],"value":2025}]'::jsonb, ${sqlLit(batch)})`,
    );
    await s().expectOk(
      `select public.set_links(${sqlLit(row)}, ${sqlLit(fields.maker)}, ${uuids([gm])}, ${sqlLit(batch)})`,
    );
    const rows = await s().expectOk(
      `select op, field_path::text as path, field_id::text as field, before::text as before, after::text as after, actor::text as actor
         from public.change_log where batch_id = ${sqlLit(batch)} order by id`,
    );
    expect(rows.map((r) => [r.op, r.path, r.field])).toStrictEqual([
      ["update", "{specs,range_km}", fields.range],
      ["update", "{year}", fields.year],
      ["link", null, fields.maker],
    ]);
    expect(rows[0]).toMatchObject({ actor: BOB, after: "460", before: "400" });
    expect(JSON.parse(String(rows[2].after))).toMatchObject({ to: gm });

    // Unlink logs the pair it removed.
    await s().expectOk(
      `select public.set_links(${sqlLit(row)}, ${sqlLit(fields.maker)}, '{}'::uuid[], ${sqlLit(batch)})`,
    );
    expect(
      await s().count(
        `select count(*) from public.change_log where batch_id = ${sqlLit(batch)} and op = 'unlink'`,
      ),
    ).toBe(1);

    // Schema RPCs log the definition diff.
    await s().asUser(ALICE);
    const schemaBatch = crypto.randomUUID();
    await s().expectOk(
      `select public.rename_field(${sqlLit(fields.year)}, 'Model year', ${sqlLit(schemaBatch)})`,
    );
    const schemaRow = await s().expectOk(
      `select before ->> 'name' as before, after ->> 'name' as after from public.change_log where batch_id = ${sqlLit(schemaBatch)} and op = 'schema'`,
    );
    expect(schemaRow).toStrictEqual([{ after: "Model year", before: "Year" }]);

    // Append-only: no client writes, and even the owner role cannot update.
    expect(
      await s().denied(
        `update public.change_log set op = 'insert' where base_id = ${sqlLit(base)}`,
      ),
    ).toMatch(/permission denied/);
    await s().asAdmin();
    expect(
      await s().denied(
        `update public.change_log set op = 'insert' where base_id = ${sqlLit(base)}`,
      ),
    ).toMatch(/append-only/);
  });
});

describe.skipIf(!dbUp())("table_rows (0043)", () => {
  test("link labels, lookups, rollups, counts; dot-path, list and link filters; keyset paging", async () => {
    const { fields, makers, models } = await seed();
    const gm = await addRow(makers, { kind: "Group", name: "GM" });
    const ford = await addRow(makers, { kind: "Brand", name: "Ford" });
    const ids: string[] = [];
    for (let i = 0; i < 7; i += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one wire session pipelines statements sequentially
      const id = await addRow(models, {
        links: i % 2 === 0 ? [{ url: `https://example.com/${i}` }] : [],
        name: `M${i}`,
        specs: { range_km: 100 * (i % 4) },
        year: 2020 + i,
      });
      // oxlint-disable-next-line no-await-in-loop -- same
      await s().expectOk(
        `select public.set_links(${sqlLit(id)}, ${sqlLit(fields.maker)}, ${uuids([i < 4 ? gm : ford])})`,
      );
      ids.push(id);
    }

    interface Page {
      rows: {
        id: string;
        data: { name: string };
        links: Record<string, { id: string; label: string }[]>;
        computed: Record<string, unknown>;
      }[];
      has_more: boolean;
      next_cursor: unknown;
      total: number | null;
    }
    const page = await json<Page>(
      `select public.table_rows(${sqlLit(models)}, p_sort => '[{"path":"year"}]', p_limit => 3, p_with_total => true)`,
    );
    expect(page.total).toBe(7);
    expect(page.rows.map((r) => r.data.name)).toStrictEqual(["M0", "M1", "M2"]);
    expect(page.rows[0].links[fields.maker]).toStrictEqual([{ id: gm, label: "GM" }]);
    expect(page.rows[0].computed[fields.makerKind]).toStrictEqual(["Group"]);
    expect(page.has_more).toBe(true);

    // Keyset paging over a non-unique sort (range_km desc): complete, no repeats.
    const sort = `'[{"path":"specs.range_km","dir":"desc"}]'::jsonb`;
    const seen: string[] = [];
    let cursor: unknown = null;
    for (let guard = 0; guard < 5; guard += 1) {
      // oxlint-disable-next-line no-await-in-loop -- pages chain on the previous cursor
      const next: Page = await json<Page>(
        `select public.table_rows(${sqlLit(models)}, p_sort => ${sort}, p_limit => 2, p_cursor => ${cursor === null ? "null" : `${sqlLit(cursor)}::jsonb`})`,
      );
      seen.push(...next.rows.map((r) => r.id));
      if (!next.has_more) break;
      cursor = next.next_cursor;
    }
    expect(seen.toSorted()).toStrictEqual(ids.toSorted());
    expect(new Set(seen).size).toBe(7);

    const names = async (filters: unknown, sortBy = "null"): Promise<string[]> => {
      const p = await json<Page>(
        `select public.table_rows(${sqlLit(models)}, p_filters => ${sqlLit(filters)}::jsonb, p_sort => ${sortBy})`,
      );
      const out = p.rows.map((r) => r.data.name);
      // Rows created in one transaction share created_at: unsorted reads compare as sets.
      return sortBy === "null" ? out.toSorted() : out;
    };
    expect(await names([{ op: "gte", path: "specs.range_km", value: 300 }])).toStrictEqual(["M3"]);
    expect(await names([{ op: "contains", path: "links[].url", value: "/4" }])).toStrictEqual([
      "M4",
    ]);
    expect(await names([{ op: "is_empty", path: "links" }])).toStrictEqual(["M1", "M3", "M5"]);
    expect(await names([{ op: "eq", path: "manufacturer", value: "Ford" }])).toStrictEqual([
      "M4",
      "M5",
      "M6",
    ]);
    expect(await names([{ op: "linked_to", path: "manufacturer", value: [gm] }])).toHaveLength(4);
    expect(await names([{ op: "eq", path: "manufacturer.kind", value: "Group" }])).toHaveLength(4);
    expect(await names([{ op: "eq", path: "maker_kind", value: "Brand" }])).toHaveLength(3);
    expect(
      await names({
        or: [
          { op: "eq", path: "year", value: 2020 },
          { op: "eq", path: "year", value: 2026 },
        ],
      }),
    ).toStrictEqual(["M0", "M6"]);
    expect(
      await names(
        [],
        `'[{"path":"manufacturer","dir":"asc"},{"path":"year","dir":"desc"}]'::jsonb`,
      ),
    ).toStrictEqual(["M6", "M5", "M4", "M3", "M2", "M1", "M0"]);
    expect(
      await s().denied(
        `select public.table_rows(${sqlLit(models)}, '[{"path":"nope","op":"eq","value":1}]')`,
      ),
    ).toMatch(/Unknown field path/);

    // The inverse side, count and rollup on Manufacturers.
    const makersPage = await json<Page>(
      `select public.table_rows(${sqlLit(makers)}, p_sort => '[{"path":"name"}]')`,
    );
    const fordRow = makersPage.rows.find((r) => r.id === ford);
    expect(
      fordRow === undefined ? undefined : fordRow.links[fields.inverse].map((l) => l.label),
    ).toStrictEqual(["M4", "M5", "M6"]);
    expect(fordRow === undefined ? undefined : fordRow.computed[fields.modelCount]).toBe(3);
    expect(fordRow === undefined ? undefined : fordRow.computed[fields.yearSum]).toBe(2026);
  });
});

describe.skipIf(!dbUp())("schema RPCs and links (0043)", () => {
  test("change type coerces rows and derives options; delete strips nested and list data", async () => {
    const { fields, models } = await seed();
    const a = await addRow(models, {
      links: [{ url: "https://a.example" }],
      name: "A",
      specs: { range_km: 300 },
      year: 2024,
    });
    const b = await addRow(models, { name: "B", year: 2023 });

    await s().expectOk(`select public.change_field_type(${sqlLit(fields.year)}, 'single_select')`);
    expect(
      await json<{ value: string }[]>(
        `select config -> 'options' from public.fields where id = ${sqlLit(fields.year)}`,
      ),
    ).toStrictEqual([{ value: "2023" }, { value: "2024" }]);
    expect(await one(`select data ->> 'year' from public.entries where id = ${sqlLit(b)}`)).toBe(
      "2023",
    );

    await s().expectOk(`select public.delete_field(${sqlLit(fields.range)})`);
    await s().expectOk(`select public.delete_field(${sqlLit(fields.url)})`);
    expect(await json(`select data from public.entries where id = ${sqlLit(a)}`)).toStrictEqual({
      links: [{}],
      name: "A",
      specs: {},
      year: "2024",
    });
    expect(
      await s().denied(
        `select public.delete_field((select primary_field_id from public.datasets where id = ${sqlLit(models)}))`,
      ),
    ).toMatch(/primary field cannot be deleted/);
    expect(
      await s().denied(`select public.change_field_type(${sqlLit(fields.maker)}, 'text')`),
    ).toMatch(/cannot change type/);
  });

  test("links: inverse writes, single-link enforcement, same-base targets, pair deletion", async () => {
    const { base, fields, makers, models } = await seed();
    const gm = await addRow(makers, { name: "GM" });
    const ford = await addRow(makers, { name: "Ford" });
    const m1 = await addRow(models, { name: "M1" });
    const m2 = await addRow(models, { name: "M2" });

    // Writing the inverse side writes canonical rows.
    await s().expectOk(
      `select public.set_links(${sqlLit(gm)}, ${sqlLit(fields.inverse)}, ${uuids([m2, m1])})`,
    );
    expect(
      await s().count(
        `select count(*) from public.record_links where field_id = ${sqlLit(fields.maker)} and to_entry = ${sqlLit(gm)}`,
      ),
    ).toBe(2);
    // Single link: moving M1 to Ford through the inverse side moves it.
    await s().expectOk(
      `select public.set_links(${sqlLit(ford)}, ${sqlLit(fields.inverse)}, ${uuids([m1])})`,
    );
    expect(
      await one(
        `select to_entry::text from public.record_links where field_id = ${sqlLit(fields.maker)} and from_entry = ${sqlLit(m1)}`,
      ),
    ).toBe(ford);
    expect(
      await s().denied(
        `select public.set_links(${sqlLit(m1)}, ${sqlLit(fields.maker)}, ${uuids([gm, ford])})`,
      ),
    ).toMatch(/at most one record/);
    // Wrong-table targets are refused by the row guard.
    expect(
      await s().denied(
        `select public.set_links(${sqlLit(m1)}, ${sqlLit(fields.maker)}, ${uuids([m2])})`,
      ),
    ).toMatch(/target table/);

    // A link target must be a table in the same base.
    const otherBase = await one(
      `insert into public.bases (project_id, name) select project_id, 'Other' from public.bases where id = ${sqlLit(base)} returning id::text`,
    );
    const foreign = await one(`select public.create_base_table(${sqlLit(String(otherBase))}, 'X')`);
    expect(
      await s().denied(
        `select public.add_field(${sqlLit(models)}, 'Bad', 'link', ${sqlLit({ target_dataset_id: foreign })}::jsonb)`,
      ),
    ).toMatch(/same base/);

    // Self-links pair on one table.
    const parent = await addField(makers, "Parent group", "link", {
      inverse_name: "Brands",
      target_dataset_id: makers,
    });
    await s().expectOk(
      `select public.set_links(${sqlLit(ford)}, ${sqlLit(parent)}, ${uuids([gm])})`,
    );
    expect(
      await s().count(
        `select count(*) from public.fields where dataset_id = ${sqlLit(makers)} and type = 'link'`,
      ),
    ).toBe(3);

    // Deleting a link deletes its pair, its rows and the computed fields over it.
    await s().expectOk(`select public.delete_field(${sqlLit(fields.inverse)})`);
    expect(
      await s().count(
        `select count(*) from public.fields where id in (${sqlLit(fields.maker)}, ${sqlLit(fields.inverse)}, ${sqlLit(fields.makerKind)}, ${sqlLit(fields.modelCount)}, ${sqlLit(fields.yearSum)})`,
      ),
    ).toBe(0);
    expect(
      await s().count(
        `select count(*) from public.record_links where field_id = ${sqlLit(fields.maker)}`,
      ),
    ).toBe(0);
  });
});
