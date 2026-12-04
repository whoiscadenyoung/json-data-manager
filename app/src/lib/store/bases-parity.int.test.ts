// Parity — the field model exists twice: the pure TypeScript registry
// (`@caden/data-core/fields`) and its SQL mirror (migrations 0039/0043:
// field_compile / dataset_compile_schema, field_coerce_for,
// field_value_error). This file runs data-core's conformance corpus through
// the database and asserts both implementations agree case by case:
//   * schema — JSON Schema → fields (TS import) → stored rows → the trigger-
//     compiled `datasets.json_schema` equals the original schema (and TS's
//     own compile of the same fields);
//   * coercion — field_coerce_for ≡ coerceForField ≡ the expected value;
//   * validation — field_value_error accepts/rejects exactly what
//     validateValue does.
// Everything runs as the admin session inside one rolled-back transaction.

import crypto from "node:crypto";

import {
  COERCE_CORPUS,
  coerceForField,
  fieldsToJsonSchema,
  jsonSchemaToFields,
  makeField,
  SCHEMA_CORPUS,
  validateValue,
  VALIDATE_CORPUS,
} from "@caden/data-core/fields";
import type { FieldDef } from "@caden/data-core/fields";
import { afterAll, afterEach, beforeEach, describe, expect, test } from "vitest";

import { ALICE, DB_URL, dbUp, ensureUsers, WireSession, sqlLit } from "./int-helpers.int.test";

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

/** An empty base table (no fields) owned by ALICE; leaves the session admin. */
async function emptyBaseTable(): Promise<string> {
  // The 0009 stamp trigger writes created_by from auth.uid(): create as ALICE.
  await s().asUser(ALICE);
  const project = crypto.randomUUID();
  await s().expectOk(
    `insert into public.projects (id, title, created_by) values (${sqlLit(project)}, 'parity', ${sqlLit(ALICE)})`,
  );
  const base = await one(
    `insert into public.bases (project_id, name, created_by) values (${sqlLit(project)}, 'parity', ${sqlLit(ALICE)}) returning id::text`,
  );
  const dataset = await one(
    `insert into public.datasets (title, base_id, created_by) values ('parity', ${sqlLit(String(base))}, ${sqlLit(ALICE)}) returning id::text`,
  );
  if (dataset === null) throw new Error("no dataset");
  await s().asAdmin();
  return dataset;
}

async function insertTree(
  dataset: string,
  fields: FieldDef[],
  parent: string | null,
): Promise<void> {
  for (const field of fields) {
    const id = crypto.randomUUID();
    // oxlint-disable-next-line no-await-in-loop -- parents must exist before children
    await s().expectOk(
      `insert into public.fields (id, dataset_id, parent_field_id, key, name, type, config, position, required, description, schema_extras)
       values (${sqlLit(id)}, ${sqlLit(dataset)}, ${parent === null ? "null" : sqlLit(parent)}, ${sqlLit(field.key)},
               ${sqlLit(field.name)}, ${sqlLit(field.type)}, ${sqlLit(field.config)}::jsonb, ${field.position},
               ${field.required}, ${sqlLit(field.description)}, ${sqlLit(field.schemaExtras)}::jsonb)`,
    );
    // oxlint-disable-next-line no-await-in-loop -- same
    await insertTree(dataset, field.children, id);
  }
}

describe.skipIf(!dbUp())("field model parity: data-core ≡ SQL (0039/0043)", () => {
  for (const testCase of SCHEMA_CORPUS) {
    test(`compiled schema: ${testCase.name}`, async () => {
      await s().begin();
      const dataset = await emptyBaseTable();
      const { fields, extras } = jsonSchemaToFields(testCase.schema);
      await insertTree(dataset, fields, null);
      await s().expectOk(
        `update public.datasets set schema_extras = ${sqlLit(extras)}::jsonb where id = ${sqlLit(dataset)}`,
      );
      const compiled: unknown = JSON.parse(
        String(await one(`select json_schema from public.datasets where id = ${sqlLit(dataset)}`)),
      );
      expect(compiled).toStrictEqual(testCase.schema);
      expect(compiled).toStrictEqual(fieldsToJsonSchema(fields, extras));
      await s().rollback();
    });
  }

  test("coercion corpus", async () => {
    const sqlResults: unknown = JSON.parse(
      String(
        await one(
          `select jsonb_agg(public.field_coerce_for(c -> 'value', c ->> 'type', coalesce(c -> 'config', '{}'::jsonb)) order by ord)
             from jsonb_array_elements(${sqlLit(COERCE_CORPUS)}::jsonb) with ordinality x (c, ord)`,
        ),
      ),
    );
    const expected = COERCE_CORPUS.map((c) => c.expected);
    expect(sqlResults).toStrictEqual(expected);
    expect(COERCE_CORPUS.map((c) => coerceForField(c.value, c.type, c.config))).toStrictEqual(
      expected,
    );
  });

  test("validation corpus", async () => {
    const sqlValid: unknown = JSON.parse(
      String(
        await one(
          `select jsonb_agg(public.field_value_error(
                    jsonb_populate_record(null::public.fields, jsonb_build_object(
                      'id', gen_random_uuid(), 'key', 'f', 'name', 'f', 'type', c ->> 'type',
                      'config', coalesce(c -> 'config', '{}'::jsonb))),
                    c -> 'value') is null order by ord)
             from jsonb_array_elements(${sqlLit(VALIDATE_CORPUS)}::jsonb) with ordinality x (c, ord)`,
        ),
      ),
    );
    const expected = VALIDATE_CORPUS.map((c) => c.valid);
    expect(sqlValid).toStrictEqual(expected);
    expect(
      VALIDATE_CORPUS.map(
        (c) =>
          validateValue(makeField({ config: c.config, key: "f", type: c.type }), c.value) === null,
      ),
    ).toStrictEqual(expected);
  });
});
