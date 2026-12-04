// Public API of the bases feature (ADR 0014). Code outside `features/bases/`
// imports from here, never from its subfolders.
export { BaseShell } from "./components/base-shell";
export { BaseLanding } from "./components/base-landing";
export { TableBodyPreview } from "./components/table-body";
export { BaseCards, ProjectBases } from "./components/project-bases";
export { useBaseShell, type BaseShellValue } from "./components/base-context";
export {
  baseAccess,
  hiddenTableCount,
  landingTableId,
  visibleTables,
  type BaseAccess,
} from "./lib/base-access";
