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
