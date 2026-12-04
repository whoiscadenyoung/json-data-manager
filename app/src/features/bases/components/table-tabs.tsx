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
import { Link } from "@tanstack/react-router";
import {
  ChevronDown,
  Eye,
  EyeOff,
  FileUp,
  LayoutTemplate,
  Link2,
  Pencil,
  Plus,
  Table2,
  Trash2,
} from "lucide-react";

import type { BaseTableRow } from "@/lib/store/bases";

import { hiddenTableCount, visibleTables, type BaseAccess } from "../lib/base-access";

/** The table menu's actions (schema: manager+). */
export interface TableTabActions {
  onAddBlank: () => void;
  onDelete: (table: BaseTableRow) => void;
  onRename: (table: BaseTableRow) => void;
  onToggleJunction: (table: BaseTableRow) => void;
}

/** One tab's schema menu: rename, junction flag, delete. */
function TableMenu({ actions, table }: { actions: TableTabActions; table: BaseTableRow }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            aria-label={`Table options for ${table.title}`}
            className="size-6"
            size="icon"
            type="button"
            variant="ghost"
          >
            <ChevronDown className="size-3.5" />
          </Button>
        }
      />
      <DropdownMenuContent align="start" className="w-56">
        <DropdownMenuItem
          onClick={() => {
            actions.onRename(table);
          }}
        >
          <Pencil className="mr-2 size-4" />
          Rename table
        </DropdownMenuItem>
        <DropdownMenuItem
          onClick={() => {
            actions.onToggleJunction(table);
          }}
        >
          <Link2 className="mr-2 size-4" />
          {table.isJunction ? "Show in the tab bar" : "Mark as junction (hide)"}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          onClick={() => {
            actions.onDelete(table);
          }}
          variant="destructive"
        >
          <Trash2 className="mr-2 size-4" />
          Delete table
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** "+ Add table": blank now; from import (phase 7) and from template (phase 11) are listed but not yet available. */
function AddTableMenu({ onAddBlank }: { onAddBlank: () => void }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button className="h-8" size="sm" type="button" variant="ghost">
            <Plus className="mr-1 size-3.5" />
            Add table
          </Button>
        }
      />
      <DropdownMenuContent align="start" className="w-60">
        <DropdownMenuGroup>
          <DropdownMenuLabel>New table</DropdownMenuLabel>
          <DropdownMenuItem onClick={onAddBlank}>
            <Table2 className="mr-2 size-4" />
            Blank table
          </DropdownMenuItem>
          <DropdownMenuItem disabled>
            <FileUp className="mr-2 size-4" />
            From import
            <span className="ml-auto text-xs text-muted-foreground">coming soon</span>
          </DropdownMenuItem>
          <DropdownMenuItem disabled>
            <LayoutTemplate className="mr-2 size-4" />
            From template
            <span className="ml-auto text-xs text-muted-foreground">coming soon</span>
          </DropdownMenuItem>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * The base's table tabs (Airtable-style, §5): one link per table, the
 * schema menu and "Add table" only for managers and owners. Junction tables
 * are hidden unless "Show hidden tables" is on.
 */
export function TableTabs({
  access,
  actions,
  activeId,
  baseId,
  onToggleHidden,
  projectId,
  showHidden,
  tables,
}: {
  access: BaseAccess;
  actions: TableTabActions;
  activeId: string | undefined;
  baseId: string;
  onToggleHidden: () => void;
  projectId: string;
  showHidden: boolean;
  tables: readonly BaseTableRow[];
}) {
  const shown = visibleTables(tables, showHidden, activeId),
    hidden = hiddenTableCount(tables);
  return (
    <nav aria-label="Tables" className="flex items-center gap-1 overflow-x-auto border-b px-2">
      <ul className="flex items-center gap-0.5">
        {shown.map((table) => {
          const active = table.id === activeId;
          return (
            <li
              className={`flex items-center gap-0.5 border-b-2 py-1 ${
                active ? "border-primary" : "border-transparent"
              }`}
              key={table.id}
            >
              <Link
                aria-current={active ? "page" : undefined}
                className={`flex h-8 items-center gap-1.5 rounded-md px-2.5 text-sm whitespace-nowrap hover:bg-muted ${
                  active ? "font-medium text-foreground" : "text-muted-foreground"
                }`}
                params={{ baseId, projectId, tableId: table.id }}
                to="/projects/$projectId/bases/$baseId/$tableId"
              >
                {table.isJunction ? <Link2 className="size-3.5" /> : null}
                {table.title}
              </Link>
              {access.canEditSchema && active ? (
                <TableMenu actions={actions} table={table} />
              ) : null}
            </li>
          );
        })}
      </ul>
      {access.canEditSchema ? <AddTableMenu onAddBlank={actions.onAddBlank} /> : null}
      {hidden > 0 ? (
        <Button
          className="ml-auto h-8 shrink-0"
          onClick={onToggleHidden}
          size="sm"
          type="button"
          variant="ghost"
        >
          {showHidden ? <EyeOff className="mr-1 size-3.5" /> : <Eye className="mr-1 size-3.5" />}
          {showHidden ? "Hide junction tables" : `Show hidden tables (${hidden})`}
        </Button>
      ) : null}
    </nav>
  );
}
