---
name: bases-phase7-lessons
description: "#378 Bases phase 7 (0048, import/export + normalizer) — PostgREST's pg_safeupdate refuses a bare DELETE inside RPCs, same-transaction rows/tables need stepped created_at, one payload format serves export, re-import and the normalizer, CSV parsing in vitest needs jsdom (FileReader), the app reaches @caden/importers via json-cms/react"
metadata:
  type: project
---

2026-12-05, #378 (Bases phase 7, migration 0048, branch `claude/bases-07-import`).

- **A bare `DELETE FROM t;` fails through PostgREST** ("DELETE requires a
  WHERE clause", pg_safeupdate) even inside a SECURITY DEFINER function —
  the scratch postgres int test passes, the real stack fails. Write
  `where true`.
- **Same-transaction inserts share `now()`**: imported tables (tab order =
  created_at, id) and rows (default sort) come out id-random unless
  created_at is stepped by ordinal (`now() + make_interval(secs => n/1000)`).
- **One payload format** (`{tables:[{ref,title,primary,fields:[FieldSpec],rows}],
links}`) is the whole-base JSON export, what `import_base_tables` takes,
  and what the normalizer and JSON/JSON Schema import build. Inverse link
  fields are never listed — `add_field` makes them; computed fields name
  link/target fields by key.
- The CAV acceptance case is a unit test over `seed-data/cav-features-sample.csv`
  (`lib/normalizer.test.ts`). CSV parsing there needs `// @vitest-environment
jsdom` (the importers use FileReader); the app imports the parsers from
  `@caden/json-cms/react`, not `@caden/importers` (not an app dependency).
- Normalizer plan objects can arrive key-sorted (formatters sort literal
  keys): build fields/tables in the sheet's column order, not
  `Object.keys(plan.columns)`.

Related: [[bases-phase6-lessons]], [[import-flow-pr-stack-2026-11-12]].
