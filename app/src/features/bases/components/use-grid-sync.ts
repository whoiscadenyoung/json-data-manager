import type { UseDataGrid } from "@caden/ui/niko-table/grid/hooks/use-data-grid";
import type { GridRow } from "@caden/ui/niko-table/grid/types/grid-cell";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

import * as basesStore from "@/lib/store/bases";

import { diffRows, type BaseGridRow, type GridColumn } from "../lib/grid-model";

export interface GridSync {
  /** Writes in flight. */
  pending: number;
  /** Mark rows as persisted (a loaded page) before they enter the grid. */
  adopt: (rows: readonly BaseGridRow[]) => void;
}

/**
 * Persists the grid: every real commit of the engine (an edit, a paste, a
 * fill, a row add/delete, an undo/redo) is diffed against the last persisted
 * snapshot and sent as ONE `apply_row_changes` call — one transaction, one
 * change_log batch (design §8: "a paste of 200 cells = one batch"). Calls
 * run one at a time in commit order. On a failed write `onError` runs (the
 * page reloads the table from the database).
 */
export function useGridSync(args: {
  grid: UseDataGrid<BaseGridRow>;
  columns: readonly GridColumn[];
  datasetId: string;
  enabled: boolean;
  onError: (error: unknown) => void;
}): GridSync {
  const { grid, columns, datasetId, enabled, onError } = args;
  const baseline = useRef<Map<string, GridRow>>(new Map(grid.rows.map((row) => [row.id, row])));
  const queue = useRef<Promise<void>>(Promise.resolve());
  const latest = useRef({ columns, datasetId, onError });
  useLayoutEffect(() => {
    latest.current = { columns, datasetId, onError };
  });
  const [pending, setPending] = useState(0);
  const { lastCommit, rows } = grid;

  useEffect(() => {
    if (lastCommit === null) {
      return;
    }
    const changes = diffRows(baseline.current, rows, latest.current.columns);
    baseline.current = new Map(rows.map((row) => [row.id, row]));
    if (!enabled || basesStore.isEmptyRowChanges(changes)) {
      return;
    }
    const { datasetId: dataset, onError: fail } = latest.current;
    setPending((count) => count + 1);
    const write = async (): Promise<void> => {
      try {
        await basesStore.applyRowChanges({ changes, datasetId: dataset });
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
