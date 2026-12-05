import {
  fieldTreeFromRows,
  type FieldDef,
  type FieldRow,
  type JsonObject,
  type JsonValue,
} from "@caden/data-core/fields";
import { queryOptions } from "@tanstack/react-query";

import { clientOf, queryRow, queryRows, queryScalar, type StoreOptions } from "./client";
import { CATALOG_READ_LIMIT } from "./datasets";
import type { MemberProfile, ProjectRole } from "./project-members";

/**
 * The bases store (Bases phase 2, #373; design docs/bases-design.md §2/§5/§9)
 * over `public.bases`, `public.base_members`, base tables (`datasets` with a
 * `base_id`), `public.fields` and the 0043/0044 RPCs.
 *
 * A base is a sub-project: tables edited, permissioned and published as one
 * unit. Tables stay datasets, and each is an owned `project_artifacts`
 * membership of the base's project (0044 keeps that in lockstep), so maps,
 * views and pickers find them like any dataset.
 *
 * Roles: the effective base role is max(project role, base role) — answered
 * by the `base_role` definer RPC so the UI and RLS never disagree. Data
 * (rows, cells, links) needs contributor+, schema (tables, fields, shared
 * layouts, the base row) manager+, members and base deletion owner.
 *
 * Writes follow the stage-4 silent-denial rule: UPDATE/DELETE answer the
 * affected row count (0 = denied or gone); RPCs raise.
 *
 * NOTE: narrow local interfaces typed from the 0038–0044 DDL, not the
 * generated `database.types.ts` (see `./client`).
 */

/** The role ladder's order (0037 `role_rank`). */
const ROLE_RANK: Record<ProjectRole, number> = {
  contributor: 2,
  manager: 3,
  owner: 4,
  viewer: 1,
};

/** Higher of two roles (undefined = no grant). */
export function maxRole(
  left: ProjectRole | undefined,
  right: ProjectRole | undefined,
): ProjectRole | undefined {
  if (left === undefined) {
    return right;
  }
  if (right === undefined) {
    return left;
  }
  return ROLE_RANK[left] >= ROLE_RANK[right] ? left : right;
}

/** Rows, cells and links (`can_edit_base_data`). */
export function canEditBaseData(role: ProjectRole | null | undefined): boolean {
  return role !== null && role !== undefined && ROLE_RANK[role] >= ROLE_RANK.contributor;
}

/** Tables, fields, shared layouts and the base's own settings (`can_edit_base_schema`). */
export function canEditBaseSchema(role: ProjectRole | null | undefined): boolean {
  return role !== null && role !== undefined && ROLE_RANK[role] >= ROLE_RANK.manager;
}

/** Members and deleting the base (`can_manage_base`). */
export function canManageBase(role: ProjectRole | null | undefined): boolean {
  return role === "owner";
}

/** One base (the sub-project row). */
export interface BaseRow {
  id: string;
  projectId: string;
  name: string;
  icon: string | null;
  description: string | null;
  lifecycle: "draft" | "published";
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

/** One base table (a dataset with a base_id), as the tab bar needs it. */
export interface BaseTableRow {
  id: string;
  baseId: string;
  title: string;
  description: string | null;
  /** UI hint: a junction is hidden from the tab bar by default (§3.1). */
  isJunction: boolean;
  primaryFieldId: string | null;
  entryCount: number;
  createdAt: string;
}

/** One base grant row, with the member's public profile. */
export interface BaseMemberRow {
  baseId: string;
  userId: string;
  role: ProjectRole;
  addedBy: string | null;
  createdAt: string;
  profile: MemberProfile;
}

/** One `table_rows` row (0043). */
export interface TableRow {
  id: string;
  data: JsonObject;
  created_at: string;
  updated_at: string;
  created_by: string | null;
  updated_by: string | null;
  links: Record<string, Array<{ id: string; label: string | null }>>;
  computed: Record<string, JsonValue>;
}

/** One `table_rows` page (0043). */
export interface TableRowsPage {
  rows: TableRow[];
  has_more: boolean;
  next_cursor: unknown;
  total?: number;
}

const BASE_SELECT =
  "id,projectId:project_id,name,icon,description,lifecycle,createdBy:created_by,createdAt:created_at,updatedAt:updated_at";
const TABLE_SELECT =
  "id,baseId:base_id,title,description,isJunction:is_junction,primaryFieldId:primary_field_id,entryCount:entry_count,createdAt:created_at";
const FIELD_SELECT =
  "id,dataset_id,parent_field_id,key,name,type,config,position,required,description,schema_extras";
// Two profile FKs (user_id, added_by): the embed names the member's.
const MEMBER_SELECT =
  "baseId:base_id,userId:user_id,role,addedBy:added_by,createdAt:created_at," +
  "profile:profiles!base_members_user_id_fkey(id,name,image)";

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

/** A project's bases the caller can see, oldest first. */
export function listForProjectQueryOptions(args: { projectId: string }, options?: StoreOptions) {
  return queryOptions({
    queryKey: ["bases", "list", args],
    queryFn: async () =>
      await queryRows<BaseRow>(
        clientOf(options)
          .from("bases")
          .select(BASE_SELECT)
          .eq("project_id", args.projectId)
          .order("created_at", { ascending: true })
          .limit(CATALOG_READ_LIMIT),
      ),
  });
}

/** One base (null = missing or not visible). */
export function getQueryOptions(args: { baseId: string }, options?: StoreOptions) {
  return queryOptions({
    queryKey: ["bases", "get", args],
    queryFn: async () =>
      await queryRow<BaseRow>(
        clientOf(options).from("bases").select(BASE_SELECT).eq("id", args.baseId).limit(1),
      ),
  });
}

/** A base's tables in creation order (the tab order), junctions included. */
export function listTablesQueryOptions(args: { baseId: string }, options?: StoreOptions) {
  return queryOptions({
    queryKey: ["bases", "tables", args],
    queryFn: async () =>
      await queryRows<BaseTableRow>(
        clientOf(options)
          .from("datasets")
          .select(TABLE_SELECT)
          .eq("base_id", args.baseId)
          .order("created_at", { ascending: true })
          .order("id", { ascending: true })
          .limit(CATALOG_READ_LIMIT),
      ),
  });
}

/** Ids of every base table in a project (the catalog lists them under their base, not as loose datasets). */
export function listProjectTableIdsQueryOptions(
  args: { projectId: string },
  options?: StoreOptions,
) {
  return queryOptions({
    queryKey: ["bases", "projectTableIds", args],
    queryFn: async (): Promise<string[]> => {
      const rows = await queryRows<{ id: string }>(
        clientOf(options)
          .from("datasets")
          .select("id,bases!inner(project_id)")
          .eq("bases.project_id", args.projectId)
          .limit(CATALOG_READ_LIMIT),
      );
      return rows.map((row) => row.id);
    },
  });
}

/** Where a dataset lives if it is a base table: its base and project (null = a loose dataset or hidden). */
export function tableLocationQueryOptions(args: { datasetId: string }, options?: StoreOptions) {
  return queryOptions({
    queryKey: ["bases", "tableLocation", args],
    queryFn: async (): Promise<{ baseId: string; projectId: string } | null> => {
      const row = await queryRow<{ baseId: string | null; base: { projectId: string } | null }>(
        clientOf(options)
          .from("datasets")
          .select("baseId:base_id,base:bases(projectId:project_id)")
          .eq("id", args.datasetId)
          .limit(1),
      );
      if (row === null || row.baseId === null || row.base === null) {
        return null;
      }
      return { baseId: row.baseId, projectId: row.base.projectId };
    },
  });
}

/** The caller's effective role on a base (max of project and base grant; null = no access). */
export function myRoleQueryOptions(
  args: { baseId: string; userId: string },
  options?: StoreOptions,
) {
  return queryOptions({
    queryKey: ["bases", "myRole", args],
    queryFn: async () =>
      await queryScalar<ProjectRole | null>(
        clientOf(options).rpc("base_role", { p_base: args.baseId, p_user: args.userId }),
      ),
  });
}

/** A base's grant rows (overrides on top of project roles), oldest first. */
export function listMembersQueryOptions(args: { baseId: string }, options?: StoreOptions) {
  return queryOptions({
    queryKey: ["bases", "members", args],
    queryFn: async () =>
      await queryRows<BaseMemberRow>(
        clientOf(options)
          .from("base_members")
          .select(MEMBER_SELECT)
          .eq("base_id", args.baseId)
          .order("created_at", { ascending: true })
          .limit(CATALOG_READ_LIMIT),
      ),
  });
}

/** A table's field tree (data-core `FieldDef`s, children nested), each level in position order. */
export function listFieldsQueryOptions(args: { datasetId: string }, options?: StoreOptions) {
  return queryOptions({
    queryKey: ["bases", "fields", args],
    queryFn: async (): Promise<FieldDef[]> =>
      fieldTreeFromRows(
        await queryRows<FieldRow>(
          clientOf(options)
            .from("fields")
            .select(FIELD_SELECT)
            .eq("dataset_id", args.datasetId)
            .order("position", { ascending: true })
            .limit(CATALOG_READ_LIMIT),
        ),
      ),
  });
}

/** One page of a table's rows through `table_rows` (links, computed values). */
export function tableRowsQueryOptions(
  args: { datasetId: string; limit?: number },
  options?: StoreOptions,
) {
  return queryOptions({
    queryKey: ["bases", "rows", args],
    queryFn: async () =>
      await queryScalar<TableRowsPage>(
        clientOf(options).rpc("table_rows", {
          p_dataset: args.datasetId,
          p_limit: args.limit ?? 100,
          p_with_total: true,
        }),
      ),
  });
}

// ---------------------------------------------------------------------------
// Writes
// ---------------------------------------------------------------------------

/** Creates a base and its first blank table (project manager+; raises otherwise). Returns the base id. */
export async function create(
  args: { projectId: string; name: string; description?: string; icon?: string | null },
  options?: StoreOptions,
): Promise<string> {
  if (args.name.trim() === "") {
    throw new Error("A base needs a name.");
  }
  return await queryScalar<string>(
    clientOf(options).rpc("create_base", {
      p_description: args.description ?? null,
      p_icon: args.icon ?? null,
      p_name: args.name,
      p_project: args.projectId,
    }),
  );
}

/** Updates a base's name/description/icon (manager+). Returns the affected count. */
export async function update(
  args: { baseId: string; name?: string; description?: string | null; icon?: string | null },
  options?: StoreOptions,
): Promise<number> {
  const patch: Record<string, unknown> = {};
  if (args.name !== undefined) {
    if (args.name.trim() === "") {
      throw new Error("A base needs a name.");
    }
    patch.name = args.name.trim();
  }
  if (args.description !== undefined) {
    patch.description =
      args.description === null || args.description.trim() === "" ? null : args.description;
  }
  if (args.icon !== undefined) {
    patch.icon = args.icon === null || args.icon.trim() === "" ? null : args.icon.trim();
  }
  const rows = await queryRows<{ id: string }>(
    clientOf(options).from("bases").update(patch).eq("id", args.baseId).select("id"),
  );
  return rows.length;
}

/** Deletes a base and every table in it (base owner). Returns the affected count. */
export async function remove(args: { baseId: string }, options?: StoreOptions): Promise<number> {
  const rows = await queryRows<{ id: string }>(
    clientOf(options).from("bases").delete().eq("id", args.baseId).select("id"),
  );
  return rows.length;
}

/** Adds a blank table (primary Text field "Name") to a base (manager+; raises otherwise). Returns the table id. */
export async function createTable(
  args: { baseId: string; title: string },
  options?: StoreOptions,
): Promise<string> {
  if (args.title.trim() === "") {
    throw new Error("A table needs a name.");
  }
  return await queryScalar<string>(
    clientOf(options).rpc("create_base_table", { p_base: args.baseId, p_title: args.title.trim() }),
  );
}

/** Renames a table (manager+). Returns the affected count. */
export async function renameTable(
  args: { tableId: string; title: string },
  options?: StoreOptions,
): Promise<number> {
  if (args.title.trim() === "") {
    throw new Error("A table needs a name.");
  }
  const rows = await queryRows<{ id: string }>(
    clientOf(options)
      .from("datasets")
      .update({ title: args.title.trim() })
      .eq("id", args.tableId)
      .select("id"),
  );
  return rows.length;
}

/** Flags/unflags a table as a junction (manager+). Returns the affected count. */
export async function setJunction(
  args: { tableId: string; isJunction: boolean },
  options?: StoreOptions,
): Promise<number> {
  const rows = await queryRows<{ id: string }>(
    clientOf(options)
      .from("datasets")
      .update({ is_junction: args.isJunction })
      .eq("id", args.tableId)
      .select("id"),
  );
  return rows.length;
}

/** Deletes a table, its rows and its links (manager+). Returns the affected count. */
export async function removeTable(
  args: { tableId: string },
  options?: StoreOptions,
): Promise<number> {
  const rows = await queryRows<{ id: string }>(
    clientOf(options).from("datasets").delete().eq("id", args.tableId).select("id"),
  );
  return rows.length;
}

/**
 * Grants one account a role on a base, by email (base owner). The email
 * resolves through the definer RPC (profiles.email is column-locked); an
 * unknown email throws. An existing grant is replaced.
 */
export async function addMember(
  args: { baseId: string; email: string; role: ProjectRole },
  options?: StoreOptions,
): Promise<BaseMemberRow | null> {
  const client = clientOf(options);
  const userId = await queryScalar<string | null>(
    client.rpc("base_invite_resolve", { p_base: args.baseId, p_email: args.email }),
  );
  if (userId === null) {
    throw new Error("No account was found with that email.");
  }
  return await queryRow<BaseMemberRow>(
    client
      .from("base_members")
      .upsert({ base_id: args.baseId, role: args.role, user_id: userId })
      .select(MEMBER_SELECT)
      .single(),
  );
}

/** Sets (inserts or replaces) one account's base grant by user id (base owner). Returns the affected count. */
export async function setMemberRole(
  args: { baseId: string; userId: string; role: ProjectRole },
  options?: StoreOptions,
): Promise<number> {
  const rows = await queryRows<{ userId: string }>(
    clientOf(options)
      .from("base_members")
      .upsert({ base_id: args.baseId, role: args.role, user_id: args.userId })
      .select("userId:user_id"),
  );
  return rows.length;
}

/** Removes one base grant (base owner, or the member themself). Returns the affected count. */
export async function removeMember(
  args: { baseId: string; userId: string },
  options?: StoreOptions,
): Promise<number> {
  const rows = await queryRows<{ userId: string }>(
    clientOf(options)
      .from("base_members")
      .delete()
      .eq("base_id", args.baseId)
      .eq("user_id", args.userId)
      .select("userId:user_id"),
  );
  return rows.length;
}

// ---------------------------------------------------------------------------
// Grid (Bases phase 3, #374): keyset row pages, batched row writes, fields
// ---------------------------------------------------------------------------

/** One `table_rows` sort key: a field key path (dot path into objects). */
export interface RowSort {
  path: string;
  dir: "asc" | "desc";
}

/** One `table_rows` filter leaf (0043 `table_rows_filter_sql`). */
export interface RowFilter {
  path: string;
  op:
    | "eq"
    | "neq"
    | "contains"
    | "not_contains"
    | "starts_with"
    | "gt"
    | "gte"
    | "lt"
    | "lte"
    | "in"
    | "not_in"
    | "has_any"
    | "has_all"
    | "is_empty"
    | "is_not_empty"
    | "linked_to";
  value?: JsonValue;
}

/** The grid's page size (keyset: each page continues from `next_cursor`). */
export const GRID_PAGE_SIZE = 200;

/**
 * One keyset page of a table through `table_rows`, in `sort` order (default
 * created_at, id) narrowed by `filters`. Pass the previous page's
 * `next_cursor` to continue; the first page also answers `total`.
 */
export async function fetchRowsPage(
  args: {
    datasetId: string;
    cursor?: unknown;
    sort?: readonly RowSort[];
    filters?: readonly RowFilter[];
    limit?: number;
  },
  options?: StoreOptions,
): Promise<TableRowsPage> {
  const sort = args.sort ?? [];
  const filters = args.filters ?? [];
  return await queryScalar<TableRowsPage>(
    clientOf(options).rpc("table_rows", {
      p_cursor: args.cursor ?? null,
      p_dataset: args.datasetId,
      p_filters: filters.length > 0 ? filters : null,
      p_limit: args.limit ?? GRID_PAGE_SIZE,
      p_sort: sort.length > 0 ? sort : null,
      p_with_total: args.cursor === undefined || args.cursor === null,
    }),
  );
}

/** One cell write: a field key path and its new value (null clears it). */
export interface CellWrite {
  path: string[];
  value: JsonValue;
}

/**
 * One created row. `dataset` names another table of the same base (a record
 * created inline from the record picker or a link paste); `primary` sets
 * that table's primary field.
 */
export interface RowCreate {
  id: string;
  cells: CellWrite[];
  dataset?: string;
  primary?: string;
}

/** One link write: the row's whole linked list for one link field, in order (`set_links`). */
export interface LinkWrite {
  entry: string;
  field: string;
  to: string[];
}

/** One grid action's row changes — sent as ONE `apply_row_changes` call (= one change_log batch). */
export interface RowChanges {
  creates: RowCreate[];
  updates: Array<{ entry: string } & CellWrite>;
  deletes: string[];
  links: LinkWrite[];
}

export interface RowChangesResult {
  created: string[];
  updated: number;
  deleted: number;
  linked: number;
  batch_id: string;
}

export function isEmptyRowChanges(changes: RowChanges): boolean {
  return (
    changes.creates.length === 0 &&
    changes.updates.length === 0 &&
    changes.deletes.length === 0 &&
    changes.links.length === 0
  );
}

/**
 * Applies one grid action (contributor+): creates (also in other tables of
 * the base), cell updates, deletes and link writes in one transaction and
 * one change_log batch (0045/0046). Every cell goes through `set_cell` (path
 * checks, select options, validation), every link list through `set_links`
 * (both sides' cardinality). Raises on denial.
 */
export async function applyRowChanges(
  args: { datasetId: string; changes: RowChanges; batchId?: string },
  options?: StoreOptions,
): Promise<RowChangesResult> {
  return await queryScalar<RowChangesResult>(
    clientOf(options).rpc("apply_row_changes", {
      p_batch_id: args.batchId ?? null,
      p_creates: args.changes.creates,
      p_dataset: args.datasetId,
      p_deletes: args.changes.deletes,
      p_links: args.changes.links,
      p_updates: args.changes.updates,
    }),
  );
}

/** A linked record as the grid and picker show it (its table's primary field as the label). */
export interface LinkedRecord {
  id: string;
  label: string | null;
}

/**
 * The record picker's search (0046 `link_candidates`): rows of a link field's
 * target table whose primary field contains `query` (prefix matches first).
 */
export async function linkCandidates(
  args: { fieldId: string; query: string; limit?: number; exclude?: readonly string[] },
  options?: StoreOptions,
): Promise<LinkedRecord[]> {
  return await queryScalar<LinkedRecord[]>(
    clientOf(options).rpc("link_candidates", {
      p_exclude: args.exclude ?? [],
      p_field: args.fieldId,
      p_limit: args.limit ?? 20,
      p_query: args.query,
    }),
  );
}

/** One pasted label against the target's primary field (`id` null = no record has it). */
export interface LabelMatch {
  label: string;
  id: string | null;
  matched: string | null;
}

/** Pasted text → links (0046 `link_match_labels`): case/space-insensitive exact primary-field matches. */
export async function matchLinkLabels(
  args: { fieldId: string; labels: readonly string[] },
  options?: StoreOptions,
): Promise<LabelMatch[]> {
  if (args.labels.length === 0) {
    return [];
  }
  return await queryScalar<LabelMatch[]>(
    clientOf(options).rpc("link_match_labels", { p_field: args.fieldId, p_labels: args.labels }),
  );
}

/** Specific rows of a table through `table_rows` (fresh link labels and computed values after a write). */
export async function fetchRowsById(
  args: { datasetId: string; ids: readonly string[] },
  options?: StoreOptions,
): Promise<TableRow[]> {
  if (args.ids.length === 0) {
    return [];
  }
  const page = await fetchRowsPage(
    {
      datasetId: args.datasetId,
      filters: [{ op: "in", path: "_id", value: [...args.ids] }],
      limit: Math.min(args.ids.length, 1000),
    },
    options,
  );
  return page.rows;
}

/** Adds a field (manager+). `position` orders it among its siblings. Returns the field id. */
export async function addField(
  args: {
    datasetId: string;
    name: string;
    type: FieldDef["type"];
    config?: JsonObject;
    parentId?: string | null;
    position?: number;
  },
  options?: StoreOptions,
): Promise<string> {
  if (args.name.trim() === "") {
    throw new Error("A field needs a name.");
  }
  return await queryScalar<string>(
    clientOf(options).rpc("add_field", {
      p_config: args.config ?? {},
      p_dataset: args.datasetId,
      p_name: args.name.trim(),
      p_parent: args.parentId ?? null,
      p_position: args.position ?? null,
      p_type: args.type,
    }),
  );
}

/** Renames a field (manager+); its key (the jsonb key) never changes. */
export async function renameField(
  args: { fieldId: string; name: string },
  options?: StoreOptions,
): Promise<void> {
  if (args.name.trim() === "") {
    throw new Error("A field needs a name.");
  }
  await queryScalar<null>(
    clientOf(options).rpc("rename_field", { p_field: args.fieldId, p_name: args.name.trim() }),
  );
}

/** Changes a field's type, coercing every row server-side (manager+). */
export async function changeFieldType(
  args: { fieldId: string; type: FieldDef["type"]; config?: JsonObject },
  options?: StoreOptions,
): Promise<void> {
  await queryScalar<null>(
    clientOf(options).rpc("change_field_type", {
      p_config: args.config ?? null,
      p_field: args.fieldId,
      p_type: args.type,
    }),
  );
}

/** Deletes a field and strips its values from every row (manager+). */
export async function deleteField(
  args: { fieldId: string },
  options?: StoreOptions,
): Promise<void> {
  await queryScalar<null>(clientOf(options).rpc("delete_field", { p_field: args.fieldId }));
}

// ---------------------------------------------------------------------------
// Change log surfaces + undo (Bases phase 6, #377; 0041/0047)
// ---------------------------------------------------------------------------

/** One `change_log` row (0041). */
export interface ChangeLogRow {
  id: number;
  base_id?: string;
  dataset_id: string | null;
  entry_id: string | null;
  field_id: string | null;
  field_path: string[] | null;
  op: "insert" | "update" | "delete" | "link" | "unlink" | "schema";
  before: JsonValue;
  after: JsonValue;
  actor: string | null;
  at: string;
  batch_id: string;
}

/** One user action in the activity feed (0047 `base_activity`). */
export interface ActivityBatch {
  batch_id: string;
  actor: string | null;
  at: string;
  last_at: string;
  count: number;
  ops: Partial<Record<ChangeLogRow["op"], number>>;
  datasets: string[];
  /** The batch's first rows (at most 25). */
  rows: ChangeLogRow[];
}

/** The activity feed filters. */
export interface ActivityFilter {
  actor?: string | null;
  datasetId?: string | null;
  since?: string | null;
  until?: string | null;
}

/** A page of a base's activity, newest batch first; `before` = the previous page's last `at`. */
export async function baseActivity(
  args: { baseId: string; limit?: number; before?: string | null } & ActivityFilter,
  options?: StoreOptions,
): Promise<ActivityBatch[]> {
  return await queryScalar<ActivityBatch[]>(
    clientOf(options).rpc("base_activity", {
      p_actor: args.actor ?? null,
      p_base: args.baseId,
      p_before: args.before ?? null,
      p_dataset: args.datasetId ?? null,
      p_limit: args.limit ?? 50,
      p_since: args.since ?? null,
      p_until: args.until ?? null,
    }),
  );
}

/** A record's history: its own rows plus link rows that point at it, newest first. */
export function recordHistoryQueryOptions(args: { recordId: string }, options?: StoreOptions) {
  return queryOptions({
    queryKey: ["bases", "recordHistory", args],
    queryFn: async () =>
      await queryRows<ChangeLogRow>(
        clientOf(options)
          .from("change_log")
          .select("id,dataset_id,entry_id,field_id,field_path,op,before,after,actor,at,batch_id")
          .or(
            `entry_id.eq.${args.recordId},after->>to.eq.${args.recordId},before->>to.eq.${args.recordId}`,
          )
          .order("id", { ascending: false })
          .limit(200),
      ),
  });
}

/** What reverting returns: a new batch, or (not forced) the later changes in the way. */
export interface RevertResult {
  batch_id: string | null;
  reverted: number;
  conflicts: Array<{
    id: number;
    entry_id: string | null;
    field_path: string[] | null;
    op: string;
    actor: string | null;
    at: string;
  }>;
  skipped: number;
}

/** Reverts one batch (own batches: contributor+; anyone's: manager+). Raises on denial. */
export async function revertBatch(
  args: { batchId: string; force?: boolean },
  options?: StoreOptions,
): Promise<RevertResult> {
  return await queryScalar<RevertResult>(
    clientOf(options).rpc("revert_batch", { p_batch: args.batchId, p_force: args.force ?? false }),
  );
}

/** Rewinds one record to just after change_log row `logId` (manager+). */
export async function restoreRecord(
  args: { entryId: string; logId: number },
  options?: StoreOptions,
): Promise<RevertResult> {
  return await queryScalar<RevertResult>(
    clientOf(options).rpc("restore_record", { p_entry: args.entryId, p_log_id: args.logId }),
  );
}

/** Public profiles for actor ids (names in the activity feed). */
export function profilesQueryOptions(args: { ids: readonly string[] }, options?: StoreOptions) {
  const ids = [...new Set(args.ids)].toSorted();
  return queryOptions({
    queryKey: ["bases", "profiles", ids],
    queryFn: async () =>
      ids.length === 0
        ? []
        : await queryRows<MemberProfile>(
            clientOf(options).from("profiles").select("id,name,image").in("id", ids),
          ),
  });
}

// ---------------------------------------------------------------------------
// Import / export (Bases phase 7, #378; 0048)
// ---------------------------------------------------------------------------

export interface ImportResult {
  /** Payload table ref → new table id. */
  tables: Record<string, string>;
  rows: number;
  links: number;
  batch_id: string;
}

/**
 * Imports tables, field trees, rows and links into a base as ONE batch
 * (manager+; 0048 `import_base_tables`). `payload` is the whole-base export
 * format / what the sheet normalizer builds.
 */
export async function importBaseTables(
  args: { baseId: string; payload: unknown },
  options?: StoreOptions,
): Promise<ImportResult> {
  return await queryScalar<ImportResult>(
    clientOf(options).rpc("import_base_tables", { p_base: args.baseId, p_payload: args.payload }),
  );
}

/** Every row of a table (keyset pages to exhaustion) with links and computed values — for exports. */
export async function fetchAllRows(
  args: { datasetId: string },
  options?: StoreOptions,
): Promise<TableRow[]> {
  const rows: TableRow[] = [];
  let cursor: unknown = null;
  for (;;) {
    const page = await fetchRowsPage({ cursor, datasetId: args.datasetId, limit: 1000 }, options);
    rows.push(...page.rows);
    if (!page.has_more) {
      return rows;
    }
    cursor = page.next_cursor;
  }
}

// ---------------------------------------------------------------------------
// Table layouts (Bases phase 8, #379; 0040 table_layouts)
// ---------------------------------------------------------------------------

/** One saved layout. `ownerId` null = shared (manager+), else personal. */
export interface TableLayoutRow {
  id: string;
  datasetId: string;
  name: string;
  kind: "grid" | "gallery" | "kanban" | "map";
  config: JsonObject;
  ownerId: string | null;
  position: number;
}

const LAYOUT_SELECT = "id,datasetId:dataset_id,name,kind,config,ownerId:owner_id,position";

/** A table's layouts the caller can see (shared + their own), in position order. */
export function listLayoutsQueryOptions(args: { datasetId: string }, options?: StoreOptions) {
  return queryOptions({
    queryKey: ["bases", "layouts", args],
    queryFn: async () =>
      await queryRows<TableLayoutRow>(
        clientOf(options)
          .from("table_layouts")
          .select(LAYOUT_SELECT)
          .eq("dataset_id", args.datasetId)
          .order("position", { ascending: true })
          .order("created_at", { ascending: true })
          .limit(CATALOG_READ_LIMIT),
      ),
  });
}

/** Saves a new layout (shared: manager+; personal: contributor+). Returns it. */
export async function createLayout(
  args: {
    datasetId: string;
    name: string;
    kind: TableLayoutRow["kind"];
    config: JsonObject;
    /** null = shared with everyone; a user id = personal. */
    ownerId: string | null;
  },
  options?: StoreOptions,
): Promise<TableLayoutRow | null> {
  if (args.name.trim() === "") {
    throw new Error("A layout needs a name.");
  }
  return await queryRow<TableLayoutRow>(
    clientOf(options)
      .from("table_layouts")
      .insert({
        config: args.config,
        dataset_id: args.datasetId,
        kind: args.kind,
        name: args.name.trim(),
        owner_id: args.ownerId,
      })
      .select(LAYOUT_SELECT)
      .single(),
  );
}

/** Updates a layout's name/config (same rights as creating it). Returns the affected count. */
export async function updateLayout(
  args: { layoutId: string; name?: string; config?: JsonObject },
  options?: StoreOptions,
): Promise<number> {
  const patch: Record<string, unknown> = {};
  if (args.name !== undefined) {
    patch.name = args.name.trim();
  }
  if (args.config !== undefined) {
    patch.config = args.config;
  }
  const rows = await queryRows<{ id: string }>(
    clientOf(options).from("table_layouts").update(patch).eq("id", args.layoutId).select("id"),
  );
  return rows.length;
}

/** Deletes a layout. Returns the affected count (0 = denied). */
export async function deleteLayout(
  args: { layoutId: string },
  options?: StoreOptions,
): Promise<number> {
  const rows = await queryRows<{ id: string }>(
    clientOf(options).from("table_layouts").delete().eq("id", args.layoutId).select("id"),
  );
  return rows.length;
}

// ---------------------------------------------------------------------------
// Base versions + publishing (Bases phase 9, #380; 0049)
// ---------------------------------------------------------------------------

export interface BaseVersionRow {
  id: string;
  baseId: string;
  number: number;
  label: string;
  mark: number;
  createdBy: string | null;
  createdAt: string;
}

export interface BaseVersionTableRow {
  versionId: string;
  datasetId: string;
  datasetVersionId: string;
  title: string;
  primaryFieldId: string | null;
  fields: FieldRow[];
}

/** A base's versions, newest first (everyone with access). */
export function listBaseVersionsQueryOptions(args: { baseId: string }, options?: StoreOptions) {
  return queryOptions({
    queryKey: ["bases", "versions", args],
    queryFn: async () =>
      await queryRows<BaseVersionRow>(
        clientOf(options)
          .from("base_versions")
          .select("id,baseId:base_id,number,label,mark,createdBy:created_by,createdAt:created_at")
          .eq("base_id", args.baseId)
          .order("number", { ascending: false })
          .limit(CATALOG_READ_LIMIT),
      ),
  });
}

/** A version's tables (frozen field trees + the dataset version holding its rows). */
export function baseVersionTablesQueryOptions(args: { versionId: string }, options?: StoreOptions) {
  return queryOptions({
    queryKey: ["bases", "versionTables", args],
    queryFn: async () =>
      await queryRows<BaseVersionTableRow>(
        clientOf(options)
          .from("base_version_tables")
          .select(
            "versionId:version_id,datasetId:dataset_id,datasetVersionId:dataset_version_id,title,primaryFieldId:primary_field_id,fields",
          )
          .eq("version_id", args.versionId)
          .limit(CATALOG_READ_LIMIT),
      ),
  });
}

/** Publishes the whole base as a new version (manager+). Returns the version id. */
export async function publishBase(
  args: { baseId: string; label?: string },
  options?: StoreOptions,
): Promise<string> {
  return await queryScalar<string>(
    clientOf(options).rpc("publish_base", { p_base: args.baseId, p_label: args.label ?? null }),
  );
}

/** Back to draft (manager+); versions stay. */
export async function unpublishBase(
  args: { baseId: string },
  options?: StoreOptions,
): Promise<void> {
  await queryScalar<null>(clientOf(options).rpc("unpublish_base", { p_base: args.baseId }));
}

export interface BaseVersionDiff {
  total: number;
  by_table: Record<string, Partial<Record<ChangeLogRow["op"], number>>>;
  rows: ChangeLogRow[];
}

/** The change_log between two versions (null from = the start; null to = now). */
export async function baseVersionDiff(
  args: { baseId: string; fromVersionId: string | null; toVersionId: string | null },
  options?: StoreOptions,
): Promise<BaseVersionDiff> {
  return await queryScalar<BaseVersionDiff>(
    clientOf(options).rpc("base_version_diff", {
      p_base: args.baseId,
      p_from: args.fromVersionId,
      p_limit: 500,
      p_to: args.toVersionId,
    }),
  );
}

/** One page of a version's frozen rows for a table (links resolved from the snapshot). */
export async function baseVersionRows(
  args: { versionId: string; datasetId: string; limit?: number; offset?: number },
  options?: StoreOptions,
): Promise<{ total: number; rows: Array<Pick<TableRow, "id" | "data" | "links">> }> {
  return await queryScalar(
    clientOf(options).rpc("base_version_rows", {
      p_dataset: args.datasetId,
      p_limit: args.limit ?? 200,
      p_offset: args.offset ?? 0,
      p_version: args.versionId,
    }),
  );
}
