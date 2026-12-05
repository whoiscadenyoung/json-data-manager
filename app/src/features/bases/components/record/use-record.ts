import type { JsonValue } from "@caden/data-core/fields";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useState } from "react";
import { toast } from "sonner";

import * as basesStore from "@/lib/store/bases";

import { resolveLinkWrites, type LinkItem } from "../../lib/grid-model";

/** One record of a base table through `table_rows` (links, computed values). */
export function recordQueryOptions(tableId: string, recordId: string) {
  return {
    queryFn: async () => {
      const [record] = await basesStore.fetchRowsById({ datasetId: tableId, ids: [recordId] });
      return record ?? null;
    },
    queryKey: ["bases", "record", tableId, recordId],
  } as const;
}

export function useRecord(tableId: string, recordId: string) {
  return useQuery(recordQueryOptions(tableId, recordId));
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : "The change wasn't saved.";
}

/** The peek's writes: one field = one `apply_row_changes` call = one change_log batch. */
export interface RecordWriter {
  saving: boolean;
  /** Set a stored value at a key path (null clears it). */
  writeValue: (path: string[], value: JsonValue) => Promise<boolean>;
  /** Replace one link field's linked records ("Create …" items become target records). */
  writeLinks: (args: { fieldId: string; targetId: string; items: LinkItem[] }) => Promise<boolean>;
}

/**
 * Writes from the record peek. After each write the record reloads, and the
 * table grids are marked stale (they reload when the peek closes, via
 * `onWrote`).
 */
export function useRecordWriter(args: {
  tableId: string;
  recordId: string;
  onWrote?: () => void;
}): RecordWriter {
  const { onWrote, recordId, tableId } = args;
  const queryClient = useQueryClient();
  const [saving, setSaving] = useState(false);

  const run = useCallback(
    async (changes: basesStore.RowChanges): Promise<boolean> => {
      setSaving(true);
      try {
        await basesStore.applyRowChanges({ changes, datasetId: tableId });
        // links change the other side too: refresh every open record
        await queryClient.invalidateQueries({ queryKey: ["bases", "record"] });
        void queryClient.invalidateQueries({ queryKey: ["bases", "recordHistory"] });
        if (onWrote !== undefined) {
          onWrote();
        }
        return true;
      } catch (error) {
        toast.error(messageOf(error));
        return false;
      } finally {
        setSaving(false);
      }
    },
    [onWrote, queryClient, tableId],
  );

  const writeValue = useCallback(
    async (path: string[], value: JsonValue) =>
      await run({
        creates: [],
        deletes: [],
        links: [],
        updates: [{ entry: recordId, path, value }],
      }),
    [recordId, run],
  );

  const writeLinks = useCallback(
    async (link: { fieldId: string; targetId: string; items: LinkItem[] }) => {
      const resolved = resolveLinkWrites({
        createMissing: false,
        links: [{ columnId: link.fieldId, entry: recordId, ...link }],
        matches: new Map(),
        newId: () => crypto.randomUUID(),
      });
      return await run({
        creates: resolved.creates,
        deletes: [],
        links: resolved.links,
        updates: [],
      });
    },
    [recordId, run],
  );

  return { saving, writeLinks, writeValue };
}
