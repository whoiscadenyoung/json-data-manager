-- 0037_role_ladder.sql — Bases phase 1 (#372), design docs/bases-design.md §9/§14.
--
-- The project role ladder becomes owner > manager > contributor > viewer,
-- named identically in the database and the UI (no label-mapping layer):
--   * owner       — everything, incl. members (unchanged).
--   * manager     — today's "editor": every content and schema write.
--   * contributor — NEW: reads the project like a viewer; on a BASE it also
--                   writes data (rows, cells, links) within the existing
--                   schema and keeps personal layouts (0038's helpers).
--   * viewer      — read only.
--
-- Existing 'editor' rows become 'manager'. Every helper that compared against
-- the literal 'editor' is restated with 'manager'; can_edit_project stays the
-- "manager or owner" gate, so a contributor never writes project-held work
-- (maps, apps, layers, folders, catalog rows) through it.

alter table public.project_members drop constraint project_members_role_check;
update public.project_members set role = 'manager' where role = 'editor';
alter table public.project_members
  add constraint project_members_role_check
  check (role in ('owner', 'manager', 'contributor', 'viewer'));

-- The ladder's total order, for "at least" checks and the max() that merges
-- a project grant with a base grant (0038). Unknown / NULL rank 0.
create or replace function public.role_rank(p_role text)
returns integer
language sql
immutable
set search_path = public, extensions
as $$
  select case p_role
    when 'owner' then 4
    when 'manager' then 3
    when 'contributor' then 2
    when 'viewer' then 1
    else 0
  end
$$;

create or replace function public.can_edit_project(p_project uuid)
returns boolean
language sql
stable
set search_path = public, extensions
as $$
  select public.project_member_role(p_project, auth.uid()) in ('owner', 'manager')
$$;

create or replace function public.publish_bundle_owner(p_bundle uuid)
returns boolean
language sql
stable
set search_path = public, extensions
as $$
  select exists (
    select 1
    from public.publish_bundles b
    join public.project_members pm on pm.project_id = b.project_id
    where b.id = p_bundle
      and pm.user_id = auth.uid()
      and pm.role in ('owner', 'manager')
  )
$$;

create or replace function public.consumer_reference_owner(p_kind text, p_consumer text)
returns boolean
language sql
stable
set search_path = public, extensions
as $$
  select p_kind = 'map'
    or exists (
    select 1
    from public.project_artifacts pa
    join public.project_members pm on pm.project_id = pa.project_id
    where pa.id::text = p_consumer
      and pm.user_id = auth.uid()
      and pm.role in ('owner', 'manager')
  )
$$;

create or replace function public.project_holds_owned_draft_editable(p_dataset uuid, p_user uuid)
returns boolean
language sql
stable
security definer
set search_path = public, extensions
as $$
  select exists (
    select 1
    from public.project_artifacts pa
    join public.project_members pm on pm.project_id = pa.project_id
    where pa.artifact_kind = 'dataset'
      and pa.artifact_id = p_dataset::text
      and pa.role = 'owned'
      and pm.user_id = p_user
      and pm.role in ('owner', 'manager')
  )
$$;

revoke execute on function public.role_rank(text) from public;
grant execute on function public.role_rank(text) to authenticated, anon, service_role;
