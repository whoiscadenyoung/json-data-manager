-- 0049_base_versions.sql — Bases phase 9 (#380), design docs/bases-design.md §8.
--
-- A base is versioned and published as ONE unit (links cross tables, so a
-- per-table freeze would publish dangling ids).
--
--   base_versions        one snapshot of the whole base at a change_log
--                        high-water mark (`mark` = max change_log.id then)
--   base_version_tables  per table: its frozen rows = an ordinary
--                        dataset_versions row (0009 publish_version — the
--                        version_entries machinery maps/apps/exports and
--                        view inputs already read and pin), plus the field
--                        tree and primary field at that moment. Each frozen
--                        table version gets a live tag `base:<n>` so
--                        keep-N retention never retires it.
--   base_version_links   record_links at that moment
--
--   publish_base(base, label?) → version id   (manager+; lifecycle → published)
--   unpublish_base(base)                      (manager+; versions are kept)
--   base_version_diff(base, from?, to?)       change_log rows between two
--                                             marks (null from = the start,
--                                             null to = now) — the version diff
--   base_version_rows(version, table, limit?, offset?) frozen rows with link
--                                             labels from the snapshot
--
-- Reads follow the base: everyone who can view the base sees its versions.

create table public.base_versions (
  id         uuid primary key default gen_random_uuid(),
  base_id    uuid not null references public.bases (id) on delete cascade,
  number     integer not null,
  label      text not null,
  mark       bigint not null,
  created_by uuid references public.profiles (id) on delete set null default auth.uid(),
  created_at timestamptz not null default now(),
  unique (base_id, number)
);
create index base_versions_by_base on public.base_versions (base_id, number desc);

create table public.base_version_tables (
  version_id         uuid not null references public.base_versions (id) on delete cascade,
  dataset_id         uuid not null references public.datasets (id) on delete cascade,
  dataset_version_id uuid not null references public.dataset_versions (id) on delete cascade,
  title              text not null,
  primary_field_id   uuid,
  fields             jsonb not null,
  primary key (version_id, dataset_id)
);

create table public.base_version_links (
  version_id       uuid not null references public.base_versions (id) on delete cascade,
  field_id         uuid not null,
  from_entry       uuid not null,
  to_entry         uuid not null,
  position         double precision,
  inverse_position double precision
);
create index base_version_links_by_version on public.base_version_links (version_id, field_id, from_entry);

alter table public.base_versions enable row level security;
alter table public.base_version_tables enable row level security;
alter table public.base_version_links enable row level security;
create policy "base_versions select: base viewers" on public.base_versions
  for select to authenticated using (public.can_view_base(base_id));
create policy "base_version_tables select: base viewers" on public.base_version_tables
  for select to authenticated using (
    exists (select 1 from public.base_versions v where v.id = version_id and public.can_view_base(v.base_id)));
create policy "base_version_links select: base viewers" on public.base_version_links
  for select to authenticated using (
    exists (select 1 from public.base_versions v where v.id = version_id and public.can_view_base(v.base_id)));
-- immutable: only the definer RPCs below write
revoke all on public.base_versions, public.base_version_tables, public.base_version_links from anon, authenticated;
grant select on public.base_versions, public.base_version_tables, public.base_version_links to authenticated;

create or replace function public.publish_base(p_base uuid, p_label text default null)
returns uuid
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_id      uuid := gen_random_uuid();
  v_number  integer;
  v_label   text;
  v_mark    bigint;
  v_dsv     uuid;
  d         public.datasets;
begin
  if not public.can_edit_base_schema(p_base) then
    raise exception using errcode = '42501', message = 'Only base managers and owners can publish.';
  end if;
  -- one publish at a time per base (numbers and marks stay ordered)
  perform pg_advisory_xact_lock(hashtext('publish_base:' || p_base::text));
  select coalesce(max(number), 0) + 1 into v_number from public.base_versions where base_id = p_base;
  v_label := coalesce(nullif(btrim(p_label), ''), 'v' || v_number);
  select coalesce(max(id), 0) into v_mark from public.change_log where base_id = p_base;

  insert into public.base_versions (id, base_id, number, label, mark)
    values (v_id, p_base, v_number, v_label, v_mark);

  for d in select * from public.datasets where base_id = p_base order by created_at, id loop
    v_dsv := public.publish_version(
      d.id, v_label, 'base:' || v_id::text || ':' || d.id::text,
      jsonb_build_object('baseVersion', v_id, 'baseVersionNumber', v_number));
    insert into public.tags (dataset_id, name, version_id)
      values (d.id, 'base:' || v_number, v_dsv)
      on conflict (dataset_id, name) do update set version_id = excluded.version_id, retired_at = null;
    insert into public.base_version_tables (version_id, dataset_id, dataset_version_id, title, primary_field_id, fields)
      select v_id, d.id, v_dsv, d.title, d.primary_field_id,
             coalesce((select jsonb_agg(to_jsonb(f) - 'created_at' - 'updated_at' order by f.parent_field_id nulls first, f.position)
                       from public.fields f where f.dataset_id = d.id), '[]'::jsonb);
  end loop;

  insert into public.base_version_links (version_id, field_id, from_entry, to_entry, position, inverse_position)
    select v_id, rl.field_id, rl.from_entry, rl.to_entry, rl.position, rl.inverse_position
    from public.record_links rl where rl.base_id = p_base;

  update public.bases set lifecycle = 'published' where id = p_base and lifecycle <> 'published';
  return v_id;
end $$;

create or replace function public.unpublish_base(p_base uuid)
returns void
language plpgsql
security definer
set search_path = public, extensions
as $$
begin
  if not public.can_edit_base_schema(p_base) then
    raise exception using errcode = '42501', message = 'Only base managers and owners can unpublish.';
  end if;
  update public.bases set lifecycle = 'draft' where id = p_base and lifecycle <> 'draft';
end $$;

create or replace function public.base_version_diff(
  p_base uuid, p_from uuid default null, p_to uuid default null, p_limit integer default 500
)
returns jsonb
language sql
stable
set search_path = public, extensions
as $$
  with bounds as (
    select
      coalesce((select v.mark from public.base_versions v where v.id = p_from and v.base_id = p_base), 0) as lo,
      coalesce((select v.mark from public.base_versions v where v.id = p_to and v.base_id = p_base),
               (select coalesce(max(c.id), 0) from public.change_log c where c.base_id = p_base)) as hi
  ),
  rows as (
    select c.* from public.change_log c, bounds b
    where c.base_id = p_base and c.id > b.lo and c.id <= b.hi
  )
  select jsonb_build_object(
    'total', (select count(*) from rows),
    'by_table', coalesce((
      select jsonb_object_agg(coalesce(t.dataset_id::text, 'base'), t.ops)
      from (select dataset_id, jsonb_object_agg(op, n) as ops
            from (select dataset_id, op, count(*) as n from rows group by dataset_id, op) x
            group by dataset_id) t), '{}'::jsonb),
    'rows', coalesce((
      select jsonb_agg(to_jsonb(r) - 'base_id' order by r.id)
      from (select * from rows order by id limit least(greatest(coalesce(p_limit, 500), 1), 2000)) r), '[]'::jsonb)
  )
$$;

create or replace function public.base_version_rows(
  p_version uuid, p_dataset uuid, p_limit integer default 200, p_offset integer default 0
)
returns jsonb
language sql
stable
set search_path = public, extensions
as $$
  with vt as (
    select t.* from public.base_version_tables t
    join public.base_versions v on v.id = t.version_id
    where t.version_id = p_version and t.dataset_id = p_dataset and public.can_view_base(v.base_id)
  ),
  page as (
    select ve.* from public.version_entries ve, vt
    where ve.version_id = vt.dataset_version_id
    order by ve.ordinal
    limit least(greatest(coalesce(p_limit, 200), 1), 1000) offset greatest(coalesce(p_offset, 0), 0)
  ),
  labels as (
    -- every frozen row of the version, labelled by its table's frozen primary field
    select ve.entry_id as id,
           ve.data ->> (select f ->> 'key' from jsonb_array_elements(t.fields) f
                        where (f ->> 'id')::uuid = t.primary_field_id) as label
    from public.base_version_tables t
    join public.version_entries ve on ve.version_id = t.dataset_version_id
    where t.version_id = p_version
  )
  select jsonb_build_object(
    'total', (select count(*) from public.version_entries ve, vt where ve.version_id = vt.dataset_version_id),
    'rows', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', p.entry_id, 'data', p.data,
        'links', coalesce((
          select jsonb_object_agg(x.field_id, x.items) from (
            select l.field_id, jsonb_agg(jsonb_build_object('id', l.to_entry, 'label', lb.label) order by l.position) as items
            from public.base_version_links l left join labels lb on lb.id = l.to_entry
            where l.version_id = p_version and l.from_entry = p.entry_id
            group by l.field_id
            union all
            select f.id as field_id, jsonb_agg(jsonb_build_object('id', l.from_entry, 'label', lb.label) order by l.inverse_position) as items
            from public.base_version_links l
            join public.fields f on (f.config ->> 'inverse_field_id')::uuid = l.field_id and f.config ->> 'is_inverse' = 'true'
            left join labels lb on lb.id = l.from_entry
            where l.version_id = p_version and l.to_entry = p.entry_id
            group by f.id
          ) x), '{}'::jsonb)
      ) order by p.ordinal) from page p), '[]'::jsonb)
  )
$$;

do $$
declare
  fn text;
begin
  foreach fn in array array[
    'public.publish_base(uuid, text)',
    'public.unpublish_base(uuid)',
    'public.base_version_diff(uuid, uuid, uuid, integer)',
    'public.base_version_rows(uuid, uuid, integer, integer)'
  ] loop
    execute format('revoke execute on function %s from public, anon', fn);
    execute format('grant execute on function %s to authenticated, service_role', fn);
  end loop;
end $$;
