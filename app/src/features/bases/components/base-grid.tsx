import { Button } from "@caden/ui/components/button";
import { DataTableColumnResize } from "@caden/ui/niko-table/components/data-table-column-resize";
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
import { DataGridFillHandle } from "@caden/ui/niko-table/grid/components/grid-fill-handle";
import { GridRowMenu } from "@caden/ui/niko-table/grid/components/grid-row-menu";
import { DataGridStatusBar } from "@caden/ui/niko-table/grid/components/grid-status-bar";
import {
  DataGridAddRows,
  DataGridRedo,
  DataGridToolbar,
  DataGridUndo,
} from "@caden/ui/niko-table/grid/components/grid-toolbar";
import { DataGrid } from "@caden/ui/niko-table/grid/core/data-grid";
import { DataGridCell, useDataGridContext } from "@caden/ui/niko-table/grid/core/data-grid-context";
import { useDataGrid } from "@caden/ui/niko-table/grid/hooks/use-data-grid";
import type { CellState } from "@caden/ui/niko-table/grid/types/grid-cell";
import type { DataTableColumnDef } from "@caden/ui/niko-table/types";
import { Loader2, Maximize2, Plus, Trash2 } from "lucide-react";
import {
  use,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

import * as basesStore from "@/lib/store/bases";
import type { RowFilter, RowSort, TableRowsPage } from "@/lib/store/bases";

import {
  emptyRow,
  resolveRaw,
  rowFromRecord,
  type BaseGridRow,
  type GridColumn,
} from "../lib/grid-model";
import { readOnlyGrid } from "../lib/grid-readonly";
import { BaseGridCell, BaseReadonlyCell } from "./grid-cells";
import { GridColumnHeader, type ColumnActions } from "./grid-header";
import { OpenRecordContext } from "./link-cell";
import { useGridSync, type ConfirmCreate } from "./use-grid-sync";

const ROW_HEIGHT = 37;
/** No practical cap: the grid streams pages on scroll (keyset), paste may append. */
const MAX_ROWS = 100_000;

const WIDTH: Partial<Record<GridColumn["kind"], number>> = {
  checkbox: 90,
  date: 130,
  datetime: 190,
  link: 220,
  rich_text: 260,
  long_text: 260,
  multi_select: 220,
  number: 120,
};

const EMPTY_CELL: CellState<string> = { raw: "", status: "empty", value: null };

function cellOf(row: BaseGridRow, columnId: string): CellState<string> {
  const cell = row[columnId];
  return typeof cell === "object" ? cell : EMPTY_CELL;
}

const gridCellClassName = () => "border-border border-r p-0 align-middle last:border-r-0";

/** The row-number gutter: click selects the whole row (then Delete clears, the row menu deletes). */
function RowGutter({ rowId, tableId }: { rowId: string; tableId: string }) {
  const { displayIndexOf, selectRow } = useDataGridContext<BaseGridRow>();
  const open = use(OpenRecordContext);
  const index = displayIndexOf(rowId);
  return (
    <div className="group/gutter flex h-9 w-full items-center">
      <button
        aria-label={`Select row ${String((index ?? 0) + 1)}`}
        className="flex h-full flex-1 items-center justify-center text-xs text-muted-foreground tabular-nums hover:bg-muted"
        onClick={() => {
          selectRow(rowId);
        }}
        type="button"
      >
        {index === undefined ? "" : index + 1}
      </button>
      {open === null ? null : (
        <button
          aria-label={`Open row ${String((index ?? 0) + 1)}`}
          className="flex h-full w-6 items-center justify-center text-muted-foreground opacity-0 group-hover/gutter:opacity-100 hover:text-foreground focus-visible:opacity-100"
          data-testid="open-record"
          onClick={() => {
            open({ recordId: rowId, tableId });
          }}
          type="button"
        >
          <Maximize2 className="size-3.5" />
        </button>
      )}
    </div>
  );
}

/** "Delete N rows" for the rows the selection spans (bulk delete; undo restores them). */
function DeleteSelectedRows() {
  const { deleteSelectedRows, hasSelection, selectionBounds } = useDataGridContext<BaseGridRow>();
  if (!hasSelection || selectionBounds === null) {
    return null;
  }
  const count = selectionBounds.maxRow - selectionBounds.minRow + 1;
  return (
    <Button onClick={deleteSelectedRows} type="button" variant="outline">
      <Trash2 className="size-4" />
      {count === 1 ? "Delete row" : `Delete ${String(count)} rows`}
    </Button>
  );
}

interface ColumnContext {
  actions: ColumnActions;
  canAddOptions: boolean;
  canEditSchema: boolean;
  onExpand: (path: string) => void;
  sort: readonly RowSort[];
}

function sortDirOf(sort: readonly RowSort[], columnId: string): RowSort["dir"] | null {
  const match = sort.find((entry) => entry.path === columnId);
  return match === undefined ? null : match.dir;
}

function dataColumn(column: GridColumn, ctx: ColumnContext): DataTableColumnDef<BaseGridRow> {
  const renderEditable = (row: BaseGridRow) => (
    <DataGridCell columnId={column.id} row={row}>
      {(props: CellEditorProps) => (
        <BaseGridCell {...props} canAddOptions={ctx.canAddOptions} column={column} />
      )}
    </DataGridCell>
  );
  const renderReadonly = (row: BaseGridRow) => (
    <BaseReadonlyCell
      cell={cellOf(row, column.id)}
      onExpand={
        column.expandable
          ? () => {
              ctx.onExpand(column.id);
            }
          : undefined
      }
    />
  );
  return {
    accessorFn: (row) => cellOf(row, column.id).raw,
    cell: ({ row }) =>
      column.editable ? renderEditable(row.original) : renderReadonly(row.original),
    enableSorting: false,
    header: () => (
      <GridColumnHeader
        actions={ctx.actions}
        canEditSchema={ctx.canEditSchema}
        column={column}
        sortDir={sortDirOf(ctx.sort, column.id)}
      />
    ),
    id: column.id,
    meta: { label: column.label },
    size: WIDTH[column.kind] ?? 180,
  };
}

function gutterColumn(tableId: string): DataTableColumnDef<BaseGridRow> {
  return {
    cell: ({ row }) => <RowGutter rowId={row.original.id} tableId={tableId} />,
    enableHiding: false,
    enableResizing: false,
    enableSorting: false,
    header: () => <span className="sr-only">Row</span>,
    id: "__row",
    size: 64,
  };
}

function addFieldColumn(onAddField: () => void): DataTableColumnDef<BaseGridRow> {
  return {
    cell: () => null,
    enableHiding: false,
    enableResizing: false,
    enableSorting: false,
    header: () => (
      <Button
        aria-label="Add a field"
        className="size-7"
        onClick={onAddField}
        size="icon"
        type="button"
        variant="ghost"
      >
        <Plus className="size-4" />
      </Button>
    ),
    id: "__add_field",
    size: 56,
  };
}

/** Next-page loading: keyset cursor, dedupe, adopt-before-append. */
function usePaging(args: {
  firstPage: TableRowsPage;
  datasetId: string;
  sort: readonly RowSort[];
  filters: readonly RowFilter[];
  allColumns: readonly GridColumn[];
  append: (rows: BaseGridRow[]) => void;
  onError: (error: unknown) => void;
}) {
  const cursor = useRef<unknown>(args.firstPage.next_cursor);
  const [hasMore, setHasMore] = useState(args.firstPage.has_more);
  const [loading, setLoading] = useState(false);
  const latest = useRef(args);
  useLayoutEffect(() => {
    latest.current = args;
  });
  const loadMore = useCallback(() => {
    if (!hasMore || loading) {
      return;
    }
    setLoading(true);
    const { allColumns, append, datasetId, filters, onError, sort } = latest.current;
    void basesStore
      .fetchRowsPage({ cursor: cursor.current, datasetId, filters, sort })
      .then((page) => {
        cursor.current = page.next_cursor;
        setHasMore(page.has_more);
        append(page.rows.map((record) => rowFromRecord(record, allColumns)));
        return undefined;
      })
      .catch(onError)
      .finally(() => {
        setLoading(false);
      });
  }, [hasMore, loading]);
  return { hasMore, loadMore, loading };
}

function GridToolbar({ canEditData, children }: { canEditData: boolean; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      {children}
      {canEditData ? (
        <DataGridToolbar className="ml-auto">
          <DeleteSelectedRows />
          <DataGridUndo />
          <DataGridRedo />
          <DataGridAddRows count={1} label="Add row" />
        </DataGridToolbar>
      ) : null}
    </div>
  );
}

function EmptyRows({ canEditData }: { canEditData: boolean }) {
  return (
    <p className="py-10 text-center text-sm text-muted-foreground">
      {canEditData ? "No rows yet. Add one, or paste rows from a spreadsheet." : "No rows."}
    </p>
  );
}

function rowCountText(loaded: number, total: number, hasMore: boolean): string {
  if (hasMore) {
    return `${String(loaded)} of ${String(total)} rows loaded`;
  }
  return loaded === 1 ? "1 row" : `${String(loaded)} rows`;
}

function GridFooter({
  hasMore,
  loaded,
  loading,
  saving,
  total,
}: {
  hasMore: boolean;
  loaded: number;
  loading: boolean;
  saving: boolean;
  total: number;
}) {
  return (
    <div className="flex items-center gap-3 text-xs text-muted-foreground">
      <span data-testid="grid-row-count">{rowCountText(loaded, total, hasMore)}</span>
      {saving || loading ? (
        <span className="flex items-center gap-1">
          <Loader2 className="size-3 animate-spin" />
          {saving ? "Saving…" : "Loading…"}
        </span>
      ) : null}
      <DataGridStatusBar className="ml-auto" />
    </div>
  );
}

export interface BaseGridProps {
  datasetId: string;
  firstPage: TableRowsPage;
  /** Every column a row holds (summaries + children). */
  allColumns: readonly GridColumn[];
  /** The columns shown, in order. */
  columns: readonly GridColumn[];
  canEditData: boolean;
  canEditSchema: boolean;
  sort: readonly RowSort[];
  filters: readonly RowFilter[];
  actions: ColumnActions;
  onAddField: () => void;
  onExpand: (path: string) => void;
  /** A write or read failed: reload the table from the database. */
  onError: (error: unknown) => void;
  /** Pasted link labels matched no record: create them? */
  confirmCreate: ConfirmCreate;
  /** Cells every new row starts with (a junction sub-grid links new rows to its parent). */
  newRowCells?: Readonly<Record<string, CellState<string>>>;
  /** Grid height cap (default: the page). */
  maxHeight?: string;
  /** Column widths by column id (a saved layout's); resizing reports here. */
  widths?: Readonly<Record<string, number>>;
  onWidthsChange?: (widths: Record<string, number>) => void;
  toolbar: ReactNode;
}

/**
 * The editable grid over one base table (design §5): niko-table's Data Grid
 * on `table_rows` keyset pages, writing through `apply_row_changes` (one
 * grid action = one change_log batch). Mount it with a `key` that changes
 * with the schema, sort and filters — it is uncontrolled.
 */
export function BaseGrid(props: BaseGridProps) {
  const { allColumns, canEditData, canEditSchema, columns, datasetId, firstPage } = props;
  const [initialRows] = useState(() =>
    firstPage.rows.map((record) => rowFromRecord(record, allColumns)),
  );
  const editableIds = useMemo(
    () => columns.filter((column) => column.editable).map((column) => column.id),
    [columns],
  );
  const engine = useDataGrid<BaseGridRow>({
    columnIds: editableIds,
    createEmptyRow: (id) => ({ ...emptyRow(id, allColumns), ...props.newRowCells }),
    initialRows,
    maxRows: MAX_ROWS,
  });
  const grid = useMemo(() => (canEditData ? engine : readOnlyGrid(engine)), [canEditData, engine]);
  const sync = useGridSync({
    columns: allColumns,
    confirmCreate: props.confirmCreate,
    datasetId,
    enabled: canEditData,
    grid: engine,
    onError: props.onError,
  });
  const { adopt } = sync;
  const { updateRows } = engine;
  const append = useCallback(
    (loaded: BaseGridRow[]) => {
      adopt(loaded);
      updateRows(
        (current) => {
          const have = new Set(current.map((row) => row.id));
          const fresh = loaded.filter((row) => !have.has(row.id));
          return fresh.length === 0 ? current : [...current, ...fresh];
        },
        { history: false },
      );
    },
    [adopt, updateRows],
  );
  const paging = usePaging({
    allColumns,
    append,
    datasetId,
    filters: props.filters,
    firstPage,
    onError: props.onError,
    sort: props.sort,
  });

  const byId = useMemo(
    () => new Map(allColumns.map((column) => [column.id, column])),
    [allColumns],
  );
  const resolveCell = useCallback(
    (columnId: string, raw: string): CellState<string> => {
      const column = byId.get(columnId);
      return column === undefined ? EMPTY_CELL : resolveRaw(column, raw, canEditSchema);
    },
    [byId, canEditSchema],
  );

  const { actions, onAddField, onExpand, sort } = props;
  const [sizing, setSizing] = useState<Record<string, number>>(() => ({ ...props.widths }));
  const tableColumns = useMemo<DataTableColumnDef<BaseGridRow>[]>(() => {
    const ctx: ColumnContext = {
      actions,
      canAddOptions: canEditSchema,
      canEditSchema,
      onExpand,
      sort,
    };
    const data = columns.map((column) => dataColumn(column, ctx));
    return canEditSchema
      ? [gutterColumn(datasetId), ...data, addFieldColumn(onAddField)]
      : [gutterColumn(datasetId), ...data];
  }, [actions, canEditSchema, columns, datasetId, onAddField, onExpand, sort]);

  return (
    <DataTableRoot
      columns={tableColumns}
      data={grid.rows}
      getRowId={(row) => row.id}
      onColumnSizingChange={(update) => {
        const next = typeof update === "function" ? update(sizing) : update;
        setSizing(next);
        if (props.onWidthsChange !== undefined) {
          props.onWidthsChange(next);
        }
      }}
      state={{ columnSizing: sizing }}
    >
      <DataGrid className="flex min-h-0 flex-1 flex-col gap-2 outline-none" grid={grid}>
        <DataTableColumnResize />
        <DataGridClipboard resolveCell={canEditData ? resolveCell : undefined} />
        {canEditData ? <DataGridFillHandle /> : null}
        <GridToolbar canEditData={canEditData}>{props.toolbar}</GridToolbar>
        <DataTable className="min-h-0 flex-1" maxHeight={props.maxHeight ?? "calc(100vh - 16rem)"}>
          <DataTableVirtualizedHeader />
          <DataTableVirtualizedBody<BaseGridRow>
            estimateSize={ROW_HEIGHT}
            fixedRowHeight
            getCellClassName={gridCellClassName}
            onNearEnd={paging.loadMore}
            prefetchThreshold={40}
          >
            {canEditData ? (
              <DataTableRowContextMenuSlot>
                <GridRowMenu />
              </DataTableRowContextMenuSlot>
            ) : null}
            <DataTableVirtualizedEmptyBody>
              <EmptyRows canEditData={canEditData} />
            </DataTableVirtualizedEmptyBody>
          </DataTableVirtualizedBody>
        </DataTable>
        <GridFooter
          hasMore={paging.hasMore}
          loaded={grid.rows.length}
          loading={paging.loading}
          saving={sync.pending > 0}
          total={firstPage.total ?? grid.rows.length}
        />
      </DataGrid>
    </DataTableRoot>
  );
}
