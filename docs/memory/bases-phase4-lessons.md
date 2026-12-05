---
name: bases-phase4-lessons
description: "#375 Bases phase 4 (0046, link fields) — link cells ride the grid engine as JSON item lists with unresolved labels, paste resolution is async inside the sync queue, server-derived cells refresh via table_rows `_id in` + a settle update, changing an RPC's arg list needs a DROP first"
metadata:
  type: project
---

2026-12-05, #375 (Bases phase 4, migration 0046, branch `claude/bases-04-links-4b60b7`).

- **Link cells are ordinary editable grid cells.** `raw` = the labels (what
  copy/paste and type-to-edit see), `value` = JSON `[{id, label, create?}]`.
  `id: null` = a label not yet resolved (typed/pasted, or "Create …" in the
  picker). `diffRows` returns `{changes, links}`; link writes stay "pending"
  until `useGridSync` resolves them (`link_match_labels`, then the
  create-missing dialog as an awaited promise) and folds them into the same
  `apply_row_changes` call — one batch even when the paste creates target
  records. Undo/redo/fill need nothing special: they replay the item lists.
- **After a link write the grid reloads the touched rows' derived cells**
  (link chips with canonical labels, lookups/rollups/counts) through
  `table_rows` with `[{path:"_id", op:"in", value:[ids]}]`, applied with
  `updateRows(…, {history:false})` (the engine's "settle": no undo entry)
  and written into the sync baseline inside the updater so the settle
  commit diffs as a no-op. Inverse columns on OTHER tables are not live —
  they refresh when that table remounts (no realtime yet).
- **`create or replace` with a different argument list makes an overload.**
  0046 drops `apply_row_changes(uuid, jsonb, jsonb, uuid[], uuid)` before
  recreating it with `p_links`; grants must name the new signature.
- **0043 only enforced the canonical side's `allow_multiple`.** One-to-many
  links ("each Model has one Manufacturer") put the single side on the
  inverse; 0046's `set_links` moves the target when the inverse is single.
- `add_field('link')` already created the inverse and accepts
  `inverse_name` / `inverse_allow_multiple`; self-links just point
  `target_dataset_id` at the same table (the dialog suggests
  "<field> (linked from)" so the pair is distinguishable).
- Dev-server UI check: the first add-field dialog open triggers a vite
  dep-optimisation full reload (new `checkbox` import) — re-find refs after
  it. A launch.json entry `sh -c "cd app && VITE_SUPABASE_URL=… bunx vite
dev --port 3100"` drives the phase-2 throwaway stack recipe from
  `preview_start`.

Related: [[bases-phase1-lessons]], [[bases-phase2-lessons]].
