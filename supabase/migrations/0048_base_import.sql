-- 0048_base_import.sql — Bases phase 7 (#378), design docs/bases-design.md §4/§7.
--
-- import_base_tables(base, payload, batch?) → {tables: {ref: id}, rows, links, batch_id}
--
-- One import = one transaction = ONE change_log batch: new tables, their
-- field trees, rows and links, plus a summary note. The payload is the
-- whole-base export format (so an export re-imports into an identical base)
-- and what the sheet normalizer builds:
--
--   {
--     "tables": [{
--       "ref": "t1", "title": "Features", "is_junction": false,
--       "primary": "name",                     -- a top-level field key
--       "fields": [FieldSpec],
--       "rows": [{"ref": "r1", "data": {...}}]
--     }],
--     "links": [{"table": "t1", "field": "maker", "from": "r1", "to": ["r9"]}]
--   }
--   FieldSpec = {key, name, type, config?, description?, required?, children?}
--     object → children are its fields; list → children[0] is the item
--     (key "[]"); link → config {target: <table ref>, allow_multiple?,
--     inverse_name?, inverse_allow_multiple?}; lookup/rollup/count →
--     config {link: <link key>, target?: <field key>, fn?}.
--   Inverse link fields are NOT listed (add_field creates them).
--
-- SECURITY DEFINER with an explicit manager check (creating tables is a
-- schema write); every field goes through add_field, every row through the
-- entries validation trigger, every link through set_links.

create or replace function public.import_add_field_spec(
  p_dataset uuid, p_parent uuid, p_spec jsonb, p_position double precision, p_batch uuid
)
returns uuid
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_type  text := p_spec ->> 'type';
  v_id    uuid;
  v_item  uuid;
  v_child jsonb;
  v_cfg   jsonb := coalesce(p_spec -> 'config', '{}'::jsonb);
  v_itemspec jsonb := p_spec -> 'children' -> 0;
  i       integer := 0;
begin
  if v_type = 'list' then
    v_cfg := v_cfg || jsonb_build_object(
      'item_type', coalesce(v_itemspec ->> 'type', v_cfg ->> 'item_type', 'text'),
      'item_config', coalesce(v_itemspec -> 'config', '{}'::jsonb));
  end if;
  v_id := public.add_field(
    p_dataset, p_spec ->> 'name', v_type, v_cfg, p_parent, p_spec ->> 'key', p_position,
    p_spec ->> 'description', coalesce((p_spec ->> 'required')::boolean, false), p_batch);
  if v_type = 'object' then
    for v_child in select x from jsonb_array_elements(coalesce(p_spec -> 'children', '[]'::jsonb)) x loop
      perform public.import_add_field_spec(p_dataset, v_id, v_child, i, p_batch);
      i := i + 1;
    end loop;
  elsif v_type = 'list' and v_itemspec ->> 'type' = 'object' then
    select f.id into v_item from public.fields f where f.parent_field_id = v_id and f.key = '[]';
    for v_child in select x from jsonb_array_elements(coalesce(v_itemspec -> 'children', '[]'::jsonb)) x loop
      perform public.import_add_field_spec(p_dataset, v_item, v_child, i, p_batch);
      i := i + 1;
    end loop;
  end if;
  return v_id;
end $$;

create or replace function public.import_base_tables(p_base uuid, p_payload jsonb, p_batch_id uuid default null)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_batch   uuid;
  v_tables  jsonb := '{}'::jsonb;   -- table ref → dataset id
  v_ds      uuid;
  v_field   uuid;
  v_target  uuid;
  v_link    uuid;
  v_rows    integer := 0;
  v_links   integer := 0;
  t         jsonb;
  f         jsonb;
  l         jsonb;
  v_cfg     jsonb;
  i         integer;
  v_order   integer := 0;
begin
  if not public.can_edit_base_schema(p_base) then
    raise exception using errcode = '42501', message = 'Only base managers and owners can import tables.';
  end if;
  if jsonb_typeof(p_payload -> 'tables') is distinct from 'array' then
    raise exception 'An import needs a "tables" array.';
  end if;
  v_batch := public.begin_change_batch(coalesce(p_batch_id, gen_random_uuid()));
  create temp table if not exists import_refs (tbl text, ref text, id uuid) on commit drop;
  delete from import_refs where true;  -- pg_safeupdate (PostgREST) refuses a bare DELETE

  -- 1. tables + stored fields (links/computed wait for every table to exist)
  for t in select x from jsonb_array_elements(p_payload -> 'tables') x loop
    v_order := v_order + 1;
    -- tables made in one transaction share now(): step created_at so the
    -- tab order (created_at, id) follows the payload
    insert into public.datasets (title, base_id, kind, lifecycle, visibility, edit_policy, is_junction, created_at)
      values (coalesce(nullif(t ->> 'title', ''), 'Imported'), p_base, 'source', 'draft', 'members', 'open',
              coalesce((t ->> 'is_junction')::boolean, false), now() + make_interval(secs => v_order / 1000.0))
      returning id into v_ds;
    v_tables := v_tables || jsonb_build_object(t ->> 'ref', v_ds);
    i := 0;
    for f in select x from jsonb_array_elements(coalesce(t -> 'fields', '[]'::jsonb)) x loop
      if f ->> 'type' not in ('link', 'lookup', 'rollup', 'count') then
        perform public.import_add_field_spec(v_ds, null, f, i, v_batch);
      end if;
      i := i + 1;
    end loop;
    select fl.id into v_field from public.fields fl
      where fl.dataset_id = v_ds and fl.parent_field_id is null
        and fl.key = coalesce(t ->> 'primary', (t -> 'fields' -> 0 ->> 'key'));
    if v_field is null then
      -- no usable primary in the payload: a blank Name field
      v_field := public.add_field(v_ds, 'Name', 'text', '{}'::jsonb, null, null, -1, null, false, v_batch);
    end if;
    perform public.set_primary_field(v_ds, v_field, v_batch);
  end loop;

  -- 2. link fields, then computed fields (they name links)
  for t in select x from jsonb_array_elements(p_payload -> 'tables') x loop
    v_ds := (v_tables ->> (t ->> 'ref'))::uuid;
    i := 0;
    for f in select x from jsonb_array_elements(coalesce(t -> 'fields', '[]'::jsonb)) x loop
      if f ->> 'type' = 'link' then
        v_target := (v_tables ->> (f -> 'config' ->> 'target'))::uuid;
        if v_target is null then
          raise exception 'Link field "%" names an unknown table "%".', f ->> 'name', f -> 'config' ->> 'target';
        end if;
        v_cfg := (coalesce(f -> 'config', '{}'::jsonb) - 'target') || jsonb_build_object('target_dataset_id', v_target);
        perform public.add_field(v_ds, f ->> 'name', 'link', v_cfg, null, f ->> 'key', i, f ->> 'description', false, v_batch);
      end if;
      i := i + 1;
    end loop;
  end loop;
  for t in select x from jsonb_array_elements(p_payload -> 'tables') x loop
    v_ds := (v_tables ->> (t ->> 'ref'))::uuid;
    i := 0;
    for f in select x from jsonb_array_elements(coalesce(t -> 'fields', '[]'::jsonb)) x loop
      if f ->> 'type' in ('lookup', 'rollup', 'count') then
        select fl.id, (fl.config ->> 'target_dataset_id')::uuid into v_link, v_target
          from public.fields fl
          where fl.dataset_id = v_ds and fl.parent_field_id is null and fl.key = f -> 'config' ->> 'link';
        v_cfg := jsonb_build_object('link_field_id', v_link);
        if f ->> 'type' <> 'count' then
          v_cfg := v_cfg || jsonb_build_object('target_field_id', (
            select fl.id from public.fields fl
            where fl.dataset_id = v_target and fl.parent_field_id is null and fl.key = f -> 'config' ->> 'target'));
        end if;
        if f ->> 'type' = 'rollup' then
          v_cfg := v_cfg || jsonb_build_object('fn', coalesce(f -> 'config' ->> 'fn', 'count_values'));
        end if;
        perform public.add_field(v_ds, f ->> 'name', f ->> 'type', v_cfg, null, f ->> 'key', i, f ->> 'description', false, v_batch);
      end if;
      i := i + 1;
    end loop;
  end loop;

  -- 3. rows, in payload order (created_at steps keep the default sort stable)
  for t in select x from jsonb_array_elements(p_payload -> 'tables') x loop
    v_ds := (v_tables ->> (t ->> 'ref'))::uuid;
    insert into import_refs (tbl, ref, id)
      select t ->> 'ref', coalesce(r.x ->> 'ref', r.o::text), gen_random_uuid()
      from jsonb_array_elements(coalesce(t -> 'rows', '[]'::jsonb)) with ordinality r (x, o);
    insert into public.entries (id, dataset_id, data, created_at)
      select m.id, v_ds, coalesce(r.x -> 'data', '{}'::jsonb), now() + make_interval(secs => r.o / 1000000.0)
      from jsonb_array_elements(coalesce(t -> 'rows', '[]'::jsonb)) with ordinality r (x, o)
      join import_refs m on m.tbl = t ->> 'ref' and m.ref = coalesce(r.x ->> 'ref', r.o::text);
    v_rows := v_rows + jsonb_array_length(coalesce(t -> 'rows', '[]'::jsonb));
  end loop;

  -- 4. links (each a whole list, through set_links)
  for l in select x from jsonb_array_elements(coalesce(p_payload -> 'links', '[]'::jsonb)) x loop
    v_ds := (v_tables ->> (l ->> 'table'))::uuid;
    select fl.id into v_field from public.fields fl
      where fl.dataset_id = v_ds and fl.parent_field_id is null and fl.key = l ->> 'field' and fl.type = 'link';
    if v_field is null then
      raise exception 'Link "%" is not a link field of table "%".', l ->> 'field', l ->> 'table';
    end if;
    perform public.set_links(
      (select m.id from import_refs m where m.tbl = l ->> 'table' and m.ref = l ->> 'from'),
      v_field,
      array(
        select m.id
        from jsonb_array_elements_text(coalesce(l -> 'to', '[]'::jsonb)) with ordinality x (ref, o)
        join import_refs m on m.ref = x.ref
          and m.tbl = (select tt.x ->> 'ref' from jsonb_array_elements(p_payload -> 'tables') tt (x)
                       where (v_tables ->> (tt.x ->> 'ref'))::uuid = (
                         select (fl.config ->> 'target_dataset_id')::uuid from public.fields fl where fl.id = v_field))
        order by x.o
      ),
      v_batch);
    v_links := v_links + 1;
  end loop;

  -- 5. one summary note for the activity feed
  insert into public.change_log (base_id, op, after, batch_id)
    values (p_base, 'schema',
            jsonb_build_object('import', jsonb_build_object(
              'tables', jsonb_array_length(p_payload -> 'tables'), 'rows', v_rows, 'links', v_links)),
            v_batch);

  return jsonb_build_object('tables', v_tables, 'rows', v_rows, 'links', v_links, 'batch_id', v_batch);
end $$;

revoke execute on function public.import_base_tables(uuid, jsonb, uuid) from public, anon;
grant execute on function public.import_base_tables(uuid, jsonb, uuid) to authenticated, service_role;
revoke execute on function public.import_add_field_spec(uuid, uuid, jsonb, double precision, uuid) from public, anon, authenticated;
