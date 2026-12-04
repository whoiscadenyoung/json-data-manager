-- 0038_bases.sql — Bases phase 1 (#372), design docs/bases-design.md §3.1/§9.
--
-- A base is a sub-project: a set of related tables (datasets) edited,
-- permissioned, versioned and published as one unit.
--
--   bases          the sub-project row (project-held).
--   base_members   optional per-base grant; effective role on a base =
--                  max(project role, base role) on the 0037 ladder.
--   datasets       + base_id (a base TABLE), primary_field_id (0039 adds the
--                  FK), schema_extras (root-level unmodelled JSON Schema
--                  keywords, §4), is_junction (UI hint), and entries gain
--                  updated_by for the "updated by" system field.
--
-- Permission split (§9): data (rows, cells, links, personal layouts) needs
-- contributor+ (`can_edit_base_data`); schema (tables, fields, types, shared
-- layouts, the base row itself) needs manager+ (`can_edit_base_schema`).
--
-- Base tables delegate the generic dataset helpers:
--   can_view_dataset(d)      → can_view_base(base)          (members only)
--   can_edit_dataset(d)      → can_edit_base_schema(base)   (manager+)
--   can_edit_dataset_data(d) → can_edit_base_data(base)     (contributor+)
-- so every existing surface gated on can_edit_dataset (dataset update/
-- delete, bindings, exports, imports' RPC, publishing) stays manager-only on a
-- base table, and only rows/geometries/links open up to contributors.
-- Legacy datasets (base_id null) keep their old rules unchanged.

-- ---------------------------------------------------------------------------
-- bases
-- ---------------------------------------------------------------------------
create table public.bases (
  id          uuid primary key default gen_random_uuid(),
  project_id  uuid not null references public.projects (id) on delete cascade,
  name        text not null check (length(btrim(name)) > 0),
  icon        text,
  description text,
  lifecycle   text not null default 'draft' check (lifecycle in ('draft', 'published')),
  created_by  uuid not null default auth.uid() references public.profiles (id),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index bases_by_project on public.bases (project_id);

create trigger bases_set_updated_at
  before update on public.bases
  for each row execute function public.set_updated_at();

create table public.base_members (
  base_id    uuid not null references public.bases (id) on delete cascade,
  user_id    uuid not null references public.profiles (id) on delete cascade,
  role       text not null check (role in ('owner', 'manager', 'contributor', 'viewer')),
  added_by   uuid references public.profiles (id) on delete set null default auth.uid(),
  created_at timestamptz not null default now(),
  primary key (base_id, user_id)
);
create index base_members_by_user on public.base_members (user_id);

-- ---------------------------------------------------------------------------
-- Role helpers. SECURITY DEFINER so policies on bases/base_members can call
-- them without recursing through their own RLS (0018 lesson).
-- ---------------------------------------------------------------------------
create or replace function public.base_role(p_base uuid, p_user uuid)
returns text
language sql
stable
security definer
set search_path = public, extensions
as $$
  select r.role
  from (
    select pm.role
    from public.bases b
    join public.project_members pm on pm.project_id = b.project_id and pm.user_id = p_user
    where b.id = p_base
    union all
    select bm.role
    from public.base_members bm
    where bm.base_id = p_base and bm.user_id = p_user
  ) r
  order by public.role_rank(r.role) desc
  limit 1
$$;

create or replace function public.can_view_base(p_base uuid)
returns boolean
language sql
stable
set search_path = public, extensions
as $$
  select auth.uid() is not null and public.base_role(p_base, auth.uid()) is not null
$$;

create or replace function public.can_edit_base_data(p_base uuid)
returns boolean
language sql
stable
set search_path = public, extensions
as $$
  select auth.uid() is not null and public.role_rank(public.base_role(p_base, auth.uid())) >= 2
$$;

create or replace function public.can_edit_base_schema(p_base uuid)
returns boolean
language sql
stable
set search_path = public, extensions
as $$
  select auth.uid() is not null and public.role_rank(public.base_role(p_base, auth.uid())) >= 3
$$;

create or replace function public.can_manage_base(p_base uuid)
returns boolean
language sql
stable
set search_path = public, extensions
as $$
  select auth.uid() is not null and public.role_rank(public.base_role(p_base, auth.uid())) >= 4
$$;

-- ---------------------------------------------------------------------------
-- bases / base_members RLS
-- ---------------------------------------------------------------------------
alter table public.bases enable row level security;
alter table public.base_members enable row level security;

-- The creator arm keeps INSERT..RETURNING working (RETURNING evaluates the
-- SELECT policy before the row is visible to the definer helper — 0018).
create policy "bases select: base members" on public.bases
  for select to authenticated
  using (created_by = auth.uid() or public.can_view_base(id));
create policy "bases insert: project manager" on public.bases
  for insert to authenticated
  with check (created_by = auth.uid() and public.can_edit_project(project_id));
create policy "bases update: base manager" on public.bases
  for update to authenticated
  using (public.can_edit_base_schema(id))
  with check (public.can_edit_base_schema(id));
create policy "bases delete: base owner" on public.bases
  for delete to authenticated
  using (public.can_manage_base(id));

-- A base cannot move between projects.
create or replace function public.bases_lock_project()
returns trigger
language plpgsql
as $$
begin
  if new.project_id is distinct from old.project_id then
    raise exception 'A base cannot move to another project.';
  end if;
  return new;
end $$;
create trigger bases_project_immutable
  before update on public.bases
  for each row execute function public.bases_lock_project();

create policy "base_members select: base members" on public.base_members
  for select to authenticated
  using (user_id = auth.uid() or public.can_view_base(base_id));
create policy "base_members insert: base owner" on public.base_members
  for insert to authenticated
  with check (public.can_manage_base(base_id));
create policy "base_members update: base owner" on public.base_members
  for update to authenticated
  using (public.can_manage_base(base_id))
  with check (public.can_manage_base(base_id));
create policy "base_members delete: base owner or self" on public.base_members
  for delete to authenticated
  using (user_id = auth.uid() or public.can_manage_base(base_id));

grant select, insert, update, delete on public.bases to authenticated;
grant select, insert, update, delete on public.base_members to authenticated;

-- ---------------------------------------------------------------------------
-- datasets / entries columns
-- ---------------------------------------------------------------------------
alter table public.datasets
  add column base_id uuid references public.bases (id) on delete cascade,
  add column primary_field_id uuid,
  add column schema_extras jsonb not null default '{}'::jsonb
    check (jsonb_typeof(schema_extras) = 'object'),
  add column is_junction boolean not null default false,
  add constraint datasets_base_tables_are_sources check (base_id is null or kind = 'source');
create index datasets_by_base on public.datasets (base_id) where base_id is not null;

-- base_id / primary_field_id / schema_extras are not in the authenticated
-- UPDATE column grant (0006/0023): they change only through 0042's RPCs.
grant update (is_junction) on public.datasets to authenticated;

alter table public.entries add column updated_by uuid references public.profiles (id) on delete set null;

create or replace function public.entries_stamp_updated_by()
returns trigger
language plpgsql
as $$
begin
  if auth.uid() is not null then
    new.updated_by := auth.uid();
  end if;
  return new;
end $$;
create trigger entries_stamp_updated_by
  before insert or update on public.entries
  for each row execute function public.entries_stamp_updated_by();

-- A dataset cannot move between bases (its links, layouts and change log are
-- base-scoped); adopting a legacy dataset into a base is a later phase.
create or replace function public.datasets_lock_base()
returns trigger
language plpgsql
as $$
begin
  if new.base_id is distinct from old.base_id then
    raise exception 'A table cannot move between bases.';
  end if;
  return new;
end $$;
create trigger datasets_base_immutable
  before update of base_id on public.datasets
  for each row execute function public.datasets_lock_base();

-- ---------------------------------------------------------------------------
-- Dataset helpers delegate for base tables.
-- ---------------------------------------------------------------------------
create or replace function public.dataset_base(p_dataset uuid)
returns uuid
language sql
stable
security definer
set search_path = public, extensions
as $$
  select d.base_id from public.datasets d where d.id = p_dataset
$$;

create or replace function public.can_view_dataset(p_dataset uuid)
returns boolean
language sql
stable
security definer
set search_path = public, extensions
as $$
  select exists (
    select 1 from public.datasets d
    where d.id = p_dataset
      and auth.uid() is not null
      and (
        (d.base_id is not null and public.can_view_base(d.base_id))
        or (
          d.base_id is null
          and (
            d.created_by = auth.uid()
            or (
              d.lifecycle is distinct from 'draft'
              and (
                d.visibility is distinct from 'members'
                or public.project_holds_owned_artifact(d.id, auth.uid())
              )
            )
            or (d.lifecycle = 'draft' and public.project_holds_owned_draft(d.id, auth.uid()))
          )
        )
      )
  );
$$;

create or replace function public.can_edit_dataset(p_dataset uuid)
returns boolean
language sql
stable
security definer
set search_path = public, extensions
as $$
  select exists (
    select 1 from public.datasets d
    where d.id = p_dataset
      and auth.uid() is not null
      and d.lineage is null
      and (
        (d.base_id is not null and public.can_edit_base_schema(d.base_id))
        or (
          d.base_id is null
          and (
            d.edit_policy = 'open'
            or d.created_by = auth.uid()
            or (d.lifecycle = 'draft' and public.project_holds_owned_draft_editable(d.id, auth.uid()))
          )
        )
      )
  );
$$;

-- Row-level writes (entries, geometries): contributor+ on a base table, the
-- legacy rule elsewhere.
create or replace function public.can_edit_dataset_data(p_dataset uuid)
returns boolean
language sql
stable
security definer
set search_path = public, extensions
as $$
  select exists (
    select 1 from public.datasets d
    where d.id = p_dataset
      and auth.uid() is not null
      and d.lineage is null
      and (
        (d.base_id is not null and public.can_edit_base_data(d.base_id))
        or (d.base_id is null and public.can_edit_dataset(d.id))
      )
  );
$$;

-- entries / geometries row writes move to the data gate.
drop policy "entries insert: can_edit_dataset" on public.entries;
drop policy "entries update: can_edit_dataset" on public.entries;
drop policy "entries delete: can_edit_dataset" on public.entries;
create policy "entries insert: can_edit_dataset_data" on public.entries
  for insert to authenticated
  with check (public.can_edit_dataset_data(dataset_id));
create policy "entries update: can_edit_dataset_data" on public.entries
  for update to authenticated
  using (public.can_edit_dataset_data(dataset_id))
  with check (public.can_edit_dataset_data(dataset_id));
create policy "entries delete: can_edit_dataset_data" on public.entries
  for delete to authenticated
  using (public.can_edit_dataset_data(dataset_id));

drop policy "geometries insert: can_edit_dataset" on public.geometries;
drop policy "geometries update: can_edit_dataset" on public.geometries;
drop policy "geometries delete: can_edit_dataset" on public.geometries;
create policy "geometries insert: can_edit_dataset_data" on public.geometries
  for insert to authenticated
  with check (public.can_edit_dataset_data(dataset_id));
create policy "geometries update: can_edit_dataset_data" on public.geometries
  for update to authenticated
  using (public.can_edit_dataset_data(dataset_id))
  with check (public.can_edit_dataset_data(dataset_id));
create policy "geometries delete: can_edit_dataset_data" on public.geometries
  for delete to authenticated
  using (public.can_edit_dataset_data(dataset_id));

-- Creating a table inside a base is a schema write (row-local: base_id).
create policy "datasets insert: base tables need base schema" on public.datasets
  as restrictive for insert to authenticated
  with check (base_id is null or public.can_edit_base_schema(base_id));

revoke execute on function public.base_role(uuid, uuid) from public, anon;
grant execute on function public.base_role(uuid, uuid) to authenticated, service_role;
