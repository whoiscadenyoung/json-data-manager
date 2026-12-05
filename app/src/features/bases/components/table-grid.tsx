import { sortedChildren, type FieldDef, type JsonValue } from "@caden/data-core/fields";
import { Badge } from "@caden/ui/components/badge";
import { Button } from "@caden/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@caden/ui/components/dropdown-menu";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, Eye, X } from "lucide-react";
import { useCallback, useMemo, useState } from "react";
import { toast } from "sonner";

import * as basesStore from "@/lib/store/bases";
import type { BaseTableRow, RowFilter, RowSort, TableLayoutRow } from "@/lib/store/bases";

import {
  allColumnsOf,
  gridColumnsOf,
  positionBetween,
  valueAt,
  type GridColumn,
} from "../lib/grid-model";
import {
  EMPTY_LAYOUT,
  effectiveSort,
  parseLayoutConfig,
  type LayoutConfig,
} from "../lib/layout-config";
import { AddFieldDialog, type NewField } from "./add-field-dialog";
import { useBaseShell } from "./base-context";
import { BaseGrid } from "./base-grid";
import { CreateMissingDialog, useConfirmCreate } from "./create-missing-dialog";
import { ChangeTypeDialog, DeleteFieldDialog, describeFilter, FilterDialog } from "./grid-dialogs";
import type { ColumnActions } from "./grid-header";
import { CardLayout } from "./layouts/card-layout";
import { LayoutBar } from "./layouts/layout-bar";
import { OpenRecordContext, type OpenRecord } from "./link-cell";
import { NameDialog } from "./name-dialog";

/** The open dialog, if any. */
type GridDialog =
  | { kind: "add"; parentId: string | null; position: number | undefined; where: string }
  | { kind: "rename"; column: GridColumn }
  | { kind: "retype"; column: GridColumn }
  | { kind: "delete"; column: GridColumn }
  | { kind: "filter"; column: GridColumn };

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : "Something went wrong.";
}

/** Siblings of a column's field (top level, or the expanded Object's children). */
function siblingsOf(fields: readonly FieldDef[], parentId: string | null): FieldDef[] {
  if (parentId === null) {
    return sortedChildren(fields);
  }
  const stack = [...fields];
  while (stack.length > 0) {
    const field = stack.pop();
    if (field !== undefined && field.id === parentId) {
      return sortedChildren(field.children);
    }
    if (field !== undefined) {
      stack.push(...field.children);
    }
  }
  return [];
}

/** Where "insert left/right of `column`" lands among its siblings. */
function insertPosition(
  fields: readonly FieldDef[],
  column: GridColumn,
  side: "left" | "right",
): number {
  const siblings = siblingsOf(fields, column.parentId);
  const at = siblings.findIndex((field) => field.id === column.field.id);
  const left = side === "left" ? siblings[at - 1] : siblings[at];
  const right = side === "left" ? siblings[at] : siblings[at + 1];
  return positionBetween(
    left === undefined ? undefined : left.position,
    right === undefined ? undefined : right.position,
  );
}

function toggled(set: ReadonlySet<string>, value: string): Set<string> {
  const next = new Set(set);
  if (next.has(value)) {
    next.delete(value);
  } else {
    next.add(value);
  }
  return next;
}

/** Sort, filter and hidden-column chips above the grid. */
function ViewChips({
  columns,
  filters,
  hidden,
  onClearSort,
  onRemoveFilter,
  onShow,
  sort,
}: {
  columns: readonly GridColumn[];
  filters: readonly RowFilter[];
  hidden: ReadonlySet<string>;
  onClearSort: () => void;
  onRemoveFilter: (index: number) => void;
  onShow: (id: string | null) => void;
  sort: readonly RowSort[];
}) {
  const labelOf = (id: string) => {
    const match = columns.find((column) => column.id === id);
    return match === undefined ? id : match.label;
  };
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {sort.map((entry) => (
        <Badge className="gap-1" key={entry.path} variant="secondary">
          {entry.dir === "asc" ? <ArrowUp className="size-3" /> : <ArrowDown className="size-3" />}
          {labelOf(entry.path)}
          <button aria-label="Clear the sort" onClick={onClearSort} type="button">
            <X className="size-3" />
          </button>
        </Badge>
      ))}
      {filters.map((filter, index) => (
        <Badge
          className="gap-1"
          key={`${filter.path}-${filter.op}-${String(index)}`}
          variant="secondary"
        >
          {describeFilter(filter, labelOf(filter.path))}
          <button
            aria-label="Remove the filter"
            onClick={() => {
              onRemoveFilter(index);
            }}
            type="button"
          >
            <X className="size-3" />
          </button>
        </Badge>
      ))}
      {hidden.size > 0 ? (
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button size="sm" type="button" variant="ghost">
                <Eye className="size-4" />
                {hidden.size} hidden
              </Button>
            }
          />
          <DropdownMenuContent align="start">
            <DropdownMenuGroup>
              {[...hidden].map((id) => (
                <DropdownMenuItem
                  key={id}
                  onClick={() => {
                    onShow(id);
                  }}
                >
                  Show {labelOf(id)}
                </DropdownMenuItem>
              ))}
              <DropdownMenuItem
                onClick={() => {
                  onShow(null);
                }}
              >
                Show all
              </DropdownMenuItem>
            </DropdownMenuGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
    </div>
  );
}

/** A stable fingerprint of the field tree: the grid remounts (reloads rows) when it changes. */
function schemaKey(fields: readonly FieldDef[]): string {
  return JSON.stringify(fields);
}

function useSchemaWrite() {
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const run = useCallback(
    async (write: () => Promise<unknown>, done: string): Promise<boolean> => {
      setBusy(true);
      try {
        await write();
        // A link field also adds (or removes) its inverse on the target table.
        await queryClient.invalidateQueries({ queryKey: ["bases", "fields"] });
        void queryClient.invalidateQueries({ queryKey: ["bases", "gridPage"] });
        toast.success(done);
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
  return { busy, run };
}

/**
 * The base table page body (phase 3/4): the editable grid with header field
 * management, link fields (record picker, paste matching) and computed
 * fields. View state (sort, filters, hidden and expanded columns) is local
 * until saved layouts land (phase 8). `onOpenRecord` is the link-chip click
 * hook (phase 5's record peek).
 */
export function TableGrid({
  layoutId,
  onLayoutChange,
  onOpenRecord,
  tableId,
}: {
  /** The saved layout to open (`?layout=`); undefined = the unsaved default grid. */
  layoutId?: string;
  onLayoutChange?: (layoutId: string | undefined) => void;
  onOpenRecord?: OpenRecord;
  tableId: string;
}) {
  const layoutsQuery = useQuery(basesStore.listLayoutsQueryOptions({ datasetId: tableId }));
  if (layoutsQuery.data === undefined) {
    return layoutsQuery.isError ? (
      <p className="p-6 text-sm text-destructive">The layouts couldn't be loaded.</p>
    ) : (
      <p className="p-6 text-sm text-muted-foreground">Loading…</p>
    );
  }
  const layout = layoutsQuery.data.find((candidate) => candidate.id === layoutId) ?? null;
  return (
    <TableView
      key={layout === null ? "default" : layout.id}
      layout={layout}
      layouts={layoutsQuery.data}
      onLayoutChange={onLayoutChange ?? (() => undefined)}
      onOpenRecord={onOpenRecord}
      tableId={tableId}
    />
  );
}

function setter<K extends keyof LayoutConfig>(
  setView: (update: (view: LayoutConfig) => LayoutConfig) => void,
  key: K,
) {
  return (next: LayoutConfig[K] | ((current: LayoutConfig[K]) => LayoutConfig[K])) => {
    setView((view) => ({
      ...view,
      [key]:
        typeof next === "function"
          ? (next as (c: LayoutConfig[K]) => LayoutConfig[K])(view[key])
          : next,
    }));
  };
}

function TableView({
  layout,
  layouts,
  onLayoutChange,
  onOpenRecord,
  tableId,
}: {
  layout: TableLayoutRow | null;
  layouts: TableLayoutRow[];
  onLayoutChange: (layoutId: string | undefined) => void;
  onOpenRecord?: OpenRecord;
  tableId: string;
}) {
  const { access, tables } = useBaseShell();
  const table = tables.find((candidate) => candidate.id === tableId);
  const fieldsQuery = useQuery(basesStore.listFieldsQueryOptions({ datasetId: tableId }));
  const saved = useMemo(
    () => (layout === null ? EMPTY_LAYOUT : parseLayoutConfig(layout.config)),
    [layout],
  );
  const [view, setView] = useState<LayoutConfig>(saved);
  const sort = useMemo(() => effectiveSort(view), [view]);
  const filters = view.filters;
  const hidden = useMemo(() => new Set(view.hidden), [view.hidden]);
  const expanded = useMemo(() => new Set(view.expanded), [view.expanded]);
  // stable: they only call setView
  const { setExpanded, setFilters, setHidden, setSort } = useMemo(
    () => ({
      setExpanded: (update: (current: Set<string>) => Set<string>) => {
        setView((current) => ({ ...current, expanded: [...update(new Set(current.expanded))] }));
      },
      setFilters: setter(setView, "filters"),
      setHidden: (update: (current: Set<string>) => Set<string>) => {
        setView((current) => ({ ...current, hidden: [...update(new Set(current.hidden))] }));
      },
      setSort: setter(setView, "sort"),
    }),
    [],
  );
  const [reload, setReload] = useState(0);
  const [dialog, setDialog] = useState<GridDialog | null>(null);
  const { busy, run } = useSchemaWrite();
  const queryClient = useQueryClient();
  const confirm = useConfirmCreate();

  const fields = fieldsQuery.data;
  const primaryFieldId = table === undefined ? null : table.primaryFieldId;
  const allColumns = useMemo(
    () => (fields === undefined ? [] : allColumnsOf(fields, primaryFieldId)),
    [fields, primaryFieldId],
  );
  const columns = useMemo(
    () => (fields === undefined ? [] : gridColumnsOf({ expanded, fields, hidden, primaryFieldId })),
    [expanded, fields, hidden, primaryFieldId],
  );
  const pageKey = useMemo(
    () => [
      "bases",
      "gridPage",
      tableId,
      sort,
      filters,
      reload,
      fields === undefined ? "" : schemaKey(fields),
    ],
    [fields, filters, reload, sort, tableId],
  );
  const pageQuery = useQuery({
    enabled: fields !== undefined,
    gcTime: 0,
    queryFn: async () => await basesStore.fetchRowsPage({ datasetId: tableId, filters, sort }),
    queryKey: pageKey,
    staleTime: Infinity,
  });

  const onError = useCallback(
    (error: unknown) => {
      toast.error(`${messageOf(error)} The table was reloaded.`);
      setReload((count) => count + 1);
      void queryClient.invalidateQueries({ queryKey: ["bases", "fields", { datasetId: tableId }] });
    },
    [queryClient, tableId],
  );

  const actions = useMemo<ColumnActions>(
    () => ({
      onChangeType: (column) => {
        setDialog({ column, kind: "retype" });
      },
      onDelete: (column) => {
        setDialog({ column, kind: "delete" });
      },
      onFilter: (column) => {
        setDialog({ column, kind: "filter" });
      },
      onHide: (column) => {
        setHidden((current) => new Set([...current, column.id]));
      },
      onInsert: (column, side) => {
        setDialog({
          kind: "add",
          parentId: column.parentId,
          position: fields === undefined ? undefined : insertPosition(fields, column, side),
          where: `${side} of ${column.label}`,
        });
      },
      onRename: (column) => {
        setDialog({ column, kind: "rename" });
      },
      onSort: (column, dir) => {
        setSort([{ dir, path: column.id }]);
      },
      onToggleExpand: (path) => {
        setExpanded((current) => toggled(current, path));
      },
    }),
    [fields, setExpanded, setHidden, setSort],
  );
  const onExpand = useCallback(
    (path: string) => {
      setExpanded((current) => toggled(current, path));
    },
    [setExpanded],
  );
  const onAddField = useCallback(() => {
    setDialog({ kind: "add", parentId: null, position: undefined, where: "at the end" });
  }, []);

  if (table === undefined) {
    return (
      <p className="p-6 text-sm text-muted-foreground">
        This table isn't in this base. It may have been deleted.
      </p>
    );
  }
  const kind = layout === null ? "grid" : layout.kind;
  if (fieldsQuery.isError || pageQuery.isError) {
    return <p className="p-6 text-sm text-destructive">The rows couldn't be loaded.</p>;
  }
  if (fields === undefined || pageQuery.data === undefined) {
    return <p className="p-6 text-sm text-muted-foreground">Loading rows…</p>;
  }

  const close = (open: boolean) => {
    if (!open) {
      setDialog(null);
    }
  };
  const records = pageQuery.data.rows;
  const columnValues = (column: GridColumn) =>
    records.map((record) => valueAt(record.data, column.path));

  return (
    <OpenRecordContext value={onOpenRecord ?? null}>
      <div className="flex h-full min-h-0 flex-col gap-2 p-4" data-testid="table-grid">
        <LayoutBar
          active={layout}
          canShare={access.canEditSchema}
          canSave={access.canEditData}
          fields={fields}
          layouts={layouts}
          onSelect={onLayoutChange}
          onSetView={setView}
          saved={saved}
          tableId={tableId}
          view={view}
        />
        {kind === "gallery" || kind === "kanban" ? (
          <CardLayout
            canEditData={access.canEditData}
            fields={fields}
            filters={filters}
            kind={kind}
            onOpenRecord={onOpenRecord}
            primaryFieldId={primaryFieldId}
            sort={sort}
            tableId={tableId}
            view={view}
          />
        ) : null}
        <div className={kind === "grid" ? "flex min-h-0 flex-1 flex-col" : "hidden"}>
          <BaseGrid
            actions={actions}
            allColumns={allColumns}
            canEditData={access.canEditData}
            canEditSchema={access.canEditSchema}
            columns={columns}
            confirmCreate={confirm.ask}
            datasetId={tableId}
            filters={filters}
            firstPage={pageQuery.data}
            key={`${JSON.stringify(pageKey)}-${String(pageQuery.dataUpdatedAt)}`}
            onAddField={onAddField}
            onError={onError}
            onExpand={onExpand}
            sort={sort}
            toolbar={
              <ViewChips
                columns={allColumns}
                filters={filters}
                hidden={hidden}
                onClearSort={() => {
                  setSort([]);
                }}
                onRemoveFilter={(index) => {
                  setFilters((current) => current.filter((_, at) => at !== index));
                }}
                onShow={(id) => {
                  setHidden((current) => (id === null ? new Set() : toggled(current, id)));
                }}
                sort={sort}
              />
            }
            onWidthsChange={(widths) => {
              setView((current) => ({ ...current, widths }));
            }}
            widths={view.widths}
          />
        </div>
        <GridDialogs
          busy={busy}
          dialog={dialog}
          fields={fields}
          onClose={close}
          onFilter={(filter) => {
            setFilters((current) => [...current, filter]);
            setDialog(null);
          }}
          run={run}
          setDialog={setDialog}
          table={table}
          tables={tables}
          values={columnValues}
        />
        <CreateMissingDialog state={confirm} tables={tables} />
      </div>
    </OpenRecordContext>
  );
}

function GridDialogs({
  busy,
  dialog,
  fields,
  onClose,
  onFilter,
  run,
  setDialog,
  table,
  tables,
  values,
}: {
  busy: boolean;
  dialog: GridDialog | null;
  fields: readonly FieldDef[];
  onClose: (open: boolean) => void;
  onFilter: (filter: RowFilter) => void;
  run: (write: () => Promise<unknown>, done: string) => Promise<boolean>;
  setDialog: (dialog: GridDialog | null) => void;
  table: BaseTableRow;
  tables: readonly BaseTableRow[];
  values: (column: GridColumn) => (JsonValue | undefined)[];
}) {
  const tableId = table.id;
  const finish = (ok: boolean) => {
    if (ok) {
      setDialog(null);
    }
  };
  if (dialog === null) {
    return null;
  }
  switch (dialog.kind) {
    case "add": {
      return (
        <AddFieldDialog
          busy={busy}
          fields={fields}
          onOpenChange={onClose}
          onSubmit={({ config, name, type }: NewField) => {
            void run(
              async () =>
                await basesStore.addField({
                  config,
                  datasetId: tableId,
                  name,
                  parentId: dialog.parentId,
                  position: dialog.position,
                  type,
                }),
              `Added ${name}.`,
            ).then(finish);
          }}
          table={table}
          tables={tables}
          where={dialog.where}
        />
      );
    }
    case "rename": {
      return (
        <NameDialog
          busy={busy}
          description="Renaming changes the display name only; the stored key stays the same."
          initial={dialog.column.field.name}
          missingMessage="Give the field a name."
          onOpenChange={onClose}
          onSubmit={(name) => {
            void run(
              async () =>
                await basesStore.renameField({ fieldId: dialog.column.field.id ?? "", name }),
              "Field renamed.",
            ).then(finish);
          }}
          submitLabel="Rename"
          title="Rename field"
        />
      );
    }
    case "retype": {
      return (
        <ChangeTypeDialog
          busy={busy}
          column={dialog.column}
          onOpenChange={onClose}
          onSubmit={(type) => {
            void run(
              async () =>
                await basesStore.changeFieldType({ fieldId: dialog.column.field.id ?? "", type }),
              "Field type changed.",
            ).then(finish);
          }}
          values={values(dialog.column)}
        />
      );
    }
    case "delete": {
      return (
        <DeleteFieldDialog
          busy={busy}
          column={dialog.column}
          onConfirm={() => {
            void run(
              async () => await basesStore.deleteField({ fieldId: dialog.column.field.id ?? "" }),
              "Field deleted.",
            ).then(finish);
          }}
          onOpenChange={onClose}
        />
      );
    }
    default: {
      return <FilterDialog column={dialog.column} onOpenChange={onClose} onSubmit={onFilter} />;
    }
  }
}
