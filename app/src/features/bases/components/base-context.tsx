import { createContext, useContext } from "react";

import type { BaseRow, BaseTableRow } from "@/lib/store/bases";

import type { BaseAccess } from "../lib/base-access";

/** What the base shell shares with the table pages under it. */
export interface BaseShellValue {
  access: BaseAccess;
  base: BaseRow;
  /** Every table of the base, junctions included, in tab order. */
  tables: BaseTableRow[];
  projectId: string;
  /** Refetch the base's reads after a write. */
  refresh: () => void;
  /** The signed-in user ("" while signed out). */
  userId: string;
}

export const BaseShellContext = createContext<BaseShellValue | null>(null);

/** The base shell's shared state; table pages only render inside it. */
export function useBaseShell(): BaseShellValue {
  const value = useContext(BaseShellContext);
  if (value === null) {
    throw new Error("useBaseShell must be used inside the base shell.");
  }
  return value;
}
