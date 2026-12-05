import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@caden/ui/components/alert-dialog";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useState } from "react";
import { toast } from "sonner";

import * as basesStore from "@/lib/store/bases";
import type { RevertResult } from "@/lib/store/bases";

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : "The change wasn't reverted.";
}

/** Everything a base page reads that a revert can change. */
export async function refreshAfterRevert(queryClient: ReturnType<typeof useQueryClient>) {
  await Promise.all(
    ["record", "recordHistory", "gridPage", "junctionPage", "activity"].map(
      async (key) => await queryClient.invalidateQueries({ queryKey: ["bases", key] }),
    ),
  );
}

/**
 * Revert one batch (design §14.2): a later change to the same field path
 * stops it with a conflict prompt; "Overwrite" forces it. The revert is
 * itself a logged batch.
 */
export function useRevert() {
  const queryClient = useQueryClient();
  const [pending, setPending] = useState<{ batchId: string; result: RevertResult } | null>(null);
  const [busy, setBusy] = useState(false);

  const run = useCallback(
    async (batchId: string, force: boolean): Promise<boolean> => {
      setBusy(true);
      try {
        const result = await basesStore.revertBatch({ batchId, force });
        if (result.batch_id === null && result.conflicts.length > 0) {
          setPending({ batchId, result });
          return false;
        }
        setPending(null);
        await refreshAfterRevert(queryClient);
        toast.success(
          result.skipped > 0
            ? "Reverted. Schema changes in that batch were kept."
            : "Reverted. The revert is in the activity feed.",
        );
        return true;
      } catch (error) {
        toast.error(messageOf(error));
        return false;
      } finally {
        setBusy(false);
      }
    },
    [queryClient],
  );

  const revert = useCallback(async (batchId: string) => await run(batchId, false), [run]);

  const dialog =
    pending === null ? null : (
      <AlertDialog
        onOpenChange={(open) => {
          if (!open) {
            setPending(null);
          }
        }}
        open
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Overwrite later changes?</AlertDialogTitle>
            <AlertDialogDescription>
              {pending.result.conflicts.length === 1
                ? "1 later change touched the same field."
                : `${String(pending.result.conflicts.length)} later changes touched the same fields.`}{" "}
              Reverting puts the old values back over them. Nothing is lost: the log keeps both.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep the later changes</AlertDialogCancel>
            <AlertDialogAction
              disabled={busy}
              onClick={() => {
                void run(pending.batchId, true);
              }}
              variant="destructive"
            >
              Overwrite and revert
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    );

  return { busy, dialog, revert };
}
