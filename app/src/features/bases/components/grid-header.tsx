import { Button } from "@caden/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@caden/ui/components/dropdown-menu";
import {
  ArrowDown,
  ArrowDownAZ,
  ArrowLeftToLine,
  ArrowRightToLine,
  ArrowUp,
  ArrowUpAZ,
  ChevronDown,
  EyeOff,
  Filter,
  Minimize2,
  Pencil,
  Shapes,
  Trash2,
  UnfoldHorizontal,
} from "lucide-react";

import type { RowSort } from "@/lib/store/bases";

import { changeTypeTargets, type GridColumn } from "../lib/grid-model";

/** What a column header's menu can do (the grid page owns the dialogs and state). */
export interface ColumnActions {
  onSort: (column: GridColumn, dir: "asc" | "desc") => void;
  onFilter: (column: GridColumn) => void;
  onHide: (column: GridColumn) => void;
  onToggleExpand: (path: string) => void;
  onRename: (column: GridColumn) => void;
  onChangeType: (column: GridColumn) => void;
  onInsert: (column: GridColumn, side: "left" | "right") => void;
  onDelete: (column: GridColumn) => void;
}

function SchemaItems({ actions, column }: { actions: ColumnActions; column: GridColumn }) {
  const retypable = changeTypeTargets(column.field.type).length > 0;
  return (
    <>
      <DropdownMenuSeparator />
      <DropdownMenuGroup>
        <DropdownMenuLabel>Field</DropdownMenuLabel>
        <DropdownMenuItem
          onClick={() => {
            actions.onRename(column);
          }}
        >
          <Pencil className="mr-2 size-4" />
          Rename
        </DropdownMenuItem>
        <DropdownMenuItem
          disabled={!retypable}
          onClick={() => {
            actions.onChangeType(column);
          }}
        >
          <Shapes className="mr-2 size-4" />
          Change type…
        </DropdownMenuItem>
        <DropdownMenuItem
          onClick={() => {
            actions.onInsert(column, "left");
          }}
        >
          <ArrowLeftToLine className="mr-2 size-4" />
          Insert left
        </DropdownMenuItem>
        <DropdownMenuItem
          onClick={() => {
            actions.onInsert(column, "right");
          }}
        >
          <ArrowRightToLine className="mr-2 size-4" />
          Insert right
        </DropdownMenuItem>
        <DropdownMenuItem
          onClick={() => {
            actions.onDelete(column);
          }}
          variant="destructive"
        >
          <Trash2 className="mr-2 size-4" />
          Delete field
        </DropdownMenuItem>
      </DropdownMenuGroup>
    </>
  );
}

function ExpandItem({ actions, column }: { actions: ColumnActions; column: GridColumn }) {
  if (column.expandable) {
    return (
      <DropdownMenuItem
        onClick={() => {
          actions.onToggleExpand(column.id);
        }}
      >
        <UnfoldHorizontal className="mr-2 size-4" />
        Expand into columns
      </DropdownMenuItem>
    );
  }
  if (column.parentPath === null) {
    return null;
  }
  const parent = column.parentPath;
  return (
    <DropdownMenuItem
      onClick={() => {
        actions.onToggleExpand(parent);
      }}
    >
      <Minimize2 className="mr-2 size-4" />
      Collapse to one column
    </DropdownMenuItem>
  );
}

function SortIcon({ dir }: { dir: RowSort["dir"] | null }) {
  if (dir === null) {
    return null;
  }
  return dir === "asc" ? (
    <ArrowUp aria-label="Sorted ascending" className="size-3.5 shrink-0" />
  ) : (
    <ArrowDown aria-label="Sorted descending" className="size-3.5 shrink-0" />
  );
}

/** A grid column header: the field name, its sort state, and the column menu. */
export function GridColumnHeader({
  actions,
  canEditSchema,
  column,
  sortDir,
}: {
  actions: ColumnActions;
  canEditSchema: boolean;
  column: GridColumn;
  sortDir: RowSort["dir"] | null;
}) {
  return (
    <div className="flex h-full min-w-0 items-center gap-1">
      <span className="min-w-0 flex-1 truncate" title={column.label}>
        {column.label}
      </span>
      <SortIcon dir={sortDir} />
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              aria-label={`Column options for ${column.label}`}
              className="size-6 shrink-0"
              size="icon"
              type="button"
              variant="ghost"
            >
              <ChevronDown className="size-3.5" />
            </Button>
          }
        />
        <DropdownMenuContent align="start" className="w-56">
          <DropdownMenuGroup>
            <DropdownMenuItem
              onClick={() => {
                actions.onSort(column, "asc");
              }}
            >
              <ArrowUpAZ className="mr-2 size-4" />
              Sort ascending
            </DropdownMenuItem>
            <DropdownMenuItem
              onClick={() => {
                actions.onSort(column, "desc");
              }}
            >
              <ArrowDownAZ className="mr-2 size-4" />
              Sort descending
            </DropdownMenuItem>
            <DropdownMenuItem
              onClick={() => {
                actions.onFilter(column);
              }}
            >
              <Filter className="mr-2 size-4" />
              Filter…
            </DropdownMenuItem>
            <DropdownMenuItem
              onClick={() => {
                actions.onHide(column);
              }}
            >
              <EyeOff className="mr-2 size-4" />
              Hide
            </DropdownMenuItem>
            <ExpandItem actions={actions} column={column} />
          </DropdownMenuGroup>
          {canEditSchema ? <SchemaItems actions={actions} column={column} /> : null}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
