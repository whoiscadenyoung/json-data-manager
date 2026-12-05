import { useEffect, useRef } from "react";
import { toast } from "sonner";

import * as basesStore from "@/lib/store/bases";

/** Keys inside these keep their own undo (text fields, the grid, editors). */
const OWN_UNDO =
  'input, textarea, select, [contenteditable="true"], [role="grid"], [data-grid-cell-editor], [data-testid="table-grid"]';

/**
 * Ctrl/⌘+Z outside the grid and text fields undoes the user's own most
 * recent batch in this base (design §14.2: contributors undo their own
 * recent batches). Batches already undone — and the reverts themselves —
 * are remembered for the session, so repeated presses walk back further
 * instead of undoing the undo.
 */
export function useUndoShortcut(args: {
  baseId: string;
  userId: string;
  enabled: boolean;
  revert: (batchId: string) => Promise<boolean>;
}) {
  const { baseId, enabled, revert, userId } = args;
  const done = useRef(new Set<string>());
  const busy = useRef(false);
  useEffect(() => {
    if (!enabled || userId === "") {
      return;
    }
    const onKey = (event: KeyboardEvent) => {
      const isUndo =
        (event.metaKey || event.ctrlKey) && !event.shiftKey && event.key.toLowerCase() === "z";
      const target = event.target instanceof Element ? event.target : null;
      if (!isUndo || busy.current || (target !== null && target.closest(OWN_UNDO) !== null)) {
        return;
      }
      event.preventDefault();
      busy.current = true;
      void (async () => {
        try {
          const mine = await basesStore.baseActivity({ actor: userId, baseId, limit: 30 });
          const next = mine.find(
            (batch) =>
              !done.current.has(batch.batch_id) &&
              Object.keys(batch.ops).some((op) => op !== "schema"),
          );
          if (next === undefined) {
            toast.info("Nothing of yours to undo here.");
            return;
          }
          done.current.add(next.batch_id);
          const before = new Set(
            (await basesStore.baseActivity({ actor: userId, baseId, limit: 1 })).map(
              (b) => b.batch_id,
            ),
          );
          if (await revert(next.batch_id)) {
            const latest = await basesStore.baseActivity({ actor: userId, baseId, limit: 1 });
            for (const batch of latest) {
              if (!before.has(batch.batch_id)) {
                done.current.add(batch.batch_id);
              }
            }
          }
        } finally {
          busy.current = false;
        }
      })();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
    };
  }, [baseId, enabled, revert, userId]);
}
