---
name: bases-phase5-lessons
description: "#376 Bases phase 5 (record peek, rich text, nested fields) — peek = ?peek/&peekTable on the table route + `$tableId_.$recordId` un-nested full page, Tiptap/markdown are client-only lazy imports, List sub-grids reuse the grid engine with whole-list writes, junction sub-grids prefill the hidden back-link, legacy dataset URLs redirect base tables, settle updates must keep row identity"
metadata:
  type: project
---

2026-12-05, #376 (Bases phase 5, branch `claude/bases-05-peek`, no migration).

- **Peek routing.** The side sheet is search state on the table route
  (`?peek=<record>&peekTable=<table>`; `peekTable` only when a chip opened a
  record of another table). The full page is
  `routes/…/bases/$baseId/$tableId_.$recordId.tsx`: the trailing `_`
  un-nests it from the table route (so `$tableId.tsx` needs no `<Outlet/>`)
  while it stays under the base shell layout. The dev server regenerated
  `routeTree.gen.ts` with the Start Register block intact.
- **Tiptap v3 + `@tiptap/markdown` (pinned 3.34.0) and react-markdown stay
  client-only**: `rich-text-editor.tsx` is a `lazy()` + `useIsClient`
  wrapper (the CodeMirror SSR rule); `useEditor({ immediatelyRender: false,
contentType: "markdown" })`, `editor.getMarkdown()`. StarterKit v3 already
  carries Link (configure it via `StarterKit.configure({ link })`). The
  editor content needs the same typography classes as the read-only view
  (`MARKDOWN_TYPOGRAPHY`) — without them lists/headings render unstyled.
- **List sub-grids reuse the phase 3 engine**: items ⇄ rows in
  `lib/list-items.ts` (Object item children = columns, scalars under a
  pseudo `value` column), each commit writes the whole list once via
  `set_cell` on the list path. Pure helpers live in `lib/` because any test
  importing a component that reaches `@/lib/store` needs `vi.mock("#/env")`.
- **Junction sub-grids** are a `BaseGrid` on the junction table filtered by
  `linked_to` the parent, with the back-link column hidden and prefilled on
  new rows (`newRowCells`), so the junction link is written in the same
  batch as the new row.
- **A settle (`updateRows(…, {history:false})`) that replaces a row object
  resets an open cell editor on it.** The phase 4 post-write refresh now
  keeps row identity when no derived cell changed (`withDerivedCells`
  returns the same row) — found when typing into a just-added junction row.
- Legacy `/datasets/$id[/$entryId]` and project dataset routes wrap their
  pages in `BaseTableGate`, which redirects base tables to the base table /
  record page, so rjsf `entry-form-panel` / `entry-details` never open a
  base table.

Related: [[bases-phase4-lessons]], [[build-and-ssr-gotchas]].
