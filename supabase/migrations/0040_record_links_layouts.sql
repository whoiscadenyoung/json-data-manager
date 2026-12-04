-- 0040_record_links_layouts.sql — Bases phase 1 (#372), design §3.1/§3.3/§9.
--
-- record_links: links leave the jsonb. A link field has a paired inverse field
-- on the target table (`config.inverse_field_id` both ways; the inverse side
-- carries `config.is_inverse = true`). ONE row serves both directions: rows
-- always name the CANONICAL (non-inverse) field, `from_entry` on its table and
-- `to_entry` on the target; the inverse side reads the same rows reversed, so
-- the two can't drift. `position` orders the canonical side, `inverse_position`
-- the inverse side. Self-links are allowed. Links stay inside one base
-- (`base_id`, trigger-set — a base is versioned as one unit, §8).
--
-- table_layouts: saved per-table layouts (grid/gallery/map/kanban). owner_id
-- NULL = shared with everyone (schema: manager+); owner_id = a user = that
-- user's personal layout (data: contributor+).

create table public.record_links (
  id               uuid primary key default gen_random_uuid(),
  field_id         uuid not null references public.fields (id) on delete cascade,
  from_entry       uuid not null references public.entries (id) on delete cascade,
  to_entry         uuid not null references public.entries (id) on delete cascade,
  position         double precision not null default 0,
  inverse_position double precision not null default 0,
  base_id          uuid not null references public.bases (id) on delete cascade,
  created_by       uuid references public.profiles (id) on delete set null default auth.uid(),
  created_at       timestamptz not null default now(),
  constraint record_links_unique_pair unique (field_id, from_entry, to_entry)
);
create index record_links_by_from on public.record_links (from_entry);
create index record_links_by_to on public.record_links (to_entry, field_id);

-- (canonical field id, reversed?) for any link field.
create or replace function public.link_canonical(p_field uuid, out canonical_id uuid, out reversed boolean)
language sql
stable
security definer
set search_path = public, extensions
as $$
  select
    case when coalesce(f.config -> 'is_inverse', 'false'::jsonb) = 'true'::jsonb
      then (f.config ->> 'inverse_field_id')::uuid else f.id end,
    coalesce(f.config -> 'is_inverse', 'false'::jsonb) = 'true'::jsonb
  from public.fields f
  where f.id = p_field and f.type = 'link'
$$;

create or replace function public.record_links_guard()
returns trigger
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  f      public.fields;
  v_from uuid;
  v_to   uuid;
  v_base uuid;
begin
  if tg_op = 'UPDATE' then
    if new.field_id <> old.field_id or new.from_entry <> old.from_entry or new.to_entry <> old.to_entry then
      raise exception 'A link row''s field and ends are immutable; delete and re-create it.';
    end if;
    new.base_id := old.base_id;
    return new;
  end if;

  select * into f from public.fields where id = new.field_id;
  if f.id is null or f.type <> 'link' then
    raise exception 'record_links.field_id must be a link field.';
  end if;
  if coalesce(f.config -> 'is_inverse', 'false'::jsonb) = 'true'::jsonb then
    raise exception 'Link rows name the canonical field, not its inverse.';
  end if;
  select e.dataset_id into v_from from public.entries e where e.id = new.from_entry;
  select e.dataset_id into v_to from public.entries e where e.id = new.to_entry;
  if v_from is distinct from f.dataset_id then
    raise exception 'The linking record is not in the link field''s table.';
  end if;
  if v_to is distinct from (f.config ->> 'target_dataset_id')::uuid then
    raise exception 'The linked record is not in the link field''s target table.';
  end if;
  select d.base_id into v_base from public.datasets d where d.id = f.dataset_id;
  new.base_id := v_base;
  if coalesce(f.config -> 'allow_multiple', 'true'::jsonb) = 'false'::jsonb
     and exists (
       select 1 from public.record_links rl
       where rl.field_id = new.field_id and rl.from_entry = new.from_entry and rl.to_entry <> new.to_entry
     ) then
    raise exception 'Field "%" links to at most one record.', f.name;
  end if;
  return new;
end $$;

create trigger record_links_guard
  before insert or update on public.record_links
  for each row execute function public.record_links_guard();

alter table public.record_links enable row level security;
create policy "record_links select: base members" on public.record_links
  for select to authenticated
  using (public.can_view_base(base_id));
create policy "record_links insert: base data editors" on public.record_links
  for insert to authenticated
  with check (public.can_edit_base_data(base_id));
create policy "record_links update: base data editors" on public.record_links
  for update to authenticated
  using (public.can_edit_base_data(base_id))
  with check (public.can_edit_base_data(base_id));
create policy "record_links delete: base data editors" on public.record_links
  for delete to authenticated
  using (public.can_edit_base_data(base_id));
revoke all on public.record_links from anon;
grant select, insert, update, delete on public.record_links to authenticated;

-- ---------------------------------------------------------------------------
-- table_layouts
-- ---------------------------------------------------------------------------
create table public.table_layouts (
  id         uuid primary key default gen_random_uuid(),
  dataset_id uuid not null references public.datasets (id) on delete cascade,
  base_id    uuid not null references public.bases (id) on delete cascade,
  name       text not null check (length(btrim(name)) > 0),
  kind       text not null default 'grid' check (kind in ('grid', 'gallery', 'map', 'kanban')),
  config     jsonb not null default '{}'::jsonb check (jsonb_typeof(config) = 'object'),
  owner_id   uuid references public.profiles (id) on delete cascade,
  position   double precision not null default 0,
  created_by uuid references public.profiles (id) on delete set null default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index table_layouts_by_dataset on public.table_layouts (dataset_id);

create trigger table_layouts_set_updated_at
  before update on public.table_layouts
  for each row execute function public.set_updated_at();

create or replace function public.table_layouts_set_base()
returns trigger
language plpgsql
security definer
set search_path = public, extensions
as $$
begin
  if tg_op = 'UPDATE' and new.dataset_id <> old.dataset_id then
    raise exception 'A layout cannot move to another table.';
  end if;
  select d.base_id into new.base_id from public.datasets d where d.id = new.dataset_id;
  if new.base_id is null then
    raise exception 'Layouts exist only on base tables.';
  end if;
  return new;
end $$;

create trigger table_layouts_set_base
  before insert or update on public.table_layouts
  for each row execute function public.table_layouts_set_base();

alter table public.table_layouts enable row level security;
create policy "table_layouts select: shared or own" on public.table_layouts
  for select to authenticated
  using (public.can_view_base(base_id) and (owner_id is null or owner_id = auth.uid()));
create policy "table_layouts insert: shared=schema, personal=data" on public.table_layouts
  for insert to authenticated
  with check (
    (owner_id is null and public.can_edit_base_schema(base_id))
    or (owner_id = auth.uid() and public.can_edit_base_data(base_id))
  );
create policy "table_layouts update: shared=schema, personal=data" on public.table_layouts
  for update to authenticated
  using (
    (owner_id is null and public.can_edit_base_schema(base_id))
    or (owner_id = auth.uid() and public.can_edit_base_data(base_id))
  )
  with check (
    (owner_id is null and public.can_edit_base_schema(base_id))
    or (owner_id = auth.uid() and public.can_edit_base_data(base_id))
  );
create policy "table_layouts delete: shared=schema, personal=data" on public.table_layouts
  for delete to authenticated
  using (
    (owner_id is null and public.can_edit_base_schema(base_id))
    or (owner_id = auth.uid() and public.can_edit_base_data(base_id))
  );
revoke all on public.table_layouts from anon;
grant select, insert, update, delete on public.table_layouts to authenticated;
