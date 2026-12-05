import type { FieldDef, JsonObject, JsonValue } from "@caden/data-core/fields";
import { DataTableRowContextMenuSlot } from "@caden/ui/niko-table/components/data-table-row-context-menu-slot";
import { DataTable } from "@caden/ui/niko-table/core/data-table";
import { DataTableRoot } from "@caden/ui/niko-table/core/data-table-root";
import {
  DataTableVirtualizedBody,
  DataTableVirtualizedEmptyBody,
  DataTableVirtualizedHeader,
} from "@caden/ui/niko-table/core/data-table-virtualized-structure";
import type { CellEditorProps } from "@caden/ui/niko-table/grid/cells/cell-props";
import { DataGridClipboard } from "@caden/ui/niko-table/grid/components/grid-clipboard";
import { GridRowMenu } from "@caden/ui/niko-table/grid/components/grid-row-menu";
import {
  DataGridAddRows,
  DataGridToolbar,
  DataGridUndo,
} from "@caden/ui/niko-table/grid/components/grid-toolbar";
import { DataGrid } from "@caden/ui/niko-table/grid/core/data-grid";
import { DataGridCell } from "@caden/ui/niko-table/grid/core/data-grid-context";
import { useDataGrid } from "@caden/ui/niko-table/grid/hooks/use-data-grid";
import type { CellState } from "@caden/ui/niko-table/grid/types/grid-cell";
import type { DataTableColumnDef } from "@caden/ui/niko-table/types";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import {
  emptyRow,
  resolveRaw,
  rowFromRecord,
  type BaseGridRow,
  type GridColumn,
} from "../../lib/grid-model";
import { readOnlyGrid } from "../../lib/grid-readonly";
import {
  EMPTY,
  VALUE_KEY,
  isObject,
  itemRecord,
  itemsFromRows,
  listColumnsOf,
  listItemOf,
} from "../../lib/list-items";
import { BaseGridCell, BaseReadonlyCell } from "../grid-cells";

function cellOf(row: BaseGridRow, id: string): CellState<string> {
  const cell = row[id];
  return typeof cell === "object" ? cell : EMPTY;
}

function columnDef(column: GridColumn, canAddOptions: boolean): DataTableColumnDef<BaseGridRow> {
  return {
    accessorFn: (row) => cellOf(row, column.id).raw,
    cell: ({ row }) =>
      column.editable ? (
        <DataGridCell columnId={column.id} row={row.original}>
          {(props: CellEditorProps) => (
            <BaseGridCell {...props} canAddOptions={canAddOptions} column={column} />
          )}
        </DataGridCell>
      ) : (
        <BaseReadonlyCell cell={cellOf(row.original, column.id)} />
      ),
    enableSorting: false,
    header: () => <span className="truncate">{column.label}</span>,
    id: column.id,
    meta: { label: column.label },
    size: column.kind === "rich_text" || column.kind === "long_text" ? 240 : 160,
  };
}

/**
 * A List field inside the record peek as a small inline grid (the phase 3
 * grid engine and cell editors): one row per item, an Object item's fields
 * as columns. Every grid action writes the whole list once (one batch).
 */
export function ListSubGrid({
  canAddOptions,
  canEdit,
  field,
  onSave,
  value,
}: {
  canAddOptions: boolean;
  canEdit: boolean;
  field: FieldDef;
  onSave: (items: JsonValue[] | null) => Promise<boolean>;
  value: JsonValue | undefined;
}) {
  const item = listItemOf(field);
  const columns = useMemo(() => (item === undefined ? [] : listColumnsOf(item)), [item]);
  const scalar = item !== undefined && item.type !== "object";
  const [initial] = useState(() => {
    const list = Array.isArray(value) ? value : [];
    const originals = new Map<string, JsonValue>();
    const rows = list.map((entry, index) => {
      const id = `item-${String(index)}`;
      originals.set(id, entry);
      const data: JsonObject = scalar ? { [VALUE_KEY]: entry } : isObject(entry) ? entry : {};
      return rowFromRecord(itemRecord(id, data), columns);
    });
    return { originals, rows };
  });
  const engine = useDataGrid<BaseGridRow>({
    columnIds: columns.filter((column) => column.editable).map((column) => column.id),
    createEmptyRow: (id) => emptyRow(id, columns),
    initialRows: initial.rows,
    maxRows: 500,
  });
  const grid = useMemo(() => (canEdit ? engine : readOnlyGrid(engine)), [canEdit, engine]);
  const latest = useRef({ columns, onSave, scalar });
  useLayoutEffect(() => {
    latest.current = { columns, onSave, scalar };
  });
  const { lastCommit, rows } = engine;
  useEffect(() => {
    if (lastCommit === null || !canEdit) {
      return;
    }
    const items = itemsFromRows({
      columns: latest.current.columns,
      originals: initial.originals,
      rows,
      scalar: latest.current.scalar,
    });
    void latest.current.onSave(items.length === 0 ? null : items);
    // `lastCommit` is the trigger (as in useGridSync)
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [lastCommit]);

  const byId = useMemo(() => new Map(columns.map((column) => [column.id, column])), [columns]);
  const resolveCell = useCallback(
    (columnId: string, raw: string) => {
      const column = byId.get(columnId);
      return column === undefined ? EMPTY : resolveRaw(column, raw, canAddOptions);
    },
    [byId, canAddOptions],
  );
  const tableColumns = useMemo(
    () => columns.map((column) => columnDef(column, canAddOptions)),
    [canAddOptions, columns],
  );

  if (item === undefined) {
    return <p className="text-sm text-muted-foreground">This list has no item definition.</p>;
  }
  if (columns.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        The items have no fields yet{canAddOptions ? " — add one above." : "."}
      </p>
    );
  }
  return (
    <DataTableRoot columns={tableColumns} data={grid.rows} getRowId={(row) => row.id}>
      <DataGrid className="flex flex-col gap-1.5 outline-none" grid={grid}>
        <DataGridClipboard resolveCell={canEdit ? resolveCell : undefined} />
        <DataTable maxHeight="18rem">
          <DataTableVirtualizedHeader />
          <DataTableVirtualizedBody<BaseGridRow>
            estimateSize={37}
            fixedRowHeight
            getCellClassName={() => "border-border border-r p-0 align-middle last:border-r-0"}
          >
            {canEdit ? (
              <DataTableRowContextMenuSlot>
                <GridRowMenu />
              </DataTableRowContextMenuSlot>
            ) : null}
            <DataTableVirtualizedEmptyBody>
              <p className="py-4 text-center text-xs text-muted-foreground">No items.</p>
            </DataTableVirtualizedEmptyBody>
          </DataTableVirtualizedBody>
        </DataTable>
        {canEdit ? (
          <DataGridToolbar>
            <DataGridUndo />
            <DataGridAddRows count={1} label="Add item" />
          </DataGridToolbar>
        ) : null}
      </DataGrid>
    </DataTableRoot>
  );
}
