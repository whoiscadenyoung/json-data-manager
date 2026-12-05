import { fieldStorage, formatValue, type FieldDef, type JsonValue } from "@caden/data-core/fields";
import { Badge } from "@caden/ui/components/badge";
import { cn } from "@caden/ui/lib/utils";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type DragEvent } from "react";
import { toast } from "sonner";

import * as basesStore from "@/lib/store/bases";
import type { RowFilter, RowSort, TableRow } from "@/lib/store/bases";

import { orderedTopFields, selectOptions, valueAt } from "../../lib/grid-model";
import { kanbanColumns, type LayoutConfig } from "../../lib/layout-config";
import type { OpenRecord } from "../link-cell";

const CARD_FIELDS = 4;
const LIMIT = 500;

function display(field: FieldDef, row: TableRow): string | null {
  let value: JsonValue | undefined;
  if (field.type === "link") {
    const links = row.links[field.id ?? ""] ?? [];
    return links.length === 0 ? null : links.map((link) => link.label ?? "Untitled").join(", ");
  }
  if (fieldStorage(field.type) === "computed") {
    value = row.computed[field.id ?? ""];
  } else {
    value = valueAt(row.data, [field.key]);
  }
  if (
    value === undefined ||
    value === null ||
    value === "" ||
    (Array.isArray(value) && value.length === 0)
  ) {
    return null;
  }
  return formatValue(field, value);
}

function Card({
  cover,
  draggable,
  fields,
  onDragStart,
  onOpen,
  primary,
  row,
}: {
  cover: FieldDef | undefined;
  draggable: boolean;
  fields: readonly FieldDef[];
  onDragStart?: (event: DragEvent) => void;
  onOpen: () => void;
  primary: FieldDef | undefined;
  row: TableRow;
}) {
  const title = primary === undefined ? null : display(primary, row);
  const image = cover === undefined ? null : valueAt(row.data, [cover.key]);
  return (
    <button
      className="flex w-full flex-col overflow-hidden rounded-lg border bg-card text-left shadow-xs transition hover:shadow-md"
      data-testid="layout-card"
      draggable={draggable}
      onClick={onOpen}
      onDragStart={onDragStart}
      type="button"
    >
      {typeof image === "string" && image !== "" ? (
        <img alt="" className="h-32 w-full object-cover" loading="lazy" src={image} />
      ) : null}
      <div className="flex flex-col gap-1.5 p-3">
        <p className="truncate font-medium">{title ?? "Untitled"}</p>
        {fields.map((field) => {
          const text = display(field, row);
          return text === null ? null : (
            <p className="truncate text-xs" key={field.key}>
              <span className="text-muted-foreground">{field.name}: </span>
              {text}
            </p>
          );
        })}
      </div>
    </button>
  );
}

/**
 * Gallery and kanban layouts (design §5): the table's rows (same sort and
 * filters as the grid, up to 500) as cards; a kanban stacks them by a single
 * select's options, and dragging a card to another column writes the value
 * (one `apply_row_changes` batch).
 */
export function CardLayout({
  canEditData,
  fields,
  filters,
  kind,
  onOpenRecord,
  primaryFieldId,
  sort,
  tableId,
  view,
}: {
  canEditData: boolean;
  fields: readonly FieldDef[] | undefined;
  filters: readonly RowFilter[];
  kind: "gallery" | "kanban";
  onOpenRecord?: OpenRecord;
  primaryFieldId: string | null;
  sort: readonly RowSort[];
  tableId: string;
  view: LayoutConfig;
}) {
  const queryClient = useQueryClient();
  const [dragging, setDragging] = useState<string | null>(null);
  const key = ["bases", "cards", tableId, sort, filters] as const;
  const rows = useQuery({
    queryFn: async () =>
      await basesStore.fetchRowsPage({ datasetId: tableId, filters, limit: LIMIT, sort }),
    queryKey: key,
  });
  if (fields === undefined || rows.data === undefined) {
    return <p className="p-6 text-sm text-muted-foreground">Loading cards…</p>;
  }
  const ordered = orderedTopFields(fields, primaryFieldId);
  const primary = ordered.find((field) => field.id === primaryFieldId);
  const shown = ordered
    .filter(
      (field) =>
        field.id !== primaryFieldId &&
        !view.hidden.includes(field.key) &&
        field.key !== view.stackBy,
    )
    .filter(
      (field) => field.type !== "rich_text" && field.type !== "object" && field.type !== "list",
    )
    .slice(0, CARD_FIELDS);
  const cover = ordered.find((field) => field.key === view.cover);
  const open = (row: TableRow) => {
    if (onOpenRecord !== undefined) {
      onOpenRecord({ recordId: row.id, tableId });
    }
  };
  const more = rows.data.has_more ? (
    <p className="text-xs text-muted-foreground">
      Showing the first {LIMIT} rows; filter to narrow down.
    </p>
  ) : null;

  if (kind === "gallery") {
    return (
      <div className="min-h-0 flex-1 overflow-y-auto" data-testid="gallery-layout">
        <div className="grid grid-cols-[repeat(auto-fill,minmax(14rem,1fr))] gap-3">
          {rows.data.rows.map((row) => (
            <Card
              cover={cover}
              draggable={false}
              fields={shown}
              key={row.id}
              onOpen={() => {
                open(row);
              }}
              primary={primary}
              row={row}
            />
          ))}
        </div>
        {more}
      </div>
    );
  }

  const stack = ordered.find(
    (field) => field.key === view.stackBy && field.type === "single_select",
  );
  if (stack === undefined) {
    return (
      <p className="p-6 text-sm text-muted-foreground">
        Choose a single-select field to stack the cards by (Stack by, above).
      </p>
    );
  }
  const columns = kanbanColumns(selectOptions(stack));
  const move = async (rowId: string, value: string | null) => {
    try {
      await basesStore.applyRowChanges({
        changes: {
          creates: [],
          deletes: [],
          links: [],
          updates: [{ entry: rowId, path: [stack.key], value }],
        },
        datasetId: tableId,
      });
      await queryClient.invalidateQueries({ queryKey: ["bases", "cards", tableId] });
      void queryClient.invalidateQueries({ queryKey: ["bases", "gridPage"] });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "The card wasn't moved.");
    }
  };
  return (
    <div className="flex min-h-0 flex-1 gap-3 overflow-x-auto pb-2" data-testid="kanban-layout">
      {columns.map((column) => {
        const cards = rows.data.rows.filter((row) => {
          const value = valueAt(row.data, [stack.key]);
          return column.value === null
            ? typeof value !== "string" || value === ""
            : value === column.value;
        });
        return (
          // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- a drop target; cards stay keyboard-openable, moving is also possible from the grid/peek
          <section
            aria-label={column.label}
            className={cn(
              "flex w-64 shrink-0 flex-col gap-2 rounded-lg bg-muted/50 p-2",
              dragging !== null && "outline-1 outline-dashed outline-border",
            )}
            data-testid="kanban-column"
            key={column.id}
            onDragOver={(event) => {
              if (canEditData) event.preventDefault();
            }}
            onDrop={(event) => {
              event.preventDefault();
              const rowId = event.dataTransfer.getData("text/x-row-id");
              setDragging(null);
              if (rowId !== "") void move(rowId, column.value);
            }}
          >
            <div className="flex items-center justify-between px-1">
              <span className="text-sm font-medium">{column.label}</span>
              <Badge variant="secondary">{cards.length}</Badge>
            </div>
            <div className="flex min-h-12 flex-col gap-2 overflow-y-auto">
              {cards.map((row) => (
                <Card
                  cover={undefined}
                  draggable={canEditData}
                  fields={shown}
                  key={row.id}
                  onDragStart={(event) => {
                    event.dataTransfer.setData("text/x-row-id", row.id);
                    event.dataTransfer.effectAllowed = "move";
                    setDragging(row.id);
                  }}
                  onOpen={() => {
                    open(row);
                  }}
                  primary={primary}
                  row={row}
                />
              ))}
            </div>
          </section>
        );
      })}
      {more}
    </div>
  );
}
