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
import { useCallback, useRef, useState } from "react";

import type { BaseTableRow } from "@/lib/store/bases";

import type { MissingLabels } from "../lib/grid-model";

export interface ConfirmCreateState {
  /** The open question (null = closed). */
  missing: readonly MissingLabels[] | null;
  /** Ask; resolves with the answer (true = create the records). */
  ask: (missing: readonly MissingLabels[]) => Promise<boolean>;
  answer: (create: boolean) => void;
}

/** The "create missing records?" question as a promise the grid's write path can await. */
export function useConfirmCreate(): ConfirmCreateState {
  const [missing, setMissing] = useState<readonly MissingLabels[] | null>(null);
  const resolver = useRef<((create: boolean) => void) | null>(null);
  const ask = useCallback(
    async (next: readonly MissingLabels[]) =>
      await new Promise<boolean>((resolve) => {
        // A newer question supersedes an unanswered one (it keeps its labels unlinked).
        const previous = resolver.current;
        if (previous !== null) {
          previous(false);
        }
        resolver.current = resolve;
        setMissing(next);
      }),
    [],
  );
  const answer = useCallback((create: boolean) => {
    const resolve = resolver.current;
    resolver.current = null;
    if (resolve !== null) {
      resolve(create);
    }
    setMissing(null);
  }, []);
  return { answer, ask, missing };
}

const PREVIEW = 8;

/** Lists the pasted labels that matched no record and offers to create them (design §7). */
export function CreateMissingDialog({
  state,
  tables,
}: {
  state: ConfirmCreateState;
  tables: readonly BaseTableRow[];
}) {
  const { answer, missing } = state;
  if (missing === null) {
    return null;
  }
  const count = missing.reduce((sum, entry) => sum + entry.labels.length, 0);
  return (
    <AlertDialog
      onOpenChange={(open) => {
        if (!open) {
          answer(false);
        }
      }}
      open
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {count === 1 ? "Create 1 missing record?" : `Create ${String(count)} missing records?`}
          </AlertDialogTitle>
          <AlertDialogDescription>
            No record matched these pasted names. Create them and link them, or leave them out.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <div className="flex flex-col gap-2 text-sm" data-testid="missing-labels">
          {missing.map((entry) => {
            const target = tables.find((table) => table.id === entry.targetId);
            const title = target === undefined ? "Table" : target.title;
            const shown = entry.labels.slice(0, PREVIEW);
            const more = entry.labels.length - shown.length;
            return (
              <p key={entry.fieldId}>
                <span className="font-medium">{title}:</span> {shown.join(", ")}
                {more > 0 ? ` and ${String(more)} more` : ""}
              </p>
            );
          })}
        </div>
        <AlertDialogFooter>
          <AlertDialogCancel
            onClick={() => {
              answer(false);
            }}
          >
            Leave them out
          </AlertDialogCancel>
          <AlertDialogAction
            onClick={() => {
              answer(true);
            }}
          >
            Create and link
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
