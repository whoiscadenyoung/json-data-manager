# supabase/migrations

Numbered SQL migrations for the Postgres backend, applied in filename order:

- **Local:** `supabase db reset` (CLI; config in `../config.toml`) re-runs
  every migration against a fresh local database.
- **CI:** the workflow applies `supabase/migrations/*.sql` in order with
  `psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 -f "$f"` against the
  `supabase/postgres` service container
  (docs/supabase-migration-design.md §12).

Conventions for every migration (design doc §3): schema `public`; `uuid`
primary keys default `gen_random_uuid()`; `timestamptz not null default
now()`; a shared `set_updated_at()` trigger maintains `updated_at` columns.
Third-party extensions install into the `extensions` schema.

- `0001_extensions.sql` — enables `postgis` + `pg_trgm`. `pgcrypto` is not
  needed: `gen_random_uuid()` is core PostgreSQL since 13 and the stack runs
  PostgreSQL 15.
- `0027_views.sql` — Views: `datasets.kind/definition/refresh_mode/output_settings/data_version`,
  `view_inputs`, `view_runs`, the row-write guard, the runner's database half
  (`view_input_versions`; `view_apply_run` / `view_record_failure` executable only by `view_runner`),
  `create_view` / `save_view`, and the `view_stale` computed column (#300).
- `0028_retire_derived.sql` — drops `derived_datasets` and the `derived` project-artifact kind;
  views replace them (#301).
- `0029_views_refresh.sql` — `auto` and `live` refresh modes: `datasets.auto_refresh_by`, the
  `view_refresh_queue` job table + `data_version` trigger, runner-only `set_view_refresh_mode`,
  the drain helpers (`view_refresh_claim` / `_finish` / `_record_failure`), `view_sync_live_meta`;
  `create_view` / `save_view` refuse auto/live; `view_stale` is false for live (#305).
- `0034_project_folders.sql` — catalog folders: `project_folders` (nested, per project, unique
  sibling names, cycle guard), `project_artifacts.folder_id`, member-read / editor-write RLS, and
  `delete_project_folder` (deletes one folder and moves what it holds up a level).
- `0035_links_not_live_views.sql` — a live view cannot be a dataset link end (insert trigger on
  `dataset_relations`) and a linked view cannot be switched to live (trigger on `datasets`).
- `0036_views_graph_reset.sql` — one-shot wipe of every view (and the layers, links, runs and rows that depended on them) when views became a node graph; no conversion.
- `0037_role_ladder.sql` — project roles become `owner|manager|contributor|viewer` (`editor` rows →
  `manager`), `role_rank()`, helpers restated for `manager` (Bases §9/§14, #372).
- `0038_bases.sql` — `bases`, `base_members`, `base_role()` (max of project and base grant),
  `can_view_base` / `can_edit_base_data` (contributor+) / `can_edit_base_schema` (manager+) /
  `can_manage_base`; `datasets.base_id/primary_field_id/schema_extras/is_junction`,
  `entries.updated_by`; base tables delegate `can_view_dataset` / `can_edit_dataset` (schema) and the
  new `can_edit_dataset_data` (rows, geometries).
- `0039_fields.sql` — the `fields` tree, its guards, the SQL compiler that keeps
  `datasets.json_schema` a projection of `fields`, `field_coerce`, `field_value_error`, and the
  base-table row validation trigger (mirrors `@caden/data-core/fields`).
- `0040_record_links_layouts.sql` — `record_links` (one row per pair, canonical field side) and
  `table_layouts` (shared = manager+, personal = contributor+).
- `0041_change_log.sql` — append-only, trigger-written `change_log` (per-path entry diffs, link
  pairs, schema diffs, `batch_id`).
- `0042_retire_references.sql` — drops `entry_references`, key-kind `dataset_relations` (spatial
  stays), and the json_schema-triggered row reindex.
- `0043_bases_rpcs.sql` — schema RPCs (`create_base_table`, `add_field`, `rename_field`,
  `update_field`, `change_field_type`, `move_field`, `set_primary_field`, `delete_field`), data RPCs
  (`set_cell`, `set_cells`, `set_links`) and the `table_rows` read.
- `0044_base_shell.sql` — base shell (#373): the creator's `base_members` owner row (birth trigger),
  base tables kept in lockstep as owned `project_artifacts` memberships of the base's project (and
  never removable on their own), `create_base` (base + first blank table) and the owner-only
  `base_invite_resolve` email lookup.
- `0045_grid_rows.sql` — editable grid (#374): `apply_row_changes` (invoker) creates, updates and
  deletes rows of one base table in one transaction and one `change_log` batch — the grid's write
  for a paste, fill, bulk delete or undo; every cell goes through `set_cell`.
- `0046_link_writes.sql` — link fields (#375): `apply_row_changes` gains `p_links` (`set_links` per
  row, in the same batch) and cross-table creates (`dataset` + `primary`, a record made inline from
  the picker or a paste); `set_links` enforces the inverse side's `allow_multiple`;
  `link_candidates` (picker search on the target's primary field) and `link_match_labels` (pasted
  text → record ids).
- `0047_change_log_undo.sql` — change log surfaces + undo (#377): `base_activity` (batches newest
  first, filter by actor/table/date; viewers included), `revert_batch` (inverse of a batch's data rows
  as ONE new batch; conflict report unless forced; contributors own batches, managers any) and
  `restore_record` (managers: rewind one record's cells and links to a log point).
- `0048_base_import.sql` — import (#378): `import_base_tables(base, payload)` creates tables, field
  trees (via `add_field`), rows and links (via `set_links`) plus a summary note as ONE batch; the
  payload is the whole-base export format and what the sheet normalizer builds. Manager+.
- `0049_base_versions.sql` — base versions (#380): `base_versions` (one snapshot of the whole base at
  a change_log mark), `base_version_tables` (each table's rows frozen as an ordinary
  `dataset_versions` row via `publish_version`, tagged `base:<n>` so retention keeps it, plus its
  field tree), `base_version_links`; `publish_base` / `unpublish_base` (manager+),
  `base_version_diff` (change_log between marks), `base_version_rows` (frozen rows + link labels).
