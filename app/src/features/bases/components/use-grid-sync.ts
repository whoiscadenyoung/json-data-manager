import type { UseDataGrid } from "@caden/ui/niko-table/grid/hooks/use-data-grid";
import type { GridRow } from "@caden/ui/niko-table/grid/types/grid-cell";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

import * as basesStore from "@/lib/store/bases";
import type { LabelMatch, RowChanges } from "@/lib/store/bases";

import {
  diffRows,
  missingLabels,
  resolveLinkWrites,
  unresolvedLabels,
  withDerivedCells,
  type BaseGridRow,
  type GridColumn,
  type MissingLabels,
  type PendingLink,
} from "../lib/grid-model";

export interface GridSync {
  /** Writes in flight. */
  pending: number;
  /** Mark rows as persisted (a loaded page) before they enter the grid. */
  adopt: (rows: readonly BaseGridRow[]) => void;
}

/** Asks whether to create the records no pasted label matched (resolves false = drop them). */
export type ConfirmCreate = (missing: readonly MissingLabels[]) => Promise<boolean>;

/** Resolve pending link writes into `set_links` lists (+ target records to create). */
async function withLinks(
  changes: RowChanges,
  links: readonly PendingLink[],
  confirmCreate: ConfirmCreate,
): Promise<RowChanges> {
  if (links.length === 0) {
    return changes;
  }
  const matches = new Map<string, LabelMatch[]>();
  await Promise.all(
    [...unresolvedLabels(links)].map(async ([fieldId, labels]) => {
      matches.set(fieldId, await basesStore.matchLinkLabels({ fieldId, labels }));
    }),
  );
  const missing = missingLabels(links, matches);
  const createMissing = missing.length > 0 ? await confirmCreate(missing) : false;
  const resolved = resolveLinkWrites({
    createMissing,
    links,
    matches,
    newId: () => crypto.randomUUID(),
  });
  return {
    ...changes,
    creates: [...changes.creates, ...resolved.creates],
    links: resolved.links,
  };
}

/** Rows whose link/computed cells a write changed: the linking rows, and same-table targets (self-links). */
function touchedRows(changes: RowChanges, datasetId: string, links: readonly PendingLink[]) {
  const ids = new Set(changes.links.map((link) => link.entry));
  for (const link of links) {
    if (link.targetId === datasetId) {
      for (const write of changes.links) {
        for (const id of write.to) {
          ids.add(id);
        }
      }
    }
  }
  return [...ids];
}

/**
 * Persists the grid: every real commit of the engine (an edit, a paste, a
 * fill, a row add/delete, an undo/redo) is diffed against the last persisted
 * snapshot and sent as ONE `apply_row_changes` call — one transaction, one
 * change_log batch (design §8: "a paste of 200 cells = one batch"). Link
 * cells resolve their labels first (`link_match_labels`; unmatched pasted
 * labels → `confirmCreate`), and the linking rows reload their link and
 * computed cells afterwards. Calls run one at a time in commit order. On a
 * failed write `onError` runs (the page reloads the table from the database).
 */
export function useGridSync(args: {
  grid: UseDataGrid<BaseGridRow>;
  columns: readonly GridColumn[];
  datasetId: string;
  enabled: boolean;
  onError: (error: unknown) => void;
  confirmCreate: ConfirmCreate;
}): GridSync {
  const { grid, columns, datasetId, enabled, onError, confirmCreate } = args;
  const baseline = useRef<Map<string, GridRow>>(new Map(grid.rows.map((row) => [row.id, row])));
  const queue = useRef<Promise<void>>(Promise.resolve());
  const latest = useRef({ columns, confirmCreate, datasetId, onError });
  useLayoutEffect(() => {
    latest.current = { columns, confirmCreate, datasetId, onError };
  });
  const [pending, setPending] = useState(0);
  const { lastCommit, rows, updateRows } = grid;

  const refresh = useCallback(
    async (ids: readonly string[]) => {
      const { columns: all, datasetId: dataset } = latest.current;
      const records = await basesStore.fetchRowsById({ datasetId: dataset, ids });
      const byId = new Map(records.map((record) => [record.id, record]));
      updateRows(
        (current) =>
          current.map((row) => {
            const record = byId.get(row.id);
            if (record === undefined) {
              return row;
            }
            const next = withDerivedCells(row, record, all);
            if (next !== row) {
              baseline.current.set(next.id, next);
            }
            return next;
          }),
        { history: false },
      );
    },
    [updateRows],
  );

  useEffect(() => {
    if (lastCommit === null) {
      return;
    }
    const diff = diffRows(baseline.current, rows, latest.current.columns);
    baseline.current = new Map(rows.map((row) => [row.id, row]));
    if (!enabled || (basesStore.isEmptyRowChanges(diff.changes) && diff.links.length === 0)) {
      return;
    }
    const { confirmCreate: confirm, datasetId: dataset, onError: fail } = latest.current;
    setPending((count) => count + 1);
    const write = async (): Promise<void> => {
      try {
        const changes = await withLinks(diff.changes, diff.links, confirm);
        if (!basesStore.isEmptyRowChanges(changes)) {
          await basesStore.applyRowChanges({ changes, datasetId: dataset });
        }
        const touched = touchedRows(changes, dataset, diff.links);
        if (touched.length > 0) {
          await refresh(touched);
        }
      } catch (error) {
        fail(error);
      } finally {
        setPending((count) => count - 1);
      }
    };
    queue.current = queue.current.then(write);
    // `rows` changes with every commit; `lastCommit` is the trigger.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [lastCommit]);

  const adopt = useCallback((loaded: readonly BaseGridRow[]) => {
    for (const row of loaded) {
      baseline.current.set(row.id, row);
    }
  }, []);

  return { adopt, pending };
}
