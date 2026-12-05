// Public API of the bases feature (ADR 0014). Code outside `features/bases/`
// imports from here, never from its subfolders.
export { BaseShell } from "./components/base-shell";
export { BaseLanding } from "./components/base-landing";
export { TableGrid } from "./components/table-grid";
export { BaseCards, ProjectBases } from "./components/project-bases";
export { useBaseShell, type BaseShellValue } from "./components/base-context";
export {
  baseAccess,
  hiddenTableCount,
  landingTableId,
  visibleTables,
  type BaseAccess,
} from "./lib/base-access";
export { RecordPanel, RecordPeekSheet } from "./components/record/record-panel";
export type { OpenRecord } from "./components/link-cell";
export { MarkdownView } from "./components/rich-text/markdown-view";
export { BaseTableGate } from "./components/base-table-gate";
