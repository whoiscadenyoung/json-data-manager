import type { UseDataGrid } from "@caden/ui/niko-table/grid/hooks/use-data-grid";
import type { GridRow } from "@caden/ui/niko-table/grid/types/grid-cell";

/**
 * A view-only grid engine for viewers (design §9): selection, navigation and
 * copy keep working; every data mutation (edit, paste, clear, fill, row
 * add/delete, undo) is a no-op. Non-history settles (loading the next page)
 * still pass through.
 */
export function readOnlyGrid<TRow extends GridRow>(grid: UseDataGrid<TRow>): UseDataGrid<TRow> {
  return {
    ...grid,
    addRows: () => [],
    canRedo: false,
    canUndo: false,
    clearAll: () => undefined,
    insertRows: () => [],
    redo: () => undefined,
    removeRow: () => undefined,
    removeRows: () => undefined,
    setCell: () => undefined,
    startEditing: () => undefined,
    undo: () => undefined,
    updateRows: (updater, options) => {
      if (options !== undefined && options.history === false) {
        grid.updateRows(updater, options);
      }
    },
  };
}
