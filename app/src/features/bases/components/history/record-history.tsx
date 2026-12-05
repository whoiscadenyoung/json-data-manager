import { Button } from "@caden/ui/components/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@caden/ui/components/collapsible";
import { useQueryClient } from "@tanstack/react-query";
import { ChevronRight, History } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import * as basesStore from "@/lib/store/bases";
import type { ChangeLogRow } from "@/lib/store/bases";

import { describeRow } from "../../lib/change-text";
import { refreshAfterRevert } from "./use-revert";

/**
 * A record's history tab (design §8): its changes newest first, with
 * "Restore to here" for managers (every later data change of this record is
 * undone as one new batch, §14.2).
 */
export function RecordHistory({
  canRestore,
  fieldName,
  personName,
  recordId,
  rows,
}: {
  canRestore: boolean;
  fieldName: (id: string | null) => string | null;
  personName: (id: string | null) => string;
  recordId: string;
  rows: readonly ChangeLogRow[];
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const queryClient = useQueryClient();
  const restore = async (row: ChangeLogRow) => {
    setBusy(true);
    try {
      const result = await basesStore.restoreRecord({ entryId: recordId, logId: row.id });
      await refreshAfterRevert(queryClient);
      toast.success(
        result.reverted === 0 ? "Nothing changed after that point." : "Record restored.",
      );
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "The record wasn't restored.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Collapsible className="border-t pt-2" onOpenChange={setOpen} open={open}>
      <CollapsibleTrigger
        render={
          <button
            aria-label="History"
            className="flex items-center gap-1.5 py-1 text-sm font-medium"
            data-testid="record-history-toggle"
            type="button"
          />
        }
      >
        <ChevronRight className={open ? "size-4 rotate-90 transition" : "size-4 transition"} />
        <History className="size-4" />
        History
        <span className="text-xs font-normal text-muted-foreground">({rows.length})</span>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <ol className="mt-1 flex flex-col" data-testid="record-history">
          {rows.map((row, index) => (
            <li className="group flex items-start gap-2 border-l py-1 pl-3 text-xs" key={row.id}>
              <div className="min-w-0 flex-1">
                <p className="truncate">{describeRow(row, fieldName)}</p>
                <p className="text-muted-foreground">
                  {personName(row.actor)} · {new Date(row.at).toLocaleString()}
                </p>
              </div>
              {canRestore && index > 0 ? (
                <Button
                  className="h-6 px-1.5 text-xs opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
                  disabled={busy}
                  onClick={() => {
                    void restore(row);
                  }}
                  size="sm"
                  type="button"
                  variant="ghost"
                >
                  Restore to here
                </Button>
              ) : null}
            </li>
          ))}
        </ol>
      </CollapsibleContent>
    </Collapsible>
  );
}
