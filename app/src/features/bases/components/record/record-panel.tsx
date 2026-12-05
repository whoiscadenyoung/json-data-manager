import type { FieldDef } from "@caden/data-core/fields";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@caden/ui/components/sheet";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { useCallback, useRef, useState, type ReactNode } from "react";

import * as basesStore from "@/lib/store/bases";

import { lastChangeByPath } from "../../lib/change-text";
import { useBaseShell } from "../base-context";
import { CreateMissingDialog, useConfirmCreate } from "../create-missing-dialog";
import { personNamer } from "../history/people";
import { RecordHistory } from "../history/record-history";
import { useFieldNames } from "../history/use-field-names";
import { OpenRecordContext, type OpenRecord } from "../link-cell";
import {
  AddChildFieldDialog,
  RecordProperties,
  recordTitle,
  type RecordContext,
} from "./record-view";
import { useRecord, useRecordWriter } from "./use-record";

/**
 * One record of a base table: title + property list, wired to the peek's
 * writes. Shared by the side sheet and the full page. `onOpenRecord` is
 * where link chips go (another peek, or another full page).
 */
export function RecordPanel({
  actions,
  onOpenRecord,
  onWrote,
  recordId,
  tableId,
}: {
  /** Header actions (open full page, back to the table). */
  actions?: ReactNode;
  onOpenRecord: OpenRecord;
  onWrote?: () => void;
  recordId: string;
  tableId: string;
}) {
  const { access, tables, userId } = useBaseShell();
  const table = tables.find((candidate) => candidate.id === tableId);
  const fieldsQuery = useQuery(basesStore.listFieldsQueryOptions({ datasetId: tableId }));
  const recordQuery = useRecord(tableId, recordId);
  const writer = useRecordWriter({ onWrote, recordId, tableId });
  const confirm = useConfirmCreate();
  const queryClient = useQueryClient();
  const [addingTo, setAddingTo] = useState<FieldDef | null>(null);
  const history = useQuery(basesStore.recordHistoryQueryOptions({ recordId }));
  const actorIds = (history.data ?? []).flatMap((row) => (row.actor === null ? [] : [row.actor]));
  const profiles = useQuery(basesStore.profilesQueryOptions({ ids: actorIds }));
  const fieldName = useFieldNames(tables);
  const personName = personNamer(profiles.data, userId);
  const lastChange = lastChangeByPath(history.data ?? []);

  if (table === undefined) {
    return <p className="p-6 text-sm text-muted-foreground">This table isn't in this base.</p>;
  }
  if (fieldsQuery.isError || recordQuery.isError) {
    return <p className="p-6 text-sm text-destructive">The record couldn't be loaded.</p>;
  }
  if (fieldsQuery.data === undefined || recordQuery.data === undefined) {
    return <p className="p-6 text-sm text-muted-foreground">Loading record…</p>;
  }
  const record = recordQuery.data;
  if (record === null) {
    return (
      <p className="p-6 text-sm text-muted-foreground">
        This record was deleted, or you don't have access to it.
      </p>
    );
  }
  const ctx: RecordContext = {
    canEditData: access.canEditData,
    canEditSchema: access.canEditSchema,
    changedBy: (path) => {
      const row = lastChange.get(path);
      return row === undefined
        ? null
        : `changed by ${personName(row.actor)}, ${new Date(row.at).toLocaleString()}`;
    },
    confirmCreate: confirm.ask,
    fields: fieldsQuery.data,
    onAddChild: setAddingTo,
    record,
    table,
    tables,
    writer,
  };
  return (
    <OpenRecordContext value={onOpenRecord}>
      <div className="flex flex-col gap-4" data-testid="record-panel">
        <div className="flex items-start gap-2">
          <div className="min-w-0 flex-1">
            <p className="text-xs text-muted-foreground">{table.title}</p>
            <h2 className="truncate text-xl font-semibold" data-testid="record-title">
              {recordTitle(ctx)}
            </h2>
          </div>
          {writer.saving ? (
            <Loader2
              aria-label="Saving"
              className="mt-2 size-4 animate-spin text-muted-foreground"
            />
          ) : null}
          {actions}
        </div>
        <RecordProperties ctx={ctx} />
        <RecordHistory
          canRestore={access.canEditSchema}
          fieldName={fieldName}
          personName={personName}
          recordId={recordId}
          rows={history.data ?? []}
        />
        <p className="text-xs text-muted-foreground">
          Created {new Date(record.created_at).toLocaleString()} · Updated{" "}
          {new Date(record.updated_at).toLocaleString()}
        </p>
      </div>
      <CreateMissingDialog state={confirm} tables={tables} />
      {addingTo === null ? null : (
        <AddChildFieldDialog
          onDone={(saved) => {
            setAddingTo(null);
            if (saved) {
              void queryClient.invalidateQueries({ queryKey: ["bases", "fields"] });
            }
          }}
          parent={addingTo}
          table={table}
          tables={tables}
        />
      )}
    </OpenRecordContext>
  );
}

/**
 * The record peek: a side sheet over the table (design §5). Closing it
 * reloads the table grid when the peek wrote anything.
 */
export function RecordPeekSheet({
  fullPageLink,
  onClose,
  onOpenRecord,
  recordId,
  tableId,
}: {
  /** The "open as a page" control (a router link the route renders). */
  fullPageLink: ReactNode;
  onClose: () => void;
  onOpenRecord: OpenRecord;
  recordId: string | undefined;
  tableId: string;
}) {
  const queryClient = useQueryClient();
  const dirty = useRef(false);
  const onWrote = useCallback(() => {
    dirty.current = true;
  }, []);
  const close = () => {
    if (dirty.current) {
      dirty.current = false;
      void queryClient.invalidateQueries({ queryKey: ["bases", "gridPage"] });
    }
    onClose();
  };
  return (
    <Sheet
      onOpenChange={(open) => {
        if (!open) {
          close();
        }
      }}
      open={recordId !== undefined}
    >
      <SheetContent
        className="w-full overflow-y-auto data-[side=right]:w-full data-[side=right]:sm:max-w-2xl"
        data-testid="record-peek"
        side="right"
      >
        <SheetHeader className="sr-only">
          <SheetTitle>Record</SheetTitle>
          <SheetDescription>Every field of this record.</SheetDescription>
        </SheetHeader>
        <div className="p-5 pt-10">
          {recordId === undefined ? null : (
            <RecordPanel
              actions={fullPageLink}
              key={`${tableId}-${recordId}`}
              onOpenRecord={onOpenRecord}
              onWrote={onWrote}
              recordId={recordId}
              tableId={tableId}
            />
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}
