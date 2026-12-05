---
name: bases-phase8-lessons
description: "#379 Bases phase 8 (layouts, no migration) — table_layouts + its RLS were already right (0040); the table page keys its view on the layout id so switching layouts re-seeds state; grid widths are controlled niko columnSizing; table_rows(p_layout) already honours a layout's filters/sort"
metadata:
  type: project
---

2026-12-05, #379 (Bases phase 8, branch `claude/bases-08-layouts`, no migration).

- `table_layouts` (0040) already had shared (owner_id null, manager+) vs
  personal (owner_id = me, contributor+) RLS, `kind` grid/gallery/kanban/map
  and `table_rows(p_layout)` reading `config.filters` / `config.sort` — the
  config keys stay snake_case and `table_rows`-shaped (`lib/layout-config.ts`
  parses defensively; junk entries are dropped).
- `TableGrid` = loader (layouts query) + `TableView` keyed on the layout id:
  switching `?layout=` remounts and re-seeds the view from the saved config;
  "Save changes" / "Discard" compare the live view to the saved one.
- Grid widths: `DataTableRoot` takes controlled `state.columnSizing` +
  `onColumnSizingChange` (resize mode `onEnd`, so one update per drag).
- Grouping in the grid is sort-by-group-first (no group headers yet);
  gallery/kanban load the first 500 rows of the same sort/filters; kanban
  drop writes one `apply_row_changes` update.
- Setters handed to memoised column actions must be stable (`useMemo` over
  `setView`) or the exhaustive-deps lint fails.

Related: [[bases-phase6-lessons]], [[bases-phase7-lessons]].
