---
name: bases-phase9-lessons
description: "#380 Bases phase 9 (0049, base versions) — a base version reuses publish_version per table (so maps/apps/views pin it through dataset versions) and must tag each frozen table version or keep-N retention retires it; marks are change_log ids; publishes serialise on an advisory lock"
metadata:
  type: project
---

2026-12-05, #380 (Bases phase 9, migration 0049, branch `claude/bases-09-versions`).

- **A base version = one `publish_version` per table + a field/links
  snapshot at one change_log mark.** Reusing the 0009 freeze means every
  existing consumer of `dataset_versions` / `version_entries` (map layers,
  app widgets, view inputs, exports) can pin a base version's table without
  new code — they see `base:<n>` tags.
- **Tag or lose it**: `publish_version` runs keep-N retention
  (`enforce_version_retention`, default 10) on every publish; only
  policy-pinned refs and LIVE tags are exempt. `publish_base` upserts a tag
  `base:<n>` per table version — without it the 11th publish of any table
  would retire a base version's rows.
- The version mark is `max(change_log.id)` for the base; the diff between
  versions is just the change_log rows between two marks (no row diffing).
- `pg_advisory_xact_lock(hashtext('publish_base:'||base))` keeps version
  numbers and marks ordered under concurrent publishes.
- Frozen link labels come from the frozen primary field of each table's
  snapshot (`base_version_rows`), not the live tables.

Related: [[bases-phase7-lessons]], [[supabase-migration-2026-11-03]].
