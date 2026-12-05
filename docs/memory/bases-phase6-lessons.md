---
name: bases-phase6-lessons
description: "#377 Bases phase 6 (0047, change log + undo) — the batch GUC is transaction-local so a revert must mint a fresh batch, re-insert deleted rows before re-linking, test transactions share one batch unless writes pass explicit batch ids, Ctrl+Z must remember its own reverts"
metadata:
  type: project
---

2026-12-05, #377 (Bases phase 6, migration 0047, branch `claude/bases-06-history`).

- **`bases.batch_id` is a transaction-local GUC.** `begin_change_batch(null)`
  returns the batch the transaction already minted, so a revert run in the
  same transaction as the change would land IN the batch it reverts. Reverts
  call `begin_change_batch(gen_random_uuid())`. Int tests run each test in
  one transaction: pass an explicit `p_batch_id` per write, or every write
  (fixtures included) is one batch — "only managers can revert someone
  else's" fires because the fixture rows share the batch.
- **Inverse order**: deleted rows are re-inserted first, then the rest
  newest-first. A row delete cascades its `record_links`, whose unlink rows
  may be logged before or after the delete row; re-linking needs both ends.
- Conflicts = a later change_log row on the same entry whose field path is a
  prefix of (or prefixed by) the reverted path, any later insert/delete of
  the row, or the same link pair. `restore_record` forces (rewinding is the
  point).
- **Ctrl+Z outside the grid reverts the user's latest batch** — and a revert
  is itself the user's latest batch, so the shortcut remembers both the
  undone batch and the revert it produced (session-local) to walk back
  instead of toggling. The grid keeps its own engine undo (the shortcut
  ignores `[role=grid]`, inputs and cell editors).
- A memoised hook whose dependency list is a variable-length array (one
  entry per query) silently stops recomputing — `useFieldNames` builds its
  map without `useMemo`.

Related: [[bases-phase4-lessons]], [[bases-phase5-lessons]].
