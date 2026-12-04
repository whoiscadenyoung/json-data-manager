# Bases: Airtable/Notion-style relational tables

- Status: proposed, revision 3 (2026-12-04) — all open questions resolved (§11, §14)
- Scope: data model + editor rework; existing data may be reset.
- Driving example: the CAV (connected & automated vehicle) features sheet —
  OEMs, features, capabilities, models, links, crammed into one flat sheet.

## 1. Problem

Today a **dataset** is one JSON Schema + jsonb `entries` (+ optional
geometry). Cross-dataset links exist (`x-reference` string ids,
`entry_references` index, catalog-level `dataset_relations`), but:

- Fields are JSON Schema properties edited as schema, not as typed columns
  a non-technical user adds from a column header.
- Editing is a modal rjsf form; the table (niko-table) is read/filter only.
- `x-reference` links are one-way, stored as ids inside the row, have no
  inverse field, and no lookups ("show the capability's Type here").
- There is no rich-text field, no per-table saved layouts, and no way to
  turn one flat sheet into linked tables.

The CAV sheet shows the cost: "GM (Chevrolet, Buick, GMC, Cadillac)" is a
manufacturer hierarchy in a string, "Equipped Models" is a list of models
grouped by brand in a string, the lateral cell holds two capabilities, and
each capability carries a feature-specific branded name and description.

## 2. Target experience

A **Base** is a sub-project: a set of related **tables** that is edited,
permissioned, versioned and published as one unit. Opening a base shows
table tabs across the top (Airtable), a grid that edits in place, and a
record **peek** (Notion side panel → full page) that shows every field,
nested objects as grouped sections, linked records as chips/sub-tables,
and long-form rich text.

CAV modelled as a base:

| Table                | Fields                                                                                                                                                                                          |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Manufacturers        | Name · Parent group (link → Manufacturers: Cadillac → GM) · Kind (single select: Group / Brand)                                                                                                 |
| Models               | Name (Escalade) · Manufacturer (link → brand) · Body style · Notes (rich text)                                                                                                                  |
| Variants             | Name (Escalade EV, Escalade ESV) · Model (link) · Powertrain (single select: ICE / Hybrid / EV)                                                                                                 |
| Trims                | Name (Premium Luxury, Sport) · Model (link) · Variant (link, optional)                                                                                                                          |
| Capabilities         | Name · Type (single select: Longitudinal / Lateral / …) · Description (rich text)                                                                                                               |
| Features             | Name · Manufacturer (link) · Hands free (checkbox) · Hands-free conditions (rich text) · Links (list of {label, url}) · Capabilities (link → Feature capabilities) · Fitments (link → Fitments) |
| Feature capabilities | Feature · Capability · Branded name ("Intelligent Cruise Control") · Description (rich text) · Capability type (lookup)                                                                         |
| Fitments             | Feature · Model · Variant (optional) · Trims (link, many, optional) · Model years (year list) · Availability (single select: Standard / Optional / Package) · Source links                      |

Naming: "parent model" splits into **Model → Variant → Trim**. A model is
the nameplate (Escalade), a variant is a distinct product of that
nameplate (Escalade EV / ESV — different powertrain or body, often its own
spec sheet), a trim is a package level that applies to a model or variant.

**Fitments** is the feature × vehicle junction the sheet's "Equipped
Models" column was trying to be. Model years are a **year list** field
(stored `[2023, 2024, 2025]`, entered as a range with exceptions, shown
compressed as "2023–2025"), so gaps and discontinued years are exact.
Both junctions render as inline sub-grids in the Feature's peek, so users
never feel they are editing a junction table.

Rollups then answer questions the sheet can't: "Brands with a hands-free
feature in MY2025", "Variants per capability type", "Groups by number of
lateral capabilities".

## 3. Data model

Keep what already works (datasets as the unit maps, views, versions,
exports and RLS hang off; jsonb entries; geometries; PostGIS). Replace
schema-as-document with a typed **field tree** that is a superset of what
we need from JSON Schema and round-trips through it. Reset all data.

### 3.1 Tables

```
bases           id, project_id, name, icon, description, lifecycle,
                created_by, …            (the sub-project)
base_members    base_id, user_id, role   (optional per-base override, §9)
datasets        + base_id, + primary_field_id  (every dataset is a table;
                a standalone import is a one-table base)
fields          id, dataset_id, parent_field_id (null = top level),
                key (immutable slug = the jsonb key), name (display),
                type, config jsonb, position, required, description,
                schema_extras jsonb (unmodelled JSON Schema keywords)
entries         unchanged shape: data jsonb keyed by field keys,
                nested objects nested as in JSON
record_links    id, field_id, from_entry, to_entry, position
                unique(field_id, from_entry, to_entry)
table_layouts   id, dataset_id, name, kind ('grid'|'gallery'|'map'|'kanban'),
                config jsonb (visible fields, widths, sort, filter, group)
change_log      §8
base_versions   §8
```

Decisions:

- **`fields` is the source of truth; JSON Schema is compiled from it** and
  can be compiled into it (§4). AJV validation, rjsf fallback and the
  views compiler consume the compiled schema; `datasets.json_schema`
  becomes a cached projection (trigger-maintained) so every existing
  schema consumer keeps working.
- **Immutable `key`, renamable `name`.** Renames never rewrite jsonb;
  keys come from the first name (`hands_free_conditions`) and are kept.
- **Nested fields are first-class.** `parent_field_id` makes the field
  list a tree: an **Object** field has child fields; a **List** field has
  one item definition (scalar, or an Object with children). Entry data
  stays plain nested JSON, so a JSON document in is the same JSON out.
- **Links leave the jsonb.** `record_links` replaces `x-reference` +
  `entry_references`. A link field has a paired **inverse field** on the
  target table (`config.inverse_field_id`); one row serves both
  directions, so they can't drift. Self-links are allowed. Links are
  top-level fields only (a nested link has no sane inverse).
- **Nested list vs linked table** is the user's call, with a conversion
  both ways: "Promote to table" turns a List-of-objects field (Links) into
  a linked table with one record per item; "Embed" does the reverse for a
  table only reached from one parent. Rule of thumb in the UI copy: nest
  what belongs only to this record, link what is shared or referenced.
- **Junctions are ordinary tables**, flagged `is_junction` only as a UI
  hint (inline under the parent, hidden from the tab bar by default).
- **Computed fields** (lookup, rollup, count) store nothing; the read RPC
  computes them in SQL.
- `dataset_relations` stays for **spatial** relations; key relations
  become link fields.

### 3.2 Field types (v1)

| Type                        | Stored as         | JSON Schema                                       | Grid editor                      |
| --------------------------- | ----------------- | ------------------------------------------------- | -------------------------------- |
| Text                        | string            | `string`                                          | inline                           |
| Long text                   | string            | `string` + `x-field: long-text`                   | expand popover                   |
| Rich text                   | Markdown string   | `string`, `contentMediaType: text/markdown`       | popover → WYSIWYG                |
| Number / Currency / Percent | number            | `number` (+ `x-format`)                           | inline                           |
| Integer / Year              | integer           | `integer`                                         | inline                           |
| Year list                   | integer[]         | `array` of `integer`, `x-field: year-list`        | range + exceptions               |
| Checkbox                    | boolean           | `boolean`                                         | toggle                           |
| Single / Multi select       | string / string[] | `enum` / `array` of `enum` (+ `x-options` colors) | chips                            |
| Date / Date-time            | ISO string        | `string`, `format: date`/`date-time`              | picker                           |
| URL / Email / Phone         | string            | `format: uri`/`email`                             | inline                           |
| Object                      | nested object     | `object` + `properties`                           | cell summary → peek section      |
| List                        | array             | `array` + `items`                                 | cell count/chips → peek sub-grid |
| Link to records             | `record_links`    | `x-link` (ids on export, §4)                      | record picker + create new       |
| Lookup / Rollup / Count     | computed          | `readOnly: true`, `x-computed`                    | read-only                        |
| Location                    | `geometries` row  | GeoJSON geometry schema                           | map picker / draw                |
| Attachment (later)          | storage paths     | `array` of `{name,path,size}`                     | uploader                         |
| Created/updated time & by   | system            | `readOnly: true`                                  | read-only                        |

The registry lives in `packages/data-core` (pure: validate, coerce,
format, to/from JSON Schema per type) with editors/renderers in
`packages/json-cms/react`, shared by grid, peek, forms, exports and import.

### 3.3 Reading and writing

One RPC `table_rows(dataset, layout|filters, sort, cursor, fields[])`
returns entries plus, per requested link field, `[{id, primary_label}]`
and resolved lookups/rollups (LATERAL joins over `record_links`, bounded
by the page). Filters/sorts accept dot paths into nested fields
(`links[].url`, `specs.range_km`) and link/lookup fields. Keyset paging +
the innermost-cut rule (0021 lessons).

Writes: `set_cell(entry, field_path, value)`, `set_links(entry, field,
to_ids[])`, and schema RPCs (`add_field`, `change_field_type`, …) — all
validate server-side and write `change_log` (§8).

## 4. JSON Schema, JSON and Excel compatibility

The field tree is designed so these hold:

- **Import a JSON Schema → fields, losslessly for what we model.**
  `object`/`properties`/`required`, `array`/`items`, `enum`, `format`,
  `minimum`/`maximum`, `pattern`, `default`, `title`/`description` map to
  types + config. Anything else (`oneOf`, `$defs`, `if/then`, custom
  keywords) is kept verbatim in `schema_extras` on the nearest field and
  re-emitted on export; such fields still validate with AJV but the grid
  edits them as raw JSON. Nothing is silently dropped.
- **Export fields → JSON Schema 2020-12**, standard keywords first, our
  semantics in `x-` keywords that other validators ignore (the existing
  `x-reference` posture). A base exports as one schema with a `$defs`
  entry per table and links as `{"$ref": "#/$defs/Models"}`-typed ids.
- **JSON data in/out.** Records export as nested JSON exactly as stored.
  Links export as ids by default, or **expanded N levels**
  (`feature.fitments[].model.name`) for the "readable document" use. A
  whole-base export `{schema, tables: {…}, links: […]}` re-imports into an
  identical base. Importing a JSON array infers fields (existing
  inference, now producing Object/List fields instead of flattening).
- **Excel/CSV in/out.** Export flattens Objects to dot-path columns
  (`specs.range_km`), Lists of scalars to joined cells, and Lists of
  objects + each table to **their own sheet** keyed by record id (so a
  base → one workbook, one sheet per table/list, round-trippable).
  Import reverses it: dot-path headers become Object fields; the
  normalizer (§7) handles the messy cases.

## 5. Editing UI

- **Base page** `/projects/$projectId/bases/$baseId/$tableId?layout=` —
  table tabs, layout switcher, "+ table" (blank, from import, from
  template), base settings (members, publish, history).
- **Grid**: vendor niko-table's editable **Data Grid** (`useDataGrid`,
  cell editors, keyboard nav, copy/paste, fill handle — not yet in
  `packages/ui/src/niko-table`). Column header menu: rename, change type
  (coercion preview), hide, sort, filter, insert, delete. Nested Objects
  can be shown as their child columns ("expand into columns") or as one
  summary cell. Bulk select/edit/delete. Schema actions hidden for
  contributors (§9).
- **Record peek** (side sheet → full page with its own URL): Notion-style
  property list; Objects as collapsible sections; Lists and junctions as
  inline sub-grids; rich text full width; record history tab (§8).
- **Layouts** per table: grid (filters/sort/group/hidden/widths), gallery,
  kanban (by single select), map. Called "layouts" — "views" already
  means saved transforms (ADR 0028).
- **Forms** (later): contributor/public entry forms generated from fields.

## 6. Rich text

Store **Markdown** (CommonMark + GFM). Portable, diffable in the change
log, exports as a plain string, indexable by full-text search. Edit with
**Tiptap v3** + `@tiptap/markdown` (WYSIWYG toolbar, "Markdown" toggle).
Render read-only in grid tooltips, peeks, map popups and app widgets.
Client-only, lazy loaded (CodeMirror SSR rule).

## 7. Import normalizer

The CAV on-ramp: import CSV/XLSX, then per column choose "keep as field",
"split into linked table" (dedupe, split on `,`/`;`/newline, "Parent
(children)" pattern for `GM (Chevrolet, Buick, …)`), "split into multiple
records", or "group into object". Preview the resulting tables and links
before commit. Pasting text into a link column matches by primary field
(offer "create missing"). Reuses the import pipeline + SheetJS loader.

## 8. Versioning, publishing and the change log

A base is **versioned and published as one unit**, because links cross
tables and a per-table freeze would publish dangling ids.

- **`change_log`** (append-only, trigger-written, security definer insert,
  never updated): `id, base_id, dataset_id, entry_id, field_id,
field_path, op (insert|update|delete|link|unlink|schema), before jsonb,
after jsonb, actor, at, batch_id`. Cell edits log **per field path**
  (diff of old vs new `data`, not whole rows); link writes log the pair;
  schema RPCs log the field definition diff. `batch_id` groups one user
  action (paste of 200 cells, an import, a type change) for display and
  for undo.
- **Surfaces:** base activity feed, per-record history in the peek,
  per-field "who changed this" on hover; filter by user/table/date.
- **Undo** = apply the inverse of a batch, logged as a new batch.
  Contributors undo their own; managers+ revert anyone's (§14).
- **`base_versions`**: publish snapshots every table's entries, fields
  and record_links at one change_log high-water mark (extends the
  existing `version_entries` frozen-row machinery to the base). Published
  maps/apps/exports pin a base version; drafts stay live. Version diff =
  the change_log between two marks.
- Retention: the log is the audit trail; keep it. Size is bounded by
  per-field diffs; bulk imports log one summary row per batch plus row
  inserts, not per-cell.

## 9. Roles

Extend ADR 0017's ladder with a data-only role, and let a base override
the project grant (bases are sub-projects):

| Role                       | Data (rows, cells, links)                  | Schema (tables, fields, types, layouts shared with all) | Publish / versions | Members |
| -------------------------- | ------------------------------------------ | ------------------------------------------------------- | ------------------ | ------- |
| Owner                      | ✓                                          | ✓                                                       | ✓                  | ✓       |
| Manager (today's "editor") | ✓                                          | ✓                                                       | ✓                  | –       |
| Contributor (new)          | ✓ within existing schema; personal layouts | –                                                       | –                  | –       |
| Viewer                     | –                                          | –                                                       | –                  | –       |

- New helpers `can_edit_base_data` (contributor+) and
  `can_edit_base_schema` (manager+); `fields`, `table_layouts` (shared),
  `bases`, `base_versions` gate on schema, `entries`/`record_links` on
  data. Select options: contributors pick existing options; adding a new
  option is a schema change (config) unless the field sets
  `config.contributors_can_add_options`.
- `base_members` grants a role on one base (e.g. a contractor contributes
  to the CAV base only); effective role = max(project role, base role).
- The role enum itself is renamed (`editor` → `manager`, `contributor`
  added) so the database and UI use the same names (§14).

## 10. Geospatial

Optional per table:

1. **Location field** — the table _is_ geospatial (existing `geometries`
   - tile archive pipeline); map layout and map layers as today.
2. **Link to a geospatial table** — e.g. Variants → Assembly plants,
   Features → States where hands-free is permitted. A map layer can be
   "Features, located via States"; the layer query joins `record_links`.
   Spatial `dataset_relations` keep working between geospatial tables.

## 11. Decisions on the open questions

1. **One model.** Every dataset has `fields`; a standalone import is a
   one-table base. Large GeoJSON imports keep the fast import path, they
   just also get a field tree. `x-reference`, `entry_references`, key
   `dataset_relations` and the rjsf entry form retire.
2. **Base = sub-project**, versioned/published as a unit (§8), with a
   field-level change log underneath everything.
3. **Fitments junction** with Model, optional Variant, optional Trims,
   year list, availability. Model → Variant → Trim replaces "parent model".
4. **No formula fields in v1.** Lookups + rollups + count cover the CAV
   needs; anything heavier is a saved transform (views, ADR 0028), which
   already compiles to Postgres and has a refresh model. Revisit a small
   safe expression language (concat, if, date math) only when a concrete
   need appears — it is the largest ongoing-maintenance item on the list.
5. **Manager vs contributor** split (§9).

## 12. Fit with existing features

| Feature                    | Change                                                                                                                          |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| Projects / catalog folders | Bases appear in the catalog and open into the base page; tables are datasets (members via `project_artifacts`)                  |
| RLS                        | `can_*_dataset` delegate to base data/schema helpers for base tables                                                            |
| Views (saved transforms)   | Compiler reads `fields` (dot paths for nested); link fields compile to joins over `record_links`; inputs can pin a base version |
| Versions / publishing      | Per-dataset tags → base versions                                                                                                |
| Maps / app builder         | Popups render rich text, objects, link chips; app widgets gain "records from base table"                                        |
| Import / export            | §4, §7                                                                                                                          |

## 13. Phases (one issue/PR each)

1. **Field model foundation** — migration reset; `bases`, `fields` (tree),
   `record_links`, `table_layouts`, `change_log`; role ladder +
   helpers; data-core type registry with JSON Schema to/from + tests
   (round-trip corpus incl. `oneOf`/`$defs`); `table_rows` / write RPCs.
2. **Base shell** — routes, table tabs, CRUD for bases/tables, members,
   catalog integration.
3. **Editable grid** — vendor niko Data Grid; scalar editors; header
   field management (schema-gated); add/delete rows; paste; Object
   expand-to-columns.
4. **Links** — link field + inverse, picker with create-new, chips,
   self-links; lookups, rollups, count.
5. **Record peek + rich text + nested** — peek/full page, Tiptap Markdown,
   Object sections, List and junction sub-grids, year-list editor.
6. **Change log surfaces + undo** — activity feed, record history,
   batch undo.
7. **Import/export** — JSON/JSON Schema/XLSX round-trip (§4), the
   normalizer (§7); CAV sheet → CAV base in one flow.
8. **Layouts** — saved grid layouts, gallery, kanban.
9. **Base versions + publishing** — snapshot, pinning, version diff.
10. **Geospatial** — Location field on base tables, map layout, layers
    through links.
11. **Polish** — forms, templates (CAV as a template), comments,
    promote/embed list↔table conversion.

MVP for the CAV base = phases 1–5 + 7. The change log (in phase 1's
schema, surfaced in 6) must exist from the first write, not be retrofitted.

## 14. Resolved follow-ups

1. **Enum rename.** `project_members.role` becomes
   `owner|manager|contributor|viewer` in the database, matching the UI
   exactly (no label mapping layer); helpers renamed to match.
2. **Undo/revert.** Contributors undo their own recent batches (session
   undo, Ctrl+Z). Managers and owners can revert any batch from the
   activity feed or restore a record to a point in time. A revert is
   itself a logged batch, so nothing is lost. If a later edit touched the
   same field path, the revert shows the conflict and asks before
   overwriting.
3. **Change-log visibility.** Everyone with access to the base (viewers
   included) sees the full base history. The constraint is on writes:
   contributors can never change fields, tables, types or shared layouts.
