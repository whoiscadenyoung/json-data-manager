-- 0044_base_shell.sql — Bases phase 2 (#373), design docs/bases-design.md §2/§5/§12.
--
-- What the base shell (routes, table tabs, base CRUD, members) needs from
-- the database on top of 0037–0043:
--
--   1. A base's creator owns it: a birth trigger writes the creator's
--      base_members 'owner' row, so the project manager who made a base can
--      delete it and manage its members (can_manage_base is owner-only).
--   2. Base tables stay datasets in the project catalog: each one is an
--      'owned' project_artifacts membership of its base's project, written
--      when the table is born and removed when it dies. Maps, views and the
--      add-to-project pickers keep finding tables the way they find any
--      dataset. The membership cannot be removed on its own while the table
--      lives (it is how the project holds the table).
--   3. create_base(...) makes a base with its first blank table in one
--      transaction.
--   4. base_invite_resolve(...) resolves an email for a base owner's member
--      invite (profiles.email is column-locked — the 0018 pattern).
--
-- Existing bases/tables (phase-1 data) are backfilled.

-- ---------------------------------------------------------------------------
-- 1. Creator = base owner
-- ---------------------------------------------------------------------------
create or replace function public.bases_birth_owner()
returns trigger
language plpgsql
security definer
set search_path = public, extensions
as $$
begin
  insert into public.base_members (base_id, user_id, role, added_by)
    values (new.id, new.created_by, 'owner', new.created_by)
    on conflict (base_id, user_id) do update set role = 'owner';
  return new;
end $$;

create trigger bases_birth_owner
  after insert on public.bases
  for each row execute function public.bases_birth_owner();

insert into public.base_members (base_id, user_id, role, added_by)
  select b.id, b.created_by, 'owner', b.created_by from public.bases b
  on conflict (base_id, user_id) do update set role = 'owner';

-- ---------------------------------------------------------------------------
-- 2. Base tables are project_artifacts memberships of the base's project
-- ---------------------------------------------------------------------------
create or replace function public.base_tables_join_project()
returns trigger
language plpgsql
security definer
set search_path = public, extensions
as $$
begin
  insert into public.project_artifacts (project_id, artifact_id, artifact_kind, role, sync_mode, added_by)
    select b.project_id, new.id::text, 'dataset', 'owned', 'manual', coalesce(auth.uid(), b.created_by)
    from public.bases b
    where b.id = new.base_id
    on conflict (project_id, artifact_kind, artifact_id) do nothing;
  return new;
end $$;

create trigger datasets_base_table_joins_project
  after insert on public.datasets
  for each row when (new.base_id is not null)
  execute function public.base_tables_join_project();

create or replace function public.base_tables_leave_project()
returns trigger
language plpgsql
security definer
set search_path = public, extensions
as $$
begin
  delete from public.project_artifacts
    where artifact_kind = 'dataset' and artifact_id = old.id::text;
  return old;
end $$;

create trigger datasets_base_table_leaves_project
  after delete on public.datasets
  for each row when (old.base_id is not null)
  execute function public.base_tables_leave_project();

-- A base table's membership in its own project goes only with the table.
-- (Project deletion cascades the membership after the project row is gone,
-- and the table-death trigger above runs after the dataset row is gone, so
-- both pass.)
create or replace function public.project_artifacts_keep_base_tables()
returns trigger
language plpgsql
security definer
set search_path = public, extensions
as $$
begin
  if old.artifact_kind = 'dataset'
     and exists (
       select 1
       from public.datasets d
       join public.bases b on b.id = d.base_id
       join public.projects p on p.id = b.project_id
       where d.id::text = old.artifact_id and b.project_id = old.project_id
     ) then
    raise exception using errcode = '42501',
      message = 'A base table stays in its project; delete the table from its base instead.';
  end if;
  return old;
end $$;

create trigger project_artifacts_keep_base_tables
  before delete on public.project_artifacts
  for each row execute function public.project_artifacts_keep_base_tables();

-- Backfill (migration sessions have no auth.uid(): the 0009 stamp trigger
-- would null added_by, so it steps aside for this one statement).
alter table public.project_artifacts disable trigger project_artifacts_stamp_added_by;
insert into public.project_artifacts (project_id, artifact_id, artifact_kind, role, sync_mode, added_by)
  select b.project_id, d.id::text, 'dataset', 'owned', 'manual', b.created_by
  from public.datasets d
  join public.bases b on b.id = d.base_id
  on conflict (project_id, artifact_kind, artifact_id) do nothing;
alter table public.project_artifacts enable trigger project_artifacts_stamp_added_by;

-- ---------------------------------------------------------------------------
-- 3. create_base — the base and its first blank table, atomically
-- ---------------------------------------------------------------------------
-- Invoker: the bases INSERT policy (project manager+) is the gate; the birth
-- trigger then makes the caller the base owner, which create_base_table's
-- schema check sees in the same transaction.
create or replace function public.create_base(
  p_project uuid,
  p_name text,
  p_description text default null,
  p_icon text default null,
  p_table_title text default 'Table 1'
)
returns uuid
language plpgsql
security invoker
set search_path = public, extensions
as $$
declare
  v_base uuid;
begin
  if not public.can_edit_project(p_project) then
    raise exception using errcode = '42501',
      message = 'Only project managers and owners can create bases.';
  end if;
  insert into public.bases (project_id, name, description, icon)
    values (p_project, btrim(p_name), nullif(btrim(coalesce(p_description, '')), ''), p_icon)
    returning id into v_base;
  perform public.create_base_table(v_base, coalesce(nullif(btrim(p_table_title), ''), 'Table 1'));
  return v_base;
end $$;

revoke execute on function public.create_base(uuid, text, text, text, text) from public, anon;
grant execute on function public.create_base(uuid, text, text, text, text) to authenticated;

-- ---------------------------------------------------------------------------
-- 4. base_invite_resolve — email → profile id, for base owners only
-- ---------------------------------------------------------------------------
create or replace function public.base_invite_resolve(p_base uuid, p_email text)
returns uuid
language plpgsql
stable
security definer
set search_path = public, extensions
as $$
declare
  v_user uuid;
begin
  if not public.can_manage_base(p_base) then
    raise exception using errcode = '42501',
      message = 'Only base owners can add base members.';
  end if;
  if p_email is null then
    return null;
  end if;
  select p.id into v_user
  from public.profiles p
  where lower(p.email) = lower(btrim(p_email))
  limit 1;
  return v_user;
end $$;

revoke execute on function public.base_invite_resolve(uuid, text) from public, anon;
grant execute on function public.base_invite_resolve(uuid, text) to authenticated;
