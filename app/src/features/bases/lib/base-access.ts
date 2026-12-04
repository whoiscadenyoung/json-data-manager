import {
  canEditBaseData,
  canEditBaseSchema,
  canManageBase,
  type BaseTableRow,
} from "@/lib/store/bases";
import type { ProjectRole } from "@/lib/store/project-members";

/**
 * What the caller may do in one base (design §9), from the effective role
 * (`base_role` = max(project role, base role)). The UI hides what a role
 * cannot do; RLS and the RPCs enforce it.
 */
export interface BaseAccess {
  role: ProjectRole | null;
  /** Rows, cells, links — contributor+. */
  canEditData: boolean;
  /** Tables, fields, shared layouts, base settings — manager+. */
  canEditSchema: boolean;
  /** Members, deleting the base — owner. */
  canManage: boolean;
}

export function baseAccess(role: ProjectRole | null | undefined): BaseAccess {
  return {
    canEditData: canEditBaseData(role),
    canEditSchema: canEditBaseSchema(role),
    canManage: canManageBase(role),
    role: role ?? null,
  };
}

/** Why a schema action is unavailable (the disabled-control tooltip). */
export const SCHEMA_REASON = "Only base managers and owners can change tables and fields.";

/**
 * The tabs the tab bar shows: junction tables (§3.1 — a UI hint) are hidden
 * unless `showHidden`, except the one being viewed (a direct link to a
 * junction still gets its tab).
 */
export function visibleTables(
  tables: readonly BaseTableRow[],
  showHidden: boolean,
  activeId: string | undefined,
): BaseTableRow[] {
  if (showHidden) {
    return [...tables];
  }
  return tables.filter((table) => !table.isJunction || table.id === activeId);
}

/** How many tables the tab bar hides by default. */
export function hiddenTableCount(tables: readonly BaseTableRow[]): number {
  return tables.filter((table) => table.isJunction).length;
}

/** The table a base opens on: the first non-junction table, else the first table. */
export function landingTableId(tables: readonly BaseTableRow[]): string | undefined {
  const visible = tables.find((table) => !table.isJunction);
  if (visible !== undefined) {
    return visible.id;
  }
  const [first] = tables;
  return first === undefined ? undefined : first.id;
}

/** The table to open after deleting `removedId`: its left neighbour, else the landing table of what remains. */
export function tableAfterRemoval(
  tables: readonly BaseTableRow[],
  removedId: string,
): string | undefined {
  const index = tables.findIndex((table) => table.id === removedId),
    rest = tables.filter((table) => table.id !== removedId);
  if (index > 0) {
    const left = tables[index - 1];
    if (left !== undefined && !left.isJunction) {
      return left.id;
    }
  }
  return landingTableId(rest);
}
