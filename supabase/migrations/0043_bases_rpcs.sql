-- 0043_bases_rpcs.sql — Bases phase 1 (#372), design docs/bases-design.md §3.3/§8/§9.
--
-- Schema RPCs (SECURITY DEFINER, manager+ via can_edit_base_schema):
--   create_base_table(base, title, primary_name?, batch?)        → dataset id
--   add_field(dataset, name, type, config?, parent?, key?, position?,
--             description?, required?, batch?)                    → field id
--   rename_field(field, name, batch?)
--   update_field(field, description?, required?, config?, schema_extras?, batch?)
--   change_field_type(field, type, config?, batch?)   (coerces every row)
--   move_field(field, position, batch?)
--   set_primary_field(dataset, field, batch?)
--   delete_field(field, batch?)                       (strips row data)
-- Data RPCs (SECURITY INVOKER: entries/record_links RLS = contributor+):
--   set_cell(entry, path text[], value jsonb, batch?)            → new data
--   set_cells(changes jsonb [{entry, path, value}], batch?)      → count
--   set_links(entry, field, to uuid[], batch?)
-- Read:
--   table_rows(dataset, filters?, sort?, cursor?, limit?, fields?, layout?,
--              with_total?)                                       → jsonb page
-- Every write goes through the 0041 change_log triggers; p_batch_id groups
-- several calls into one batch (one undo step).

-- ---------------------------------------------------------------------------
-- Internal helpers
-- ---------------------------------------------------------------------------
create or replace function public.field_slug(p_name text)
returns text
language sql
immutable
set search_path = public, extensions
as $$
  select coalesce(nullif(btrim(regexp_replace(lower(p_name), '[^a-z0-9]+', '_', 'g'), '_'), ''), 'field')
$$;

create or replace function public.field_unique_key(p_dataset uuid, p_parent uuid, p_name text)
returns text
language plpgsql
stable
set search_path = public, extensions
as $$
declare
  v_base text := public.field_slug(p_name);
  v_key  text := v_base;
  i      integer := 1;
begin
  while exists (
    select 1 from public.fields f
    where f.dataset_id = p_dataset and f.parent_field_id is not distinct from p_parent and f.key = v_key
  ) loop
    i := i + 1;
    v_key := v_base || '_' || i;
  end loop;
  return v_key;
end $$;

create or replace function public.bases_assert_schema(p_dataset uuid)
returns uuid
language plpgsql
stable
security definer
set search_path = public, extensions
as $$
declare
  v_base uuid;
begin
  select d.base_id into v_base from public.datasets d where d.id = p_dataset;
  if v_base is null then
    raise exception 'Not a base table.';
  end if;
  if not public.can_edit_base_schema(v_base) then
    raise exception using errcode = '42501',
      message = 'Only base managers and owners can change tables and fields.';
  end if;
  return v_base;
end $$;

-- Values present at a (possibly list-crossing) path.
create or replace function public.jsonb_values_at(p_data jsonb, p_path text[])
returns setof jsonb
language plpgsql
immutable
set search_path = public, extensions
as $$
declare
  el jsonb;
begin
  if p_data is null then
    return;
  end if;
  if cardinality(p_path) = 0 then
    return next p_data;
    return;
  end if;
  if p_path[1] = '[]' then
    if jsonb_typeof(p_data) = 'array' then
      for el in select x from jsonb_array_elements(p_data) x loop
        return query select * from public.jsonb_values_at(el, p_path[2:]);
      end loop;
    end if;
  elsif jsonb_typeof(p_data) = 'object' and p_data ? p_path[1] then
    return query select * from public.jsonb_values_at(p_data -> p_path[1], p_path[2:]);
  end if;
end $$;

-- Coercion + select-option filtering (when config carries `options`).
create or replace function public.field_coerce_for(p_value jsonb, p_type text, p_config jsonb)
returns jsonb
language plpgsql
immutable
set search_path = public, extensions
as $$
declare
  v    jsonb := public.field_coerce(p_value, p_type, p_config);
  vals jsonb;
begin
  if v is null or p_type not in ('single_select', 'multi_select') or not (p_config ? 'options') then
    return v;
  end if;
  select coalesce(jsonb_agg(o -> 'value'), '[]'::jsonb) into vals
    from jsonb_array_elements(p_config -> 'options') o;
  if p_type = 'single_select' then
    return case when vals @> jsonb_build_array(v) then v end;
  end if;
  select jsonb_agg(x order by ord) into v
    from jsonb_array_elements(v) with ordinality a (x, ord)
    where vals @> jsonb_build_array(x);
  return v;
end $$;

-- Rewrite / remove the value at a path (list items as '[]').
-- p_op 'remove' drops the key; 'coerce' converts the value with
-- field_coerce_for (NULL results drop the key / the list item's value).
create or replace function public.jsonb_rewrite_at(
  p_data jsonb, p_path text[], p_op text, p_type text default null, p_config jsonb default null
)
returns jsonb
language plpgsql
immutable
set search_path = public, extensions
as $$
declare
  k  text := p_path[1];
  v  jsonb;
  nv jsonb;
begin
  if p_data is null or cardinality(p_path) = 0 then
    return p_data;
  end if;
  if k = '[]' then
    if jsonb_typeof(p_data) <> 'array' then
      return p_data;
    end if;
    if cardinality(p_path) = 1 then
      if p_op = 'remove' then
        return '[]'::jsonb;
      end if;
      return coalesce((
        select jsonb_agg(coalesce(public.field_coerce_for(x, p_type, p_config), 'null'::jsonb) order by ord)
        from jsonb_array_elements(p_data) with ordinality a (x, ord)
      ), '[]'::jsonb);
    end if;
    return coalesce((
      select jsonb_agg(public.jsonb_rewrite_at(x, p_path[2:], p_op, p_type, p_config) order by ord)
      from jsonb_array_elements(p_data) with ordinality a (x, ord)
    ), '[]'::jsonb);
  end if;
  if jsonb_typeof(p_data) <> 'object' or not (p_data ? k) then
    return p_data;
  end if;
  v := p_data -> k;
  if cardinality(p_path) = 1 then
    if p_op = 'remove' then
      return p_data - k;
    end if;
    nv := public.field_coerce_for(v, p_type, p_config);
    return case when nv is null then p_data - k else jsonb_set(p_data, array[k], nv) end;
  end if;
  return jsonb_set(p_data, array[k], public.jsonb_rewrite_at(v, p_path[2:], p_op, p_type, p_config));
end $$;

create or replace function public.jsonb_set_deep(p_data jsonb, p_path text[], p_value jsonb)
returns jsonb
language plpgsql
immutable
set search_path = public, extensions
as $$
declare
  d jsonb := coalesce(p_data, '{}'::jsonb);
  i integer;
begin
  for i in 1 .. cardinality(p_path) - 1 loop
    if jsonb_typeof(d #> p_path[1:i]) is distinct from 'object' then
      d := jsonb_set(d, p_path[1:i], '{}'::jsonb, true);
    end if;
  end loop;
  return jsonb_set(d, p_path, p_value, true);
end $$;

-- Validates/normalises a field config for its type. Raises on bad input.
create or replace function public.field_config_check(
  p_dataset uuid, p_type text, p_config jsonb, p_field uuid default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, extensions
as $$
declare
  c      jsonb := coalesce(p_config, '{}'::jsonb);
  v_base uuid;
  link   public.fields;
  tgt    public.fields;
begin
  if jsonb_typeof(c) <> 'object' then
    raise exception 'Field config must be a JSON object.';
  end if;
  select d.base_id into v_base from public.datasets d where d.id = p_dataset;

  if c ? 'nullable' and jsonb_typeof(c -> 'nullable') <> 'boolean' then
    raise exception 'config.nullable must be a boolean.';
  end if;

  if p_type in ('single_select', 'multi_select') then
    c := jsonb_set(c, '{options}', coalesce(c -> 'options', '[]'::jsonb));
    if jsonb_typeof(c -> 'options') <> 'array'
       or exists (
         select 1 from jsonb_array_elements(c -> 'options') o
         where jsonb_typeof(o) <> 'object' or jsonb_typeof(o -> 'value') is distinct from 'string'
       ) then
      raise exception 'config.options must be an array of {value: string, color?}.';
    end if;
    if (select count(distinct o -> 'value') <> count(*) from jsonb_array_elements(c -> 'options') o) then
      raise exception 'Select option values must be unique.';
    end if;
  elsif p_type = 'link' then
    if not exists (
      select 1 from public.datasets d
      where d.id = (c ->> 'target_dataset_id')::uuid and d.base_id = v_base
    ) then
      raise exception 'config.target_dataset_id must be a table in the same base.';
    end if;
  elsif p_type in ('lookup', 'rollup', 'count') then
    select * into link from public.fields
      where id = (c ->> 'link_field_id')::uuid and dataset_id = p_dataset
        and parent_field_id is null and type = 'link';
    if link.id is null then
      raise exception 'config.link_field_id must be a link field on this table.';
    end if;
    if p_type in ('lookup', 'rollup') then
      select * into tgt from public.fields
        where id = (c ->> 'target_field_id')::uuid
          and dataset_id = (link.config ->> 'target_dataset_id')::uuid
          and parent_field_id is null;
      if tgt.id is null or public.field_storage(tgt.type) <> 'data' then
        raise exception 'config.target_field_id must be a stored top-level field of the linked table.';
      end if;
    end if;
    if p_type = 'rollup' and coalesce(c ->> 'fn', '') not in (
      'sum', 'avg', 'min', 'max', 'count_values', 'count_unique', 'array_unique',
      'concat', 'earliest', 'latest'
    ) then
      raise exception 'config.fn must be one of sum, avg, min, max, count_values, count_unique, array_unique, concat, earliest, latest.';
    end if;
  end if;
  return c;
end $$;

-- ---------------------------------------------------------------------------
-- Schema RPCs
-- ---------------------------------------------------------------------------
create or replace function public.add_field(
  p_dataset     uuid,
  p_name        text,
  p_type        text,
  p_config      jsonb default '{}'::jsonb,
  p_parent      uuid default null,
  p_key         text default null,
  p_position    double precision default null,
  p_description text default null,
  p_required    boolean default false,
  p_batch_id    uuid default null
)
returns uuid
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_base     uuid := public.bases_assert_schema(p_dataset);
  v_parent   public.fields;
  v_key      text;
  v_pos      double precision;
  v_config   jsonb;
  v_id       uuid;
  v_inv_id   uuid;
  v_target   uuid;
  v_inv_name text;
  v_item     text;
begin
  perform public.begin_change_batch(p_batch_id);
  if p_parent is not null then
    select * into v_parent from public.fields where id = p_parent and dataset_id = p_dataset;
    if v_parent.id is null then
      raise exception 'Parent field not found on this table.';
    end if;
  end if;

  v_config := public.field_config_check(p_dataset, p_type, p_config);
  v_key := case
    when v_parent.type = 'list' then '[]'
    else coalesce(p_key, public.field_unique_key(p_dataset, p_parent, p_name))
  end;
  select coalesce(p_position, max(f.position) + 1, 0) into v_pos
    from public.fields f
    where f.dataset_id = p_dataset and f.parent_field_id is not distinct from p_parent;

  if p_type = 'link' then
    v_target := (v_config ->> 'target_dataset_id')::uuid;
    v_inv_name := coalesce(
      nullif(v_config ->> 'inverse_name', ''),
      (select d.title from public.datasets d where d.id = p_dataset)
    );
    v_config := jsonb_build_object(
      'target_dataset_id', v_target,
      'allow_multiple', coalesce(v_config -> 'allow_multiple', 'true'::jsonb)
    );
    insert into public.fields (dataset_id, parent_field_id, key, name, type, config, position, required, description)
      values (p_dataset, null, v_key, p_name, 'link', v_config, v_pos, p_required, p_description)
      returning id into v_id;
    insert into public.fields (dataset_id, key, name, type, config, position)
      values (
        v_target,
        public.field_unique_key(v_target, null, v_inv_name),
        v_inv_name,
        'link',
        jsonb_build_object(
          'target_dataset_id', p_dataset,
          'is_inverse', true,
          'inverse_field_id', v_id,
          'allow_multiple', coalesce(p_config -> 'inverse_allow_multiple', 'true'::jsonb)
        ),
        (select coalesce(max(f.position) + 1, 0) from public.fields f
          where f.dataset_id = v_target and f.parent_field_id is null)
      )
      returning id into v_inv_id;
    update public.fields set config = config || jsonb_build_object('inverse_field_id', v_inv_id)
      where id = v_id;
    return v_id;
  end if;

  v_item := v_config ->> 'item_type';
  if p_type = 'list' then
    v_config := v_config - 'item_type';
  end if;
  insert into public.fields (dataset_id, parent_field_id, key, name, type, config, position, required, description)
    values (p_dataset, p_parent, v_key, p_name, p_type, v_config, v_pos, p_required, p_description)
    returning id into v_id;
  if p_type = 'list' and v_item is not null then
    insert into public.fields (dataset_id, parent_field_id, key, name, type, config, position)
      values (p_dataset, v_id, '[]', 'Item', v_item,
              public.field_config_check(p_dataset, v_item, coalesce(p_config -> 'item_config', '{}'::jsonb)), 0);
    update public.fields set config = config - 'item_config' where id = v_id;
  end if;
  return v_id;
end $$;

create or replace function public.create_base_table(
  p_base uuid, p_title text, p_primary_name text default 'Name', p_batch_id uuid default null
)
returns uuid
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_dataset uuid;
  v_field   uuid;
begin
  if not public.can_edit_base_schema(p_base) then
    raise exception using errcode = '42501',
      message = 'Only base managers and owners can add tables.';
  end if;
  perform public.begin_change_batch(p_batch_id);
  insert into public.datasets (title, base_id, kind, lifecycle, visibility, edit_policy)
    values (p_title, p_base, 'source', 'draft', 'members', 'open')
    returning id into v_dataset;
  insert into public.fields (dataset_id, key, name, type, position)
    values (v_dataset, public.field_slug(p_primary_name), p_primary_name, 'text', 0)
    returning id into v_field;
  update public.datasets set primary_field_id = v_field where id = v_dataset;
  return v_dataset;
end $$;

create or replace function public.rename_field(p_field uuid, p_name text, p_batch_id uuid default null)
returns void
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  f public.fields;
begin
  select * into f from public.fields where id = p_field;
  if f.id is null then
    raise exception 'Field not found.';
  end if;
  perform public.bases_assert_schema(f.dataset_id);
  perform public.begin_change_batch(p_batch_id);
  update public.fields set name = p_name where id = p_field;
end $$;

create or replace function public.move_field(p_field uuid, p_position double precision, p_batch_id uuid default null)
returns void
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  f public.fields;
begin
  select * into f from public.fields where id = p_field;
  if f.id is null then
    raise exception 'Field not found.';
  end if;
  perform public.bases_assert_schema(f.dataset_id);
  perform public.begin_change_batch(p_batch_id);
  update public.fields set position = p_position where id = p_field;
end $$;

create or replace function public.set_primary_field(p_dataset uuid, p_field uuid, p_batch_id uuid default null)
returns void
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  f public.fields;
begin
  perform public.bases_assert_schema(p_dataset);
  select * into f from public.fields
    where id = p_field and dataset_id = p_dataset and parent_field_id is null;
  if f.id is null or f.type not in (
    'text', 'long_text', 'number', 'currency', 'percent', 'integer', 'year',
    'single_select', 'date', 'datetime', 'url', 'email', 'phone'
  ) then
    raise exception 'The primary field must be a top-level text, number, date or single-select field.';
  end if;
  perform public.begin_change_batch(p_batch_id);
  update public.datasets set primary_field_id = p_field where id = p_dataset;
end $$;

-- Rewrite every row's value at the field's path with the field's CURRENT type/config.
create or replace function public.field_rewrite_rows(p_field uuid)
returns void
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  f      public.fields;
  v_path text[] := public.field_path(p_field);
begin
  select * into f from public.fields where id = p_field;
  update public.entries e
    set data = public.jsonb_rewrite_at(e.data, v_path, 'coerce', f.type, f.config)
    where e.dataset_id = f.dataset_id
      and e.data ? v_path[1]
      and public.jsonb_rewrite_at(e.data, v_path, 'coerce', f.type, f.config) is distinct from e.data;
end $$;

create or replace function public.update_field(
  p_field         uuid,
  p_description   text default null,
  p_required      boolean default null,
  p_config        jsonb default null,
  p_schema_extras jsonb default null,
  p_batch_id      uuid default null
)
returns void
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  f        public.fields;
  v_config jsonb;
begin
  select * into f from public.fields where id = p_field;
  if f.id is null then
    raise exception 'Field not found.';
  end if;
  perform public.bases_assert_schema(f.dataset_id);
  perform public.begin_change_batch(p_batch_id);
  v_config := f.config;
  if p_config is not null then
    v_config := public.field_config_check(f.dataset_id, f.type, p_config, f.id);
    if f.type = 'link' then
      -- The pairing is structural: only allow_multiple is editable here.
      v_config := f.config || jsonb_build_object(
        'allow_multiple', coalesce(p_config -> 'allow_multiple', f.config -> 'allow_multiple', 'true'::jsonb)
      );
    end if;
  end if;
  update public.fields set
    description = case when p_description is null then description else nullif(p_description, '') end,
    required = coalesce(p_required, required),
    config = v_config,
    schema_extras = coalesce(p_schema_extras, schema_extras)
    where id = p_field;
  if p_config is not null and f.type in ('single_select', 'multi_select') then
    perform public.field_rewrite_rows(p_field);
  end if;
end $$;

create or replace function public.change_field_type(
  p_field uuid, p_type text, p_config jsonb default null, p_batch_id uuid default null
)
returns void
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  f        public.fields;
  v_path   text[];
  v_config jsonb;
begin
  select * into f from public.fields where id = p_field;
  if f.id is null then
    raise exception 'Field not found.';
  end if;
  perform public.bases_assert_schema(f.dataset_id);
  if public.field_storage(f.type) <> 'data' or public.field_storage(p_type) <> 'data' then
    raise exception 'Link, computed, system and location fields cannot change type; delete the field and add a new one.';
  end if;
  perform public.begin_change_batch(p_batch_id);
  v_path := public.field_path(p_field);

  -- object/list → json keeps the data as-is; its children are dropped from the
  -- definition only (not via delete_field, which would strip the data).
  if f.type in ('object', 'list') and p_type = 'json' then
    delete from public.fields where parent_field_id = p_field;
  end if;

  v_config := coalesce(p_config, case when p_type = f.type then f.config else
    (select coalesce(jsonb_object_agg(k, f.config -> k), '{}'::jsonb)
       from unnest(array['nullable', 'precision', 'currency']) k where f.config ? k) end);
  -- Selects without explicit options take the distinct coerced values.
  if p_type in ('single_select', 'multi_select') and not (v_config ? 'options') then
    v_config := v_config || jsonb_build_object('options', coalesce((
      select jsonb_agg(jsonb_build_object('value', val) order by val collate "C")
      from (
        select distinct x #>> '{}' as val
        from public.entries e
        cross join lateral public.jsonb_values_at(e.data, v_path) cv
        cross join lateral (
          select public.field_coerce(cv, p_type, '{}'::jsonb) as c
        ) cc
        cross join lateral jsonb_array_elements(
          case when jsonb_typeof(cc.c) = 'array' then cc.c else jsonb_build_array(cc.c) end
        ) x
        where e.dataset_id = f.dataset_id and cc.c is not null and jsonb_typeof(x) = 'string'
      ) d
    ), '[]'::jsonb));
  end if;
  v_config := public.field_config_check(f.dataset_id, p_type, v_config, f.id);

  update public.fields set type = p_type, config = v_config where id = p_field;
  perform public.field_rewrite_rows(p_field);
end $$;

create or replace function public.delete_field(p_field uuid, p_batch_id uuid default null)
returns void
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  f       public.fields;
  v_path  text[];
  v_pair  uuid[];
  dep     uuid;
begin
  select * into f from public.fields where id = p_field;
  if f.id is null then
    raise exception 'Field not found.';
  end if;
  perform public.bases_assert_schema(f.dataset_id);
  if exists (select 1 from public.datasets d where d.primary_field_id = p_field) then
    raise exception 'The primary field cannot be deleted; make another field primary first.';
  end if;
  if f.key = '[]' then
    raise exception 'A list''s item definition goes with the list; delete or retype the list instead.';
  end if;
  perform public.begin_change_batch(p_batch_id);

  if f.type = 'link' then
    v_pair := array[f.id, (f.config ->> 'inverse_field_id')::uuid];
    -- Computed fields reading either side go first.
    for dep in
      select c.id from public.fields c
      where c.type in ('lookup', 'rollup', 'count') and (c.config ->> 'link_field_id')::uuid = any (v_pair)
    loop
      delete from public.fields where id = dep;
    end loop;
    if exists (select 1 from public.datasets d where d.primary_field_id = any (v_pair)) then
      raise exception 'The primary field cannot be deleted.';
    end if;
    -- Canonical first so its record_links cascade while both rows exist.
    delete from public.fields
      where id = any (v_pair) and coalesce(config -> 'is_inverse', 'false'::jsonb) = 'false'::jsonb;
    delete from public.fields where id = any (v_pair);
    return;
  end if;

  for dep in
    select c.id from public.fields c
    where c.type in ('lookup', 'rollup') and (c.config ->> 'target_field_id')::uuid = p_field
  loop
    delete from public.fields where id = dep;
  end loop;

  if public.field_storage(f.type) = 'data' then
    v_path := public.field_path(p_field);
    update public.entries e
      set data = public.jsonb_rewrite_at(e.data, v_path, 'remove')
      where e.dataset_id = f.dataset_id
        and e.data ? v_path[1]
        and public.jsonb_rewrite_at(e.data, v_path, 'remove') is distinct from e.data;
  end if;
  delete from public.fields where id = p_field;
end $$;

-- ---------------------------------------------------------------------------
-- Data RPCs (invoker: RLS is the gate)
-- ---------------------------------------------------------------------------

-- Select options a cell write needs: manager+ always; contributors only when
-- the field sets config.contributors_can_add_options (§9).
create or replace function public.field_add_select_options(p_field uuid, p_values jsonb)
returns void
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  f      public.fields;
  v_base uuid;
  v_new  jsonb;
begin
  select * into f from public.fields where id = p_field;
  select d.base_id into v_base from public.datasets d where d.id = f.dataset_id;
  select coalesce(jsonb_agg(jsonb_build_object('value', x) order by ord), '[]'::jsonb) into v_new
    from (
      select x, min(ord) as ord
      from jsonb_array_elements(p_values) with ordinality a (x, ord)
      where jsonb_typeof(x) = 'string'
        and not exists (
          select 1 from jsonb_array_elements(coalesce(f.config -> 'options', '[]'::jsonb)) o
          where o -> 'value' = a.x
        )
      group by x
    ) n;
  if v_new = '[]'::jsonb then
    return;
  end if;
  if not (
    public.can_edit_base_schema(v_base)
    or (
      coalesce(f.config -> 'contributors_can_add_options', 'false'::jsonb) = 'true'::jsonb
      and public.can_edit_base_data(v_base)
    )
  ) then
    raise exception using errcode = '42501',
      message = format('"%s" is not an option of %s, and only managers can add options.',
                       v_new -> 0 ->> 'value', f.name);
  end if;
  update public.fields
    set config = jsonb_set(config, '{options}', coalesce(config -> 'options', '[]'::jsonb) || v_new)
    where id = p_field;
end $$;

create or replace function public.set_cell(
  p_entry uuid, p_path text[], p_value jsonb, p_batch_id uuid default null
)
returns jsonb
language plpgsql
set search_path = public, extensions
as $$
declare
  v_dataset uuid;
  v_data    jsonb;
  v_base    uuid;
  f         public.fields;
  v_next    public.fields;
  v_seg     text;
  v_new     jsonb;
  v_count   integer;
begin
  if p_path is null or cardinality(p_path) = 0 then
    raise exception 'set_cell needs a field path.';
  end if;
  select e.dataset_id, e.data into v_dataset, v_data from public.entries e where e.id = p_entry;
  if v_dataset is null then
    raise exception 'Row not found.';
  end if;
  v_base := public.dataset_base(v_dataset);
  if v_base is null then
    raise exception 'Not a base table.';
  end if;
  if not public.can_edit_base_data(v_base) then
    raise exception using errcode = '42501', message = 'You can view this base but not edit its data.';
  end if;
  perform public.begin_change_batch(p_batch_id);

  select * into f from public.fields
    where dataset_id = v_dataset and parent_field_id is null and key = p_path[1];
  foreach v_seg in array p_path[2:] loop
    exit when f.id is null;
    if f.type <> 'object' then
      raise exception 'Path % goes inside a % field; set the whole value instead.', p_path, f.type;
    end if;
    select * into v_next from public.fields where parent_field_id = f.id and key = v_seg;
    f := v_next;
    v_next := null;
  end loop;
  if f.id is null then
    raise exception 'Unknown field path %.', p_path;
  end if;
  if public.field_storage(f.type) <> 'data' then
    raise exception 'Field "%" is a % field; it is not set through cells.', f.name, f.type;
  end if;

  if p_value is not null and jsonb_typeof(p_value) <> 'null' then
    if f.type = 'single_select' and jsonb_typeof(p_value) = 'string' then
      perform public.field_add_select_options(f.id, jsonb_build_array(p_value));
    elsif f.type = 'multi_select' and jsonb_typeof(p_value) = 'array' then
      perform public.field_add_select_options(f.id, p_value);
    end if;
    v_new := public.jsonb_set_deep(v_data, p_path, p_value);
  else
    v_new := v_data #- p_path;
  end if;

  update public.entries set data = v_new where id = p_entry;
  get diagnostics v_count = row_count;
  if v_count = 0 then
    raise exception using errcode = '42501', message = 'You cannot edit this row.';
  end if;
  return v_new;
end $$;

create or replace function public.set_cells(p_changes jsonb, p_batch_id uuid default null)
returns integer
language plpgsql
set search_path = public, extensions
as $$
declare
  v_batch uuid := public.begin_change_batch(p_batch_id);
  ch      jsonb;
  n       integer := 0;
begin
  if jsonb_typeof(p_changes) <> 'array' then
    raise exception 'set_cells takes an array of {entry, path, value}.';
  end if;
  for ch in select x from jsonb_array_elements(p_changes) x loop
    perform public.set_cell(
      (ch ->> 'entry')::uuid,
      array(select jsonb_array_elements_text(ch -> 'path')),
      ch -> 'value',
      v_batch
    );
    n := n + 1;
  end loop;
  return n;
end $$;

create or replace function public.set_links(
  p_entry uuid, p_field uuid, p_to uuid[], p_batch_id uuid default null
)
returns void
language plpgsql
set search_path = public, extensions
as $$
declare
  v_dataset  uuid;
  v_base     uuid;
  v_canon    uuid;
  v_reversed boolean;
  v_field_ds uuid;
  v_single   boolean;
  v_to       uuid[];
  x          uuid;
  i          integer := 0;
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
  select coalesce(f.config -> 'allow_multiple', 'true'::jsonb) = 'false'::jsonb into v_single
    from public.fields f where f.id = v_canon;

  if not v_reversed then
    if v_single and cardinality(v_to) > 1 then
      raise exception 'This field links to at most one record.';
    end if;
    delete from public.record_links
      where field_id = v_canon and from_entry = p_entry and not (to_entry = any (v_to));
    foreach x in array v_to loop
      i := i + 1;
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
-- table_rows
-- ---------------------------------------------------------------------------

-- jsonpath for a list of keys / '[]' markers.
create or replace function public.table_rows_jsonpath(p_segs text[])
returns text
language sql
immutable
set search_path = public, extensions
as $$
  select '$' || coalesce(string_agg(
    case when s = '[]' then '[*]'
      else '."' || replace(replace(s, '\', '\\'), '"', '\"') || '"' end,
    '' order by o), '')
  from unnest(p_segs) with ordinality u (s, o)
$$;

-- FROM ... WHERE fragment joining a link field's linked rows (alias t, rl) for
-- the row alias p_alias, plus its ORDER BY list.
create or replace function public.table_rows_link_join(p_field uuid, p_alias text, out from_sql text, out order_sql text)
language plpgsql
stable
set search_path = public, extensions
as $$
declare
  v_canon    uuid;
  v_reversed boolean;
begin
  select lc.canonical_id, lc.reversed into v_canon, v_reversed from public.link_canonical(p_field) lc;
  if not v_reversed then
    from_sql := format(
      'public.record_links rl join public.entries t on t.id = rl.to_entry where rl.field_id = %L and rl.from_entry = %s.id',
      v_canon, p_alias);
    order_sql := 'rl.position, rl.id';
  else
    from_sql := format(
      'public.record_links rl join public.entries t on t.id = rl.from_entry where rl.field_id = %L and rl.to_entry = %s.id',
      v_canon, p_alias);
    order_sql := 'rl.inverse_position, rl.created_at, rl.id';
  end if;
end $$;

-- The label expression of a linked row t (its table's primary field as text).
create or replace function public.table_rows_label_sql(p_dataset uuid)
returns text
language sql
stable
set search_path = public, extensions
as $$
  select coalesce(
    (select format('(t.data ->> %L)', f.key)
       from public.datasets d join public.fields f on f.id = d.primary_field_id
       where d.id = p_dataset),
    't.id::text'
  )
$$;

-- An expression (alias p_alias) for a computed (lookup/rollup/count) field:
-- lookup → jsonb array, rollup/count → jsonb scalar.
create or replace function public.table_rows_computed_sql(p_field public.fields, p_alias text)
returns text
language plpgsql
stable
set search_path = public, extensions
as $$
declare
  j      record;
  tgt    public.fields;
  v_ok   text := 'cv is not null and jsonb_typeof(cv) <> ''null''';
begin
  select * into j from public.table_rows_link_join((p_field.config ->> 'link_field_id')::uuid, p_alias);
  if p_field.type = 'count' then
    return format('(select to_jsonb(count(*)) from %s)', j.from_sql);
  end if;
  select * into tgt from public.fields where id = (p_field.config ->> 'target_field_id')::uuid;
  if p_field.type = 'lookup' then
    return format(
      '(select coalesce(jsonb_agg(t.data -> %L order by %s) filter (where t.data ? %L), ''[]''::jsonb) from %s)',
      tgt.key, j.order_sql, tgt.key, j.from_sql);
  end if;
  -- rollup over the linked rows' values (arrays flattened)
  return format(
    '(select %s from (select cv from (select t.data from %s) t, lateral jsonb_array_elements(case when jsonb_typeof(t.data -> %L) = ''array'' then t.data -> %L else jsonb_build_array(t.data -> %L) end) cv) vals)',
    case p_field.config ->> 'fn'
      when 'sum' then format('to_jsonb(coalesce(sum((cv #>> ''{}'')::numeric) filter (where jsonb_typeof(cv) = ''number''), 0))')
      when 'avg' then 'to_jsonb(avg((cv #>> ''{}'')::numeric) filter (where jsonb_typeof(cv) = ''number''))'
      when 'min' then 'to_jsonb(min((cv #>> ''{}'')::numeric) filter (where jsonb_typeof(cv) = ''number''))'
      when 'max' then 'to_jsonb(max((cv #>> ''{}'')::numeric) filter (where jsonb_typeof(cv) = ''number''))'
      when 'count_values' then format('to_jsonb(count(*) filter (where %s))', v_ok)
      when 'count_unique' then format('to_jsonb(count(distinct cv) filter (where %s))', v_ok)
      when 'array_unique' then format('coalesce(jsonb_agg(distinct cv) filter (where %s), ''[]''::jsonb)', v_ok)
      when 'concat' then format('to_jsonb(string_agg(cv #>> ''{}'', '', '') filter (where %s))', v_ok)
      when 'earliest' then 'to_jsonb(min(cv #>> ''{}'') filter (where jsonb_typeof(cv) = ''string''))'
      when 'latest' then 'to_jsonb(max(cv #>> ''{}'') filter (where jsonb_typeof(cv) = ''string''))'
    end,
    j.from_sql, tgt.key, tgt.key, tgt.key);
end $$;

-- Resolve a dot path for row alias p_alias.
--   p_mode 'set'   → a subquery text "select v from ..." yielding each value
--   p_mode 'first' → a scalar jsonb expression (sorting)
-- Paths: stored fields with dots into objects and '[]' into lists
-- (`specs.range_km`, `links[].url`); a link field (labels) or
-- `link.target_key...` (values on the linked rows); lookup/rollup/count by
-- key; `_id`, `_created_at`, `_updated_at` for the row's own columns.
create or replace function public.table_rows_path_sql(
  p_dataset uuid, p_path text, p_mode text, p_alias text, p_ids boolean default false
)
returns text
language plpgsql
stable
set search_path = public, extensions
as $$
declare
  v_segs   text[] := string_to_array(p_path, '.');
  v_first  text;
  v_keys   text[] := '{}';
  f        public.fields;
  v_next   public.fields;
  v_seg    text;
  v_list   boolean;
  j        record;
  v_tds    uuid;
  v_sub    text;
  v_expr   text;
  i        integer;
begin
  if p_path is null or p_path = '' then
    raise exception 'Empty field path.';
  end if;
  if p_path in ('_id', '_created_at', '_updated_at') then
    v_expr := case p_path
      when '_id' then format('to_jsonb(%s.id::text)', p_alias)
      when '_created_at' then format('to_jsonb(%s.created_at)', p_alias)
      else format('to_jsonb(%s.updated_at)', p_alias)
    end;
    return case when p_mode = 'set' then 'select ' || v_expr || ' as v' else v_expr end;
  end if;

  v_first := v_segs[1];
  v_list := v_first like '%[]';
  select * into f from public.fields
    where dataset_id = p_dataset and parent_field_id is null and key = regexp_replace(v_first, '\[\]$', '');
  if f.id is null then
    raise exception 'Unknown field path "%".', p_path;
  end if;

  if f.type = 'link' then
    select * into j from public.table_rows_link_join(f.id, p_alias);
    v_tds := (f.config ->> 'target_dataset_id')::uuid;
    if cardinality(v_segs) = 1 then
      v_expr := case when p_ids then 'to_jsonb(t.id::text)'
        else format('to_jsonb(%s)', public.table_rows_label_sql(v_tds)) end;
      if p_mode = 'set' then
        return format('select %s as v from %s', v_expr, j.from_sql);
      end if;
      return format('(select %s from %s order by %s limit 1)', v_expr, j.from_sql, j.order_sql);
    end if;
    -- one hop into the linked table
    -- (the join's WHERE stays inside a derived table so the lateral can follow)
    v_sub := public.table_rows_path_sql(v_tds, array_to_string(v_segs[2:], '.'), 'set', 't');
    if p_mode = 'set' then
      return format('select x.v from (select t.* from %s) t, lateral (%s) x', j.from_sql, v_sub);
    end if;
    return format(
      '(select x.v from (select t.*, row_number() over (order by %s) as link_ord from %s) t, lateral (%s) x order by t.link_ord limit 1)',
      j.order_sql, j.from_sql, v_sub);
  end if;

  if public.field_storage(f.type) = 'computed' then
    if cardinality(v_segs) > 1 then
      raise exception 'Path "%" goes inside a computed field.', p_path;
    end if;
    v_expr := public.table_rows_computed_sql(f, p_alias);
    if p_mode = 'set' then
      if f.type = 'lookup' then
        return format('select x as v from jsonb_array_elements(%s) x', v_expr);
      end if;
      return format('select %s as v', v_expr);
    end if;
    return v_expr;
  end if;

  if public.field_storage(f.type) = 'system' then
    v_expr := case f.type
      when 'created_time' then format('to_jsonb(%s.created_at)', p_alias)
      when 'updated_time' then format('to_jsonb(%s.updated_at)', p_alias)
      when 'created_by' then format('to_jsonb(%s.created_by)', p_alias)
      else format('to_jsonb(%s.updated_by)', p_alias)
    end;
    return case when p_mode = 'set' then 'select ' || v_expr || ' as v' else v_expr end;
  end if;

  if public.field_storage(f.type) <> 'data' then
    raise exception 'Field "%" cannot be filtered or sorted.', f.name;
  end if;

  -- Stored: walk the tree, building key/'[]' segments.
  v_keys := array[f.key];
  if v_list then
    v_keys := v_keys || '[]'::text;
  end if;
  for i in 2 .. cardinality(v_segs) loop
    v_seg := v_segs[i];
    if f.type = 'list' then
      -- implicit item step when the user wrote `links.url`
      if not (v_keys[cardinality(v_keys)] = '[]') then
        v_keys := v_keys || '[]'::text;
      end if;
      select * into f from public.fields where parent_field_id = f.id and key = '[]';
    end if;
    if f.id is null or f.type <> 'object' then
      raise exception 'Unknown field path "%".', p_path;
    end if;
    select * into v_next from public.fields
      where parent_field_id = f.id and key = regexp_replace(v_seg, '\[\]$', '');
    if v_next.id is null then
      raise exception 'Unknown field path "%".', p_path;
    end if;
    f := v_next;
    v_next := null;
    v_keys := v_keys || f.key;
    if v_seg like '%[]' then
      v_keys := v_keys || '[]'::text;
    end if;
  end loop;

  if p_mode = 'set' then
    -- array-valued leaves unwrap to their elements
    if f.type in ('list', 'multi_select', 'year_list') and v_keys[cardinality(v_keys)] <> '[]' then
      v_keys := v_keys || '[]'::text;
    end if;
    return format('select x.v from jsonb_path_query(%s.data, %L::jsonpath) as x(v)',
                  p_alias, public.table_rows_jsonpath(v_keys));
  end if;
  if '[]' = any (v_keys) then
    return format('jsonb_path_query_first(%s.data, %L::jsonpath)', p_alias, public.table_rows_jsonpath(v_keys));
  end if;
  return format('(%s.data #> %L)', p_alias, v_keys);
end $$;

-- A filter tree → boolean SQL over row alias p_alias.
--   [...]                   AND of the items
--   {"and": [...]} / {"or": [...]}
--   {"path", "op", "value"} ops: eq, neq, contains, not_contains, starts_with,
--     gt, gte, lt, lte, in, not_in, has_any, has_all, is_empty, is_not_empty,
--     linked_to (link fields: value = record id or ids)
create or replace function public.table_rows_filter_sql(p_dataset uuid, p_filter jsonb, p_alias text)
returns text
language plpgsql
stable
set search_path = public, extensions
as $$
declare
  v_parts text[] := '{}';
  el      jsonb;
  v_op    text;
  v_val   jsonb;
  v_set   text;
  v_pred  text;
  v_pat   text;
  v_neg   boolean := false;
begin
  if p_filter is null or p_filter = 'null'::jsonb then
    return 'true';
  end if;
  if jsonb_typeof(p_filter) = 'array' then
    for el in select x from jsonb_array_elements(p_filter) x loop
      v_parts := v_parts || public.table_rows_filter_sql(p_dataset, el, p_alias);
    end loop;
    if cardinality(v_parts) = 0 then
      return 'true';
    end if;
    return '(' || array_to_string(v_parts, ' and ') || ')';
  end if;
  if jsonb_typeof(p_filter) <> 'object' then
    raise exception 'A filter is an array, {and|or: [...]}, or {path, op, value}.';
  end if;
  if p_filter ? 'and' or p_filter ? 'or' then
    for el in select x from jsonb_array_elements(coalesce(p_filter -> 'and', p_filter -> 'or')) x loop
      v_parts := v_parts || public.table_rows_filter_sql(p_dataset, el, p_alias);
    end loop;
    if cardinality(v_parts) = 0 then
      return 'true';
    end if;
    return '(' || array_to_string(v_parts, case when p_filter ? 'and' then ' and ' else ' or ' end) || ')';
  end if;

  v_op := p_filter ->> 'op';
  v_val := p_filter -> 'value';
  v_set := public.table_rows_path_sql(p_dataset, p_filter ->> 'path', 'set', p_alias, v_op = 'linked_to');

  if v_op in ('neq', 'not_contains', 'not_in') then
    v_neg := true;
    v_op := case v_op when 'neq' then 'eq' when 'not_contains' then 'contains' else 'in' end;
  end if;

  case v_op
    when 'eq' then
      v_pred := format('s.v = %L::jsonb', v_val::text);
    when 'contains', 'starts_with' then
      v_pat := replace(replace(replace(coalesce(v_val #>> '{}', ''), '\', '\\'), '%', '\%'), '_', '\_');
      v_pat := case when v_op = 'contains' then '%' || v_pat || '%' else v_pat || '%' end;
      v_pred := format('jsonb_typeof(s.v) in (''string'', ''number'') and (s.v #>> ''{}'') ilike %L', v_pat);
    when 'gt', 'gte', 'lt', 'lte' then
      v_pred := format('jsonb_typeof(s.v) = %L and s.v %s %L::jsonb',
        jsonb_typeof(v_val),
        case v_op when 'gt' then '>' when 'gte' then '>=' when 'lt' then '<' else '<=' end,
        v_val::text);
    when 'in', 'has_any', 'linked_to' then
      if jsonb_typeof(v_val) <> 'array' then
        v_val := jsonb_build_array(v_val);
      end if;
      v_pred := format('%L::jsonb @> jsonb_build_array(s.v)', v_val::text);
    when 'has_all' then
      if jsonb_typeof(v_val) <> 'array' then
        v_val := jsonb_build_array(v_val);
      end if;
      return format(
        'not exists (select 1 from jsonb_array_elements(%L::jsonb) w where not exists (select 1 from (%s) s(v) where s.v = w))',
        v_val::text, v_set);
    when 'is_empty', 'is_not_empty' then
      return format(
        '%s exists (select 1 from (%s) s(v) where s.v is not null and s.v not in (''null''::jsonb, ''""''::jsonb, ''[]''::jsonb, ''{}''::jsonb))',
        case when v_op = 'is_empty' then 'not' else '' end, v_set);
    else
      raise exception 'Unknown filter op "%".', v_op;
  end case;
  return format('%sexists (select 1 from (%s) s(v) where %s)', case when v_neg then 'not ' else '' end, v_set, v_pred);
end $$;

create or replace function public.table_rows(
  p_dataset    uuid,
  p_filters    jsonb default null,
  p_sort       jsonb default null,
  p_cursor     jsonb default null,
  p_limit      integer default 100,
  p_fields     uuid[] default null,
  p_layout     uuid default null,
  p_with_total boolean default false
)
returns jsonb
language plpgsql
stable
set search_path = public, extensions
as $$
declare
  v_limit   integer := least(greatest(coalesce(p_limit, 100), 1), 1000);
  v_base    uuid;
  v_filters jsonb := p_filters;
  v_sort    jsonb := p_sort;
  v_where   text;
  v_keys    text[] := '{}';
  v_dirs    text[] := '{}';
  v_keycols text := '';
  v_order   text := '';
  v_kset    text := 'true';
  v_cur     jsonb;
  v_chain   text;
  v_links   text := '''{}''::jsonb';
  v_comp    text := '''{}''::jsonb';
  v_sql     text;
  v_result  jsonb;
  s         jsonb;
  f         public.fields;
  j         record;
  i         integer;
  k         integer;
begin
  select d.base_id into v_base from public.datasets d where d.id = p_dataset;
  if not found then
    raise exception 'Table not found.';
  end if;
  if v_base is null then
    raise exception 'Not a base table.';
  end if;

  if p_layout is not null then
    select coalesce(v_filters, l.config -> 'filters'), coalesce(v_sort, l.config -> 'sort')
      into v_filters, v_sort
      from public.table_layouts l where l.id = p_layout and l.dataset_id = p_dataset;
  end if;

  v_where := public.table_rows_filter_sql(p_dataset, v_filters, 'e');

  -- Sort keys (each a total-ordered jsonb; SQL NULL → JSON null).
  if v_sort is not null and jsonb_typeof(v_sort) = 'array' then
    for s in select x from jsonb_array_elements(v_sort) x loop
      v_keys := v_keys || format('coalesce(%s, ''null''::jsonb)',
        public.table_rows_path_sql(p_dataset, s ->> 'path', 'first', 'e'));
      v_dirs := v_dirs || case when lower(coalesce(s ->> 'dir', 'asc')) = 'desc' then 'desc' else 'asc' end;
    end loop;
  end if;
  if cardinality(v_keys) = 0 then
    v_keys := array['to_jsonb(e.created_at)'];
    v_dirs := array['asc'];
  end if;
  for i in 1 .. cardinality(v_keys) loop
    v_keycols := v_keycols || format(', %s as k%s', v_keys[i], i);
    v_order := v_order || format('s.k%s %s, ', i, v_dirs[i]);
  end loop;
  v_order := v_order || 's.id';

  -- Keyset predicate: (k1 op c1) or (k1 = c1 and k2 op c2) ... or (all = and id > cid).
  if p_cursor is not null and p_cursor <> 'null'::jsonb then
    v_cur := p_cursor -> 'k';
    if jsonb_typeof(v_cur) is distinct from 'array' or jsonb_array_length(v_cur) <> cardinality(v_keys)
       or (p_cursor ->> 'id') is null then
      raise exception 'Cursor does not match this sort.';
    end if;
    v_kset := '';
    for i in 1 .. cardinality(v_keys) + 1 loop
      v_chain := '';
      for k in 1 .. i - 1 loop
        v_chain := v_chain || format('s.k%s = %L::jsonb and ', k, (v_cur -> (k - 1))::text);
      end loop;
      if i <= cardinality(v_keys) then
        v_chain := v_chain || format('s.k%s %s %L::jsonb', i,
          case when v_dirs[i] = 'desc' then '<' else '>' end, (v_cur -> (i - 1))::text);
      else
        v_chain := v_chain || format('s.id > %L::uuid', p_cursor ->> 'id');
      end if;
      v_kset := v_kset || case when i > 1 then ' or ' else '' end || '(' || v_chain || ')';
    end loop;
  end if;

  -- Link labels and computed values for the page only.
  for f in
    select * from public.fields
    where dataset_id = p_dataset and parent_field_id is null
      and type in ('link', 'lookup', 'rollup', 'count')
      and (p_fields is null or id = any (p_fields))
    order by position, key collate "C"
  loop
    if f.type = 'link' then
      select * into j from public.table_rows_link_join(f.id, 'n');
      v_links := v_links || format(
        ' || jsonb_build_object(%L, (select coalesce(jsonb_agg(jsonb_build_object(''id'', t.id, ''label'', %s) order by %s), ''[]''::jsonb) from %s))',
        f.id, public.table_rows_label_sql((f.config ->> 'target_dataset_id')::uuid), j.order_sql, j.from_sql);
    else
      v_comp := v_comp || format(' || jsonb_build_object(%L, %s)', f.id, public.table_rows_computed_sql(f, 'n'));
    end if;
  end loop;

  -- The page cut is the INNERMOST level (0021 lesson): filters + keyset +
  -- order + limit first; row numbering and the per-row link/computed
  -- subqueries run only over the cut page.
  v_sql := format($q$
    with page as (
      select s.* from (
        select e.id, e.data, e.created_at, e.updated_at, e.created_by, e.updated_by %1$s
        from public.entries e
        where e.dataset_id = $1 and %2$s
      ) s
      where %3$s
      order by %4$s
      limit $2 + 1
    ),
    numbered as (
      select s.*, row_number() over (order by %4$s) as rn from page s
    ),
    sized as (select count(*) as page_size from page)
    select jsonb_build_object(
      'rows', coalesce((
        select jsonb_agg(jsonb_build_object(
          'id', n.id, 'data', n.data, 'created_at', n.created_at, 'updated_at', n.updated_at,
          'created_by', n.created_by, 'updated_by', n.updated_by,
          'links', %5$s, 'computed', %6$s
        ) order by n.rn)
        from numbered n where n.rn <= $2
      ), '[]'::jsonb),
      'has_more', (select page_size > $2 from sized),
      'next_cursor', (
        select jsonb_build_object('k', jsonb_build_array(%7$s), 'id', s.id)
        from numbered s, sized
        where s.rn = $2 and sized.page_size > $2
      ),
      'total', case when $3 then (
        select count(*) from public.entries e where e.dataset_id = $1 and %2$s
      ) end
    )
  $q$,
    v_keycols, v_where, v_kset, v_order, v_links, v_comp,
    (select string_agg(format('s.k%s', g), ', ' order by g) from generate_series(1, cardinality(v_keys)) g)
  );
  execute v_sql into v_result using p_dataset, v_limit, coalesce(p_with_total, false);
  return v_result;
end $$;

-- ---------------------------------------------------------------------------
-- Grants: RPCs for signed-in users only (EXECUTE defaults to PUBLIC).
-- ---------------------------------------------------------------------------
do $$
declare
  fn text;
begin
  foreach fn in array array[
    'public.add_field(uuid, text, text, jsonb, uuid, text, double precision, text, boolean, uuid)',
    'public.create_base_table(uuid, text, text, uuid)',
    'public.rename_field(uuid, text, uuid)',
    'public.move_field(uuid, double precision, uuid)',
    'public.set_primary_field(uuid, uuid, uuid)',
    'public.update_field(uuid, text, boolean, jsonb, jsonb, uuid)',
    'public.change_field_type(uuid, text, jsonb, uuid)',
    'public.delete_field(uuid, uuid)',
    'public.set_cell(uuid, text[], jsonb, uuid)',
    'public.set_cells(jsonb, uuid)',
    'public.set_links(uuid, uuid, uuid[], uuid)',
    'public.table_rows(uuid, jsonb, jsonb, jsonb, integer, uuid[], uuid, boolean)'
  ] loop
    execute format('revoke execute on function %s from public, anon', fn);
    execute format('grant execute on function %s to authenticated, service_role', fn);
  end loop;
  -- Internal definer helpers are not client surface.
  foreach fn in array array[
    'public.field_rewrite_rows(uuid)',
    'public.bases_assert_schema(uuid)',
    'public.field_config_check(uuid, text, jsonb, uuid)',
    'public.dataset_recompile_schema(uuid)'
  ] loop
    execute format('revoke execute on function %s from public, anon, authenticated', fn);
  end loop;
end $$;
