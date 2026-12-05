-- 0046_link_writes.sql — Bases phase 4 (#375), design docs/bases-design.md §3.1/§3.3/§7.
--
-- Link fields in the grid. The link model (record_links, inverse pairing,
-- lookups/rollups/count in table_rows) is 0040/0043; this adds the write and
-- search surface the record picker and link paste need:
--
--   apply_row_changes(dataset, creates?, updates?, deletes?, batch?, links?)
--     creates  [{id?, dataset?, primary?, cells?}]  new rows; `dataset` may name
--              another table of the same base (a record created inline from
--              the picker or a paste), `primary` sets its primary field
--     links    [{entry, field, to: uuid[]}]         set_links each (the
--              whole linked list, in order)
--     → one transaction, one change_log batch (a paste that creates three
--       Manufacturers and links forty Models is ONE batch).
--   link_candidates(field, query?, limit?, exclude?) → [{id, label}]
--     the target table's rows whose primary field contains `query`
--     (prefix matches first) — the record picker's search.
--   link_match_labels(field, labels[]) → [{label, id|null, matched|null}]
--     case/space-insensitive exact matches on the target's primary field —
--     how pasted text becomes links ("create missing" for the nulls).
--
-- set_links also enforces the INVERSE side's `allow_multiple` now (a
-- one-to-many link: each Model has one Manufacturer, so linking a Model
-- from a second Manufacturer moves it).

-- ---------------------------------------------------------------------------
-- set_links: both sides' cardinality
-- ---------------------------------------------------------------------------
create or replace function public.set_links(
  p_entry uuid, p_field uuid, p_to uuid[], p_batch_id uuid default null
)
returns void
language plpgsql
set search_path = public, extensions
as $$
declare
  v_dataset    uuid;
  v_base       uuid;
  v_canon      uuid;
  v_reversed   boolean;
  v_field_ds   uuid;
  v_single     boolean;
  v_inv_single boolean;
  v_to         uuid[];
  x            uuid;
  i            integer := 0;
begin
  select lc.canonical_id, lc.reversed into v_canon, v_reversed from public.link_canonical(p_field) lc;
  if v_canon is null then
    raise exception 'Not a link field.';
  end if;
  select e.dataset_id into v_dataset from public.entries e where e.id = p_entry;
  if v_dataset is null then
    raise exception 'Row not found.';
  end if;
  select f.dataset_id into v_field_ds from public.fields f where f.id = p_field;
  if v_field_ds is distinct from v_dataset then
    raise exception 'The link field is not on this row''s table.';
  end if;
  v_base := public.dataset_base(v_dataset);
  if not public.can_edit_base_data(v_base) then
    raise exception using errcode = '42501', message = 'You can view this base but not edit its data.';
  end if;
  perform public.begin_change_batch(p_batch_id);

  select coalesce(array_agg(u order by o), '{}') into v_to
    from (select u, min(o) as o from unnest(coalesce(p_to, '{}'::uuid[])) with ordinality t (u, o) group by u) d;
  -- v_single: the canonical side links to at most one; v_inv_single: the inverse side does.
  select coalesce(f.config -> 'allow_multiple', 'true'::jsonb) = 'false'::jsonb,
         coalesce(inv.config -> 'allow_multiple', 'true'::jsonb) = 'false'::jsonb
    into v_single, v_inv_single
    from public.fields f
    left join public.fields inv on inv.id = (f.config ->> 'inverse_field_id')::uuid
    where f.id = v_canon;

  if not v_reversed then
    if v_single and cardinality(v_to) > 1 then
      raise exception 'This field links to at most one record.';
    end if;
    delete from public.record_links
      where field_id = v_canon and from_entry = p_entry and not (to_entry = any (v_to));
    foreach x in array v_to loop
      i := i + 1;
      if v_inv_single then
        -- the target links back to one row only: it moves here
        delete from public.record_links
          where field_id = v_canon and to_entry = x and from_entry <> p_entry;
      end if;
      -- A new pair appends to the end of the target's inverse list.
      insert into public.record_links (field_id, from_entry, to_entry, position, inverse_position, base_id)
        values (
          v_canon, p_entry, x, i,
          coalesce((select max(rl.inverse_position) from public.record_links rl
                    where rl.field_id = v_canon and rl.to_entry = x), 0) + 1,
          v_base
        )
        on conflict (field_id, from_entry, to_entry)
        do update set position = excluded.position
        where record_links.position is distinct from excluded.position;
    end loop;
  else
    if v_inv_single and cardinality(v_to) > 1 then
      raise exception 'This field links to at most one record.';
    end if;
    delete from public.record_links
      where field_id = v_canon and to_entry = p_entry and not (from_entry = any (v_to));
    foreach x in array v_to loop
      i := i + 1;
      if v_single then
        delete from public.record_links
          where field_id = v_canon and from_entry = x and to_entry <> p_entry;
      end if;
      insert into public.record_links (field_id, from_entry, to_entry, position, inverse_position, base_id)
        values (
          v_canon, x, p_entry,
          coalesce((select max(rl.position) from public.record_links rl
                    where rl.field_id = v_canon and rl.from_entry = x), 0) + 1,
          i, v_base
        )
        on conflict (field_id, from_entry, to_entry)
        do update set inverse_position = excluded.inverse_position
        where record_links.inverse_position is distinct from excluded.inverse_position;
    end loop;
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- apply_row_changes: + cross-table creates, + links
-- ---------------------------------------------------------------------------
drop function if exists public.apply_row_changes(uuid, jsonb, jsonb, uuid[], uuid);

create or replace function public.apply_row_changes(
  p_dataset  uuid,
  p_creates  jsonb  default '[]'::jsonb,
  p_updates  jsonb  default '[]'::jsonb,
  p_deletes  uuid[] default '{}',
  p_batch_id uuid   default null,
  p_links    jsonb  default '[]'::jsonb
)
returns jsonb
language plpgsql
set search_path = public, extensions
as $$
declare
  v_base    uuid;
  v_batch   uuid;
  v_created uuid[] := '{}';
  v_id      uuid;
  v_ds      uuid;
  v_pkey    text;
  v_updated integer := 0;
  v_deleted integer := 0;
  v_linked  integer := 0;
  v_stray   uuid;
  rw        jsonb;
  ch        jsonb;
begin
  v_base := public.dataset_base(p_dataset);
  if v_base is null then
    raise exception 'Not a base table.';
  end if;
  if not public.can_edit_base_data(v_base) then
    raise exception using errcode = '42501', message = 'You can view this base but not edit its data.';
  end if;
  if jsonb_typeof(coalesce(p_creates, '[]'::jsonb)) <> 'array'
     or jsonb_typeof(coalesce(p_updates, '[]'::jsonb)) <> 'array'
     or jsonb_typeof(coalesce(p_links, '[]'::jsonb)) <> 'array' then
    raise exception 'apply_row_changes takes arrays of creates, updates and links.';
  end if;
  v_batch := public.begin_change_batch(p_batch_id);

  -- Every named row must belong to this table (link rows may also be rows
  -- this call creates).
  select x into v_stray
    from (
      select unnest(coalesce(p_deletes, '{}')) as x
      union all
      select (u ->> 'entry')::uuid from jsonb_array_elements(coalesce(p_updates, '[]'::jsonb)) u
      union all
      select (l ->> 'entry')::uuid from jsonb_array_elements(coalesce(p_links, '[]'::jsonb)) l
        where not exists (
          select 1 from jsonb_array_elements(coalesce(p_creates, '[]'::jsonb)) c
          where c ->> 'id' = l ->> 'entry'
        )
    ) named
    where not exists (select 1 from public.entries e where e.id = named.x and e.dataset_id = p_dataset)
    limit 1;
  if v_stray is not null then
    raise exception 'Row % is not in this table.', v_stray;
  end if;

  if cardinality(coalesce(p_deletes, '{}')) > 0 then
    delete from public.entries e where e.dataset_id = p_dataset and e.id = any (p_deletes);
    get diagnostics v_deleted = row_count;
    if v_deleted <> (select count(distinct x) from unnest(p_deletes) x) then
      raise exception using errcode = '42501', message = 'You cannot delete these rows.';
    end if;
  end if;

  for rw in select x from jsonb_array_elements(coalesce(p_creates, '[]'::jsonb)) x loop
    v_ds := coalesce((rw ->> 'dataset')::uuid, p_dataset);
    if v_ds <> p_dataset and public.dataset_base(v_ds) is distinct from v_base then
      raise exception 'Rows can only be created in tables of this base.';
    end if;
    insert into public.entries (id, dataset_id, data)
      values (coalesce((rw ->> 'id')::uuid, gen_random_uuid()), v_ds, '{}'::jsonb)
      returning id into v_id;
    v_created := v_created || v_id;
    if coalesce(rw ->> 'primary', '') <> '' then
      select f.key into v_pkey
        from public.datasets d join public.fields f on f.id = d.primary_field_id
        where d.id = v_ds;
      if v_pkey is null then
        raise exception 'That table has no primary field.';
      end if;
      perform public.set_cell(v_id, array[v_pkey], to_jsonb(rw ->> 'primary'), v_batch);
    end if;
    for ch in select c from jsonb_array_elements(coalesce(rw -> 'cells', '[]'::jsonb)) c loop
      perform public.set_cell(v_id, array(select jsonb_array_elements_text(ch -> 'path')), ch -> 'value', v_batch);
    end loop;
  end loop;

  for ch in select u from jsonb_array_elements(coalesce(p_updates, '[]'::jsonb)) u loop
    perform public.set_cell(
      (ch ->> 'entry')::uuid,
      array(select jsonb_array_elements_text(ch -> 'path')),
      ch -> 'value',
      v_batch
    );
    v_updated := v_updated + 1;
  end loop;

  for ch in select l from jsonb_array_elements(coalesce(p_links, '[]'::jsonb)) l loop
    if jsonb_typeof(ch -> 'to') is distinct from 'array' then
      raise exception 'A link write is {entry, field, to: [ids]}.';
    end if;
    perform public.set_links(
      (ch ->> 'entry')::uuid,
      (ch ->> 'field')::uuid,
      array(select jsonb_array_elements_text(ch -> 'to'))::uuid[],
      v_batch
    );
    v_linked := v_linked + 1;
  end loop;

  return jsonb_build_object(
    'created', to_jsonb(v_created),
    'updated', v_updated,
    'deleted', v_deleted,
    'linked', v_linked,
    'batch_id', v_batch
  );
end $$;

-- ---------------------------------------------------------------------------
-- Picker search + paste matching (invoker: entries RLS decides visibility)
-- ---------------------------------------------------------------------------

-- The target table of a link field and its primary field's key (null = none).
create or replace function public.link_target(p_field uuid, out dataset_id uuid, out primary_key text)
language sql
stable
set search_path = public, extensions
as $$
  select d.id, pf.key
  from public.fields f
  join public.datasets d on d.id = (f.config ->> 'target_dataset_id')::uuid
  left join public.fields pf on pf.id = d.primary_field_id
  where f.id = p_field and f.type = 'link'
$$;

create or replace function public.link_candidates(
  p_field   uuid,
  p_query   text default '',
  p_limit   integer default 20,
  p_exclude uuid[] default '{}'
)
returns jsonb
language plpgsql
stable
set search_path = public, extensions
as $$
declare
  v_tgt   record;
  v_q     text := lower(btrim(coalesce(p_query, '')));
  v_pat   text;
  v_esc   text;
begin
  select * into v_tgt from public.link_target(p_field);
  if v_tgt.dataset_id is null then
    raise exception 'Not a link field.';
  end if;
  v_esc := replace(replace(replace(v_q, '\', '\\'), '%', '\%'), '_', '\_');
  v_pat := '%' || v_esc || '%';
  return coalesce((
    select jsonb_agg(jsonb_build_object('id', c.id, 'label', c.label) order by c.rank, lower(c.label), c.created_at, c.id)
    from (
      select e.id, e.created_at,
             coalesce(e.data ->> v_tgt.primary_key, '') as label,
             case when v_q = '' or lower(coalesce(e.data ->> v_tgt.primary_key, '')) like v_esc || '%' then 0 else 1 end as rank
      from public.entries e
      where e.dataset_id = v_tgt.dataset_id
        and not (e.id = any (coalesce(p_exclude, '{}')))
        and (v_q = '' or lower(coalesce(e.data ->> v_tgt.primary_key, '')) like v_pat)
      order by rank, lower(coalesce(e.data ->> v_tgt.primary_key, '')), e.created_at, e.id
      limit least(greatest(coalesce(p_limit, 20), 1), 200)
    ) c
  ), '[]'::jsonb);
end $$;

create or replace function public.link_match_labels(p_field uuid, p_labels text[])
returns jsonb
language plpgsql
stable
set search_path = public, extensions
as $$
declare
  v_tgt record;
begin
  select * into v_tgt from public.link_target(p_field);
  if v_tgt.dataset_id is null then
    raise exception 'Not a link field.';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('label', l.label, 'id', m.id, 'matched', m.label) order by l.o)
    from unnest(coalesce(p_labels, '{}')) with ordinality l (label, o)
    left join lateral (
      select e.id, e.data ->> v_tgt.primary_key as label
      from public.entries e
      where e.dataset_id = v_tgt.dataset_id
        and v_tgt.primary_key is not null
        and lower(btrim(e.data ->> v_tgt.primary_key)) = lower(btrim(l.label))
      order by e.created_at, e.id
      limit 1
    ) m on true
  ), '[]'::jsonb);
end $$;

do $$
declare
  fn text;
begin
  foreach fn in array array[
    'public.apply_row_changes(uuid, jsonb, jsonb, uuid[], uuid, jsonb)',
    'public.set_links(uuid, uuid, uuid[], uuid)',
    'public.link_target(uuid)',
    'public.link_candidates(uuid, text, integer, uuid[])',
    'public.link_match_labels(uuid, text[])'
  ] loop
    execute format('revoke execute on function %s from public, anon', fn);
    execute format('grant execute on function %s to authenticated, service_role', fn);
  end loop;
end $$;
