---
name: bases-phase1-lessons
description: "#372 Bases phase 1 (0037–0043) gotchas — the field model lives twice (data-core TS + SQL, pinned by a parity int test), invoker RPCs need EXECUTE on the definer helpers they call, plpgsql variable vs alias ambiguity, FK cascades let change_log writers skip deleted tables, the json_schema reindex trigger had to narrow, dynamic link joins carry their own WHERE"
metadata:
  type: project
---

2026-12-04, #372 (Bases phase 1, migrations 0037–0043, PR stack base). Facts
later phases need:

- **The field model exists twice.** `packages/data-core/src/fields` (TS:
  compile, import, coerce, validate, format) and its SQL mirror (0039
  `field_compile`/`dataset_compile_schema`/`field_coerce`/`field_value_error`,
  0043 `field_coerce_for`). `datasets.json_schema` of a base table is the SQL
  compile; `app/src/lib/store/bases-parity.int.test.ts` runs data-core's
  shipped `conformance.ts` corpus through both. Change one → change both and
  extend the corpus.
- **An invoker RPC that calls a definer helper needs EXECUTE on it for the
  caller.** `set_cell` (invoker, so entries RLS gates it) calls
  `field_add_select_options` (definer); revoking that helper from
  `authenticated` breaks every contributor write. Only helpers called
  exclusively from definer code may be revoked.
- **plpgsql names collide with SQL aliases inside the body** — `jsonb_object_keys(o) k
where k <> 'value'` in a function with a `k text` variable fails "column
  reference k is ambiguous" at first CALL, not at CREATE. Pick aliases that
  are never variable names.
- **FK cascades run after the parent row is gone.** Deleting a table or base
  cascades entries/fields/record_links; their change_log triggers find no
  dataset/base row and skip logging (the table deletion logs once itself). A
  log INSERT naming a deleted base would FK-fail — writers check `exists`
  first.
- **The 0006 reindex trigger fired on every `json_schema` write** (for the
  retired entry_references). With json_schema recompiled on every field
  change it would rewrite every row (+ validation + change_log) per schema
  edit; 0042 narrowed it to `properties` only.
- **`table_rows_link_join` returns FROM…WHERE text** — anything that appends
  a LATERAL must wrap it in a derived table first (`(select t.* from …) t,
lateral (…)`), or it is a syntax error only the matching filter shape hits.
- Int fixtures: rows inserted in one test transaction share `created_at`
  (now() is transaction-constant), so `table_rows`' default order (created_at,
  id) is id-random there — sort explicitly. Link inverse order rides
  `inverse_position` (appended on canonical writes).

Related: [[project-relations-0021-lessons]] (innermost page cut, stamp
trigger), [[project-membership-0018-lessons]] (definer helpers vs policy
recursion), [[views-server-runner]] (EXECUTE defaults need explicit revokes).
