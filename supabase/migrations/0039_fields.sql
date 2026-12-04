-- 0039_fields.sql — Bases phase 1 (#372), design docs/bases-design.md §3/§4.
--
-- `fields` is the source of truth for a base table's shape; the dataset's
-- `json_schema` becomes a trigger-maintained projection compiled from it, so
-- every existing schema consumer (AJV, rjsf fallback, views compiler) keeps
-- working.
--
--   * Tree: `parent_field_id` (null = top level). An `object` field has child
--     fields; a `list` field has at most ONE child, its item definition, whose
--     key is the reserved '[]'.
--   * `key` is the immutable jsonb key; `name` is the renamable display name.
--   * `schema_extras` keeps unmodelled JSON Schema keywords verbatim and is
--     merged into the compiled property (§4: nothing silently dropped).
--
-- The SQL compiler / validator / coercer here MIRROR the pure TypeScript
-- registry in packages/data-core/src/fields (the two are pinned together by
-- app/src/lib/store/bases-parity.int.test.ts). Change both or neither.
--
-- Field writes go only through 0042's schema RPCs (manager+): authenticated
-- has SELECT on fields and nothing else.

create table public.fields (
  id              uuid primary key default gen_random_uuid(),
  dataset_id      uuid not null references public.datasets (id) on delete cascade,
  parent_field_id uuid references public.fields (id) on delete cascade,
  key             text not null
    check (key <> '' and (key = '[]' or key !~ '[.\[\]]')),
  name            text not null check (length(btrim(name)) > 0),
  type            text not null check (type in (
    'text', 'long_text', 'rich_text', 'number', 'currency', 'percent',
    'integer', 'year', 'year_list', 'checkbox', 'single_select',
    'multi_select', 'date', 'datetime', 'url', 'email', 'phone', 'object',
    'list', 'json', 'link', 'lookup', 'rollup', 'count', 'location',
    'created_time', 'updated_time', 'created_by', 'updated_by'
  )),
  config          jsonb not null default '{}'::jsonb check (jsonb_typeof(config) = 'object'),
  position        double precision not null default 0,
  required        boolean not null default false,
  description     text,
  schema_extras   jsonb not null default '{}'::jsonb check (jsonb_typeof(schema_extras) = 'object'),
  created_by      uuid references public.profiles (id) on delete set null default auth.uid(),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  constraint fields_unique_sibling_key unique nulls not distinct (dataset_id, parent_field_id, key)
);
create index fields_by_parent on public.fields (parent_field_id) where parent_field_id is not null;

create trigger fields_set_updated_at
  before update on public.fields
  for each row execute function public.set_updated_at();

alter table public.datasets
  add constraint datasets_primary_field_fkey
  foreign key (primary_field_id) references public.fields (id) on delete set null;

-- Where a type's value lives: entry `data`, `record_links`, computed at read
-- time, entry system columns, or the geometries table.
create or replace function public.field_storage(p_type text)
returns text
language sql
immutable
set search_path = public, extensions
as $$
  select case
    when p_type = 'link' then 'links'
    when p_type in ('lookup', 'rollup', 'count') then 'computed'
    when p_type in ('created_time', 'updated_time', 'created_by', 'updated_by') then 'system'
    when p_type = 'location' then 'geometry'
    else 'data'
  end
$$;

-- ---------------------------------------------------------------------------
-- Structural rules (tree shape, immutability).
-- ---------------------------------------------------------------------------
create or replace function public.fields_guard()
returns trigger
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_parent public.fields;
begin
  if tg_op = 'UPDATE' then
    if new.key is distinct from old.key then
      raise exception 'A field key is immutable (rename the field instead).';
    end if;
    if new.dataset_id is distinct from old.dataset_id
       or new.parent_field_id is distinct from old.parent_field_id then
      raise exception 'A field cannot move to another table or parent.';
    end if;
  end if;

  if not exists (select 1 from public.datasets d where d.id = new.dataset_id and d.base_id is not null) then
    raise exception 'Fields exist only on base tables.';
  end if;

  if new.parent_field_id is null then
    if new.key = '[]' then
      raise exception 'The key "[]" is reserved for list item definitions.';
    end if;
  else
    select * into v_parent from public.fields where id = new.parent_field_id;
    if v_parent.id is null or v_parent.dataset_id <> new.dataset_id then
      raise exception 'A field''s parent must be a field of the same table.';
    end if;
    if v_parent.type = 'object' then
      if new.key = '[]' then
        raise exception 'The key "[]" is reserved for list item definitions.';
      end if;
    elsif v_parent.type = 'list' then
      if new.key <> '[]' then
        raise exception 'A list''s item definition has the key "[]".';
      end if;
    else
      raise exception 'Only object and list fields have child fields.';
    end if;
    if public.field_storage(new.type) <> 'data' then
      raise exception 'Field type % is top-level only.', new.type;
    end if;
  end if;

  if tg_op = 'UPDATE' and old.type in ('object', 'list') and new.type <> old.type
     and exists (select 1 from public.fields c where c.parent_field_id = new.id) then
    raise exception 'Remove the child fields before changing an % field''s type.', old.type;
  end if;
  return new;
end $$;

create trigger fields_guard
  before insert or update on public.fields
  for each row execute function public.fields_guard();

-- ---------------------------------------------------------------------------
-- Paths. A field's path is its keys from the top, list items as '[]'.
-- ---------------------------------------------------------------------------
create or replace function public.field_path(p_field uuid)
returns text[]
language sql
stable
set search_path = public, extensions
as $$
  with recursive up as (
    select f.id, f.parent_field_id, f.key, 0 as depth from public.fields f where f.id = p_field
    union all
    select p.id, p.parent_field_id, p.key, up.depth + 1
    from public.fields p join up on p.id = up.parent_field_id
  )
  select coalesce(array_agg(key order by depth desc), '{}') from up
$$;

-- The deepest field a data path lands in (array indices map to the list item
-- definition). NULL when the first segment matches no top-level field.
create or replace function public.field_at_path(p_dataset uuid, p_path text[])
returns uuid
language plpgsql
stable
set search_path = public, extensions
as $$
declare
  v_field  public.fields;
  v_next   public.fields;
  v_seg    text;
begin
  if p_path is null or cardinality(p_path) = 0 then
    return null;
  end if;
  select * into v_field from public.fields
  where dataset_id = p_dataset and parent_field_id is null and key = p_path[1];
  if v_field.id is null then
    return null;
  end if;
  foreach v_seg in array p_path[2:] loop
    if v_field.type = 'list' then
      select * into v_next from public.fields where parent_field_id = v_field.id and key = '[]';
    elsif v_field.type = 'object' then
      select * into v_next from public.fields where parent_field_id = v_field.id and key = v_seg;
    else
      exit;
    end if;
    exit when v_next.id is null;
    v_field := v_next;
    v_next := null;
  end loop;
  return v_field.id;
end $$;

-- ---------------------------------------------------------------------------
-- Compiler: field → JSON Schema (2020-12). Mirrors data-core's
-- `fieldToJsonSchema` exactly.
-- ---------------------------------------------------------------------------
create or replace function public.field_compile(p_field uuid)
returns jsonb
language plpgsql
stable
set search_path = public, extensions
as $$
declare
  f        public.fields;
  v        jsonb;
  c        jsonb;
  opts     jsonb;
  vals     jsonb;
  props    jsonb := '{}'::jsonb;
  req      jsonb := '[]'::jsonb;
  ch       public.fields;
  k        text;
  ckeys    text[];
begin
  select * into f from public.fields where id = p_field;
  if f.id is null then
    return null;
  end if;
  c := f.config;

  v := case f.type
    when 'text' then '{"type":"string"}'
    when 'long_text' then '{"type":"string","x-field":"long-text"}'
    when 'rich_text' then '{"type":"string","contentMediaType":"text/markdown"}'
    when 'number' then '{"type":"number"}'
    when 'currency' then '{"type":"number","x-format":"currency"}'
    when 'percent' then '{"type":"number","x-format":"percent"}'
    when 'integer' then '{"type":"integer"}'
    when 'year' then '{"type":"integer","x-field":"year"}'
    when 'year_list' then '{"type":"array","items":{"type":"integer"},"x-field":"year-list"}'
    when 'checkbox' then '{"type":"boolean"}'
    when 'single_select' then '{"type":"string"}'
    when 'multi_select' then '{"type":"array","uniqueItems":true}'
    when 'date' then '{"type":"string","format":"date"}'
    when 'datetime' then '{"type":"string","format":"date-time"}'
    when 'url' then '{"type":"string","format":"uri"}'
    when 'email' then '{"type":"string","format":"email"}'
    when 'phone' then '{"type":"string","x-field":"phone"}'
    when 'object' then '{"type":"object"}'
    when 'list' then '{"type":"array"}'
    when 'json' then '{}'
    when 'link' then '{"type":"array","items":{"type":"string","format":"uuid"}}'
    when 'lookup' then '{"readOnly":true}'
    when 'rollup' then '{"readOnly":true}'
    when 'count' then '{"readOnly":true}'
    when 'location' then '{"type":"object","x-field":"location"}'
    when 'created_time' then '{"type":"string","format":"date-time","readOnly":true,"x-field":"created-time"}'
    when 'updated_time' then '{"type":"string","format":"date-time","readOnly":true,"x-field":"updated-time"}'
    when 'created_by' then '{"type":"string","format":"uuid","readOnly":true,"x-field":"created-by"}'
    when 'updated_by' then '{"type":"string","format":"uuid","readOnly":true,"x-field":"updated-by"}'
  end::jsonb;

  -- Per-type config keywords.
  if f.type in ('number', 'currency', 'percent') and c ? 'precision' then
    v := v || jsonb_build_object('x-precision', c -> 'precision');
  end if;
  if f.type = 'currency' and c ? 'currency' then
    v := v || jsonb_build_object('x-currency', c -> 'currency');
  end if;
  if f.type in ('single_select', 'multi_select') then
    opts := coalesce(c -> 'options', '[]'::jsonb);
    select coalesce(jsonb_agg(o -> 'value' order by ord), '[]'::jsonb)
      into vals
      from jsonb_array_elements(opts) with ordinality x (o, ord);
    if f.type = 'single_select' then
      if coalesce(c -> 'nullable', 'false'::jsonb) = 'true'::jsonb then
        vals := vals || 'null'::jsonb;
      end if;
      v := v || jsonb_build_object('enum', vals);
    else
      v := v || jsonb_build_object('items', jsonb_build_object('type', 'string', 'enum', vals));
    end if;
    if exists (
      select 1 from jsonb_array_elements(opts) o
      where jsonb_typeof(o) = 'object' and exists (select 1 from jsonb_object_keys(o) ok where ok <> 'value')
    ) then
      v := v || jsonb_build_object('x-options', opts);
    end if;
  end if;
  if f.type = 'link' then
    v := v || jsonb_build_object('x-link', jsonb_build_object('dataset', c -> 'target_dataset_id'));
    if coalesce(c -> 'allow_multiple', 'true'::jsonb) = 'false'::jsonb then
      v := v || '{"maxItems":1}'::jsonb;
    end if;
  end if;
  if f.type in ('lookup', 'rollup', 'count') then
    v := v || jsonb_build_object('x-computed', jsonb_build_object('type', f.type) || (c - 'nullable'));
  end if;

  -- Constraint keywords carried verbatim from config.
  ckeys := case
    when f.type in ('number', 'currency', 'percent', 'integer', 'year')
      then array['minimum', 'maximum', 'default']
    when f.type in ('text', 'long_text', 'rich_text', 'url', 'email', 'phone')
      then array['minLength', 'maxLength', 'pattern', 'default']
    when f.type in ('multi_select', 'year_list')
      then array['minItems', 'maxItems', 'default']
    when f.type = 'list'
      then array['minItems', 'maxItems']
    when f.type in ('checkbox', 'single_select', 'date', 'datetime')
      then array['default']
    else array[]::text[]
  end;
  foreach k in array ckeys loop
    if c ? k then
      v := v || jsonb_build_object(k, c -> k);
    end if;
  end loop;

  -- Children.
  if f.type = 'object' then
    for ch in
      select * from public.fields where parent_field_id = f.id order by position, key collate "C"
    loop
      props := props || jsonb_build_object(ch.key, public.field_compile(ch.id));
      if ch.required then
        req := req || to_jsonb(ch.key);
      end if;
    end loop;
    if props <> '{}'::jsonb then
      v := v || jsonb_build_object('properties', props);
    end if;
    if req <> '[]'::jsonb then
      v := v || jsonb_build_object('required', req);
    end if;
  elsif f.type = 'list' then
    select * into ch from public.fields where parent_field_id = f.id and key = '[]';
    if ch.id is not null then
      v := v || jsonb_build_object('items', public.field_compile(ch.id));
    end if;
  end if;

  -- Nullable: a string `type` widens to [type, "null"].
  if coalesce(c -> 'nullable', 'false'::jsonb) = 'true'::jsonb and jsonb_typeof(v -> 'type') = 'string' then
    v := jsonb_set(v, '{type}', jsonb_build_array(v -> 'type', 'null'));
  end if;

  if f.name <> f.key then
    v := v || jsonb_build_object('title', f.name);
  end if;
  if coalesce(f.description, '') <> '' then
    v := v || jsonb_build_object('description', f.description);
  end if;
  return v || f.schema_extras;
end $$;

-- The table root: {type: object, properties, required?} + datasets.schema_extras.
create or replace function public.dataset_compile_schema(p_dataset uuid, p_extras jsonb default null)
returns jsonb
language plpgsql
stable
set search_path = public, extensions
as $$
declare
  props jsonb := '{}'::jsonb;
  req   jsonb := '[]'::jsonb;
  ch    public.fields;
  v     jsonb;
begin
  for ch in
    select * from public.fields
    where dataset_id = p_dataset and parent_field_id is null
    order by position, key collate "C"
  loop
    props := props || jsonb_build_object(ch.key, public.field_compile(ch.id));
    if ch.required then
      req := req || to_jsonb(ch.key);
    end if;
  end loop;
  v := jsonb_build_object('type', 'object', 'properties', props);
  if req <> '[]'::jsonb then
    v := v || jsonb_build_object('required', req);
  end if;
  return v || coalesce(
    p_extras,
    (select d.schema_extras from public.datasets d where d.id = p_dataset),
    '{}'::jsonb
  );
end $$;

create or replace function public.dataset_recompile_schema(p_dataset uuid)
returns void
language plpgsql
security definer
set search_path = public, extensions
as $$
begin
  perform set_config('bases.compiling', 'on', true);
  update public.datasets
    set json_schema = public.dataset_compile_schema(id)
    where id = p_dataset and json_schema is distinct from public.dataset_compile_schema(id);
  perform set_config('bases.compiling', 'off', true);
end $$;

create or replace function public.fields_recompile()
returns trigger
language plpgsql
security definer
set search_path = public, extensions
as $$
begin
  perform public.dataset_recompile_schema(coalesce(new.dataset_id, old.dataset_id));
  return null;
end $$;

create trigger fields_recompile
  after insert or update or delete on public.fields
  for each row execute function public.fields_recompile();

-- json_schema of a base table is compiled, never written directly; a change
-- to the root schema_extras recompiles it.
create or replace function public.datasets_guard_compiled_schema()
returns trigger
language plpgsql
security definer
set search_path = public, extensions
as $$
begin
  if new.base_id is null or coalesce(current_setting('bases.compiling', true), '') = 'on' then
    return new;
  end if;
  if tg_op = 'INSERT' then
    new.json_schema := jsonb_build_object('type', 'object', 'properties', '{}'::jsonb) || new.schema_extras;
    return new;
  end if;
  if new.json_schema is distinct from old.json_schema then
    raise exception 'The JSON Schema of a base table is compiled from its fields; change the fields instead.';
  end if;
  if new.schema_extras is distinct from old.schema_extras then
    new.json_schema := public.dataset_compile_schema(new.id, new.schema_extras);
  end if;
  return new;
end $$;

create trigger datasets_guard_compiled_schema
  before insert or update on public.datasets
  for each row execute function public.datasets_guard_compiled_schema();

-- ---------------------------------------------------------------------------
-- Coercion: any JSON value → a value of the target type, or NULL (dropped).
-- Mirrors data-core's `coerceValue`.
-- ---------------------------------------------------------------------------
create or replace function public.field_to_text(p_value jsonb)
returns text
language sql
immutable
set search_path = public, extensions
as $$
  select case jsonb_typeof(p_value)
    when 'string' then p_value #>> '{}'
    when 'number' then p_value #>> '{}'
    when 'boolean' then p_value #>> '{}'
    when 'array' then (
      select nullif(string_agg(el #>> '{}', ', ' order by ord), '')
      from jsonb_array_elements(p_value) with ordinality x (el, ord)
      where jsonb_typeof(el) in ('string', 'number', 'boolean')
    )
    else null
  end
$$;

create or replace function public.field_coerce_number(p_value jsonb)
returns numeric
language plpgsql
immutable
set search_path = public, extensions
as $$
declare
  s text;
begin
  case jsonb_typeof(p_value)
    when 'number' then return (p_value #>> '{}')::numeric;
    when 'boolean' then return case when p_value = 'true'::jsonb then 1 else 0 end;
    when 'string' then
      s := regexp_replace(p_value #>> '{}', '[\s,$€£%]', '', 'g');
      if s ~ '^[+-]?([0-9]+\.?[0-9]*|\.[0-9]+)([eE][+-]?[0-9]+)?$' then
        return s::numeric;
      end if;
      return null;
    else return null;
  end case;
end $$;

create or replace function public.field_coerce_year(p_value jsonb)
returns integer
language plpgsql
immutable
set search_path = public, extensions
as $$
declare
  n numeric := public.field_coerce_number(p_value);
  m text;
begin
  if n is null and jsonb_typeof(p_value) = 'string' then
    m := substring(p_value #>> '{}' from '([0-9]{4})');
    if m is not null then
      n := m::numeric;
    end if;
  end if;
  if n is null then
    return null;
  end if;
  n := round(n);
  if n between 1 and 9999 then
    return n::integer;
  end if;
  return null;
end $$;

create or replace function public.field_coerce(p_value jsonb, p_type text, p_config jsonb default '{}'::jsonb)
returns jsonb
language plpgsql
immutable
set search_path = public, extensions
as $$
declare
  t     text := jsonb_typeof(p_value);
  s     text;
  n     numeric;
  arr   jsonb;
  tok   text;
  a     integer;
  b     integer;
  years integer[] := '{}';
begin
  if p_value is null or t = 'null' then
    return null;
  end if;

  case p_type
    when 'json' then
      return p_value;
    when 'text', 'long_text', 'rich_text', 'phone' then
      s := public.field_to_text(p_value);
      return to_jsonb(s);
    when 'url' then
      s := btrim(public.field_to_text(p_value));
      return case when s ~ '^[A-Za-z][A-Za-z0-9+.-]*://\S+$' then to_jsonb(s) end;
    when 'email' then
      s := btrim(public.field_to_text(p_value));
      return case when s ~ '^[^\s@]+@[^\s@]+\.[^\s@]+$' then to_jsonb(s) end;
    when 'number', 'currency', 'percent' then
      return to_jsonb(public.field_coerce_number(p_value));
    when 'integer' then
      return to_jsonb(round(public.field_coerce_number(p_value)));
    when 'year' then
      return to_jsonb(public.field_coerce_year(p_value));
    when 'checkbox' then
      if t = 'boolean' then
        return p_value;
      elsif t = 'number' then
        return to_jsonb((p_value #>> '{}')::numeric <> 0);
      elsif t = 'string' then
        s := lower(btrim(p_value #>> '{}'));
        if s in ('true', 'yes', 'y', '1', 'checked', 'x', 'on') then
          return 'true'::jsonb;
        elsif s in ('false', 'no', 'n', '0', '', 'off', 'unchecked') then
          return 'false'::jsonb;
        end if;
      end if;
      return null;
    when 'single_select' then
      if t = 'array' then
        select el into arr from jsonb_array_elements(p_value) with ordinality x (el, ord)
          where jsonb_typeof(el) in ('string', 'number', 'boolean') order by ord limit 1;
        if arr is null then
          return null;
        end if;
        return public.field_coerce(arr, 'single_select', p_config);
      end if;
      s := nullif(btrim(public.field_to_text(p_value)), '');
      return to_jsonb(s);
    when 'multi_select' then
      if t = 'array' then
        select jsonb_agg(v order by first_ord) into arr
        from (
          select btrim(el #>> '{}') as v, min(ord) as first_ord
          from jsonb_array_elements(p_value) with ordinality x (el, ord)
          where jsonb_typeof(el) in ('string', 'number', 'boolean') and btrim(el #>> '{}') <> ''
          group by btrim(el #>> '{}')
        ) d;
      elsif t = 'string' then
        select jsonb_agg(v order by first_ord) into arr
        from (
          select btrim(part) as v, min(ord) as first_ord
          from regexp_split_to_table(p_value #>> '{}', '[,;\n]') with ordinality x (part, ord)
          where btrim(part) <> ''
          group by btrim(part)
        ) d;
      else
        s := nullif(btrim(public.field_to_text(p_value)), '');
        arr := case when s is not null then jsonb_build_array(s) end;
      end if;
      return arr;
    when 'year_list' then
      if t = 'array' then
        select coalesce(array_agg(public.field_coerce_year(el)), '{}') into years
        from jsonb_array_elements(p_value) el;
      elsif t = 'string' then
        for tok in select btrim(part) from regexp_split_to_table(p_value #>> '{}', '[,;]') part loop
          if tok ~ '^[0-9]{4}\s*[-–]\s*[0-9]{4}$' then
            a := substring(tok from '^([0-9]{4})')::integer;
            b := substring(tok from '([0-9]{4})$')::integer;
            if a <= b and b - a <= 200 then
              years := years || array(select generate_series(a, b));
            end if;
          else
            years := years || public.field_coerce_year(to_jsonb(tok));
          end if;
        end loop;
      else
        years := array[public.field_coerce_year(p_value)];
      end if;
      select jsonb_agg(y order by y) into arr
        from (select distinct y from unnest(years) y where y is not null) d;
      return arr;
    when 'date' then
      if t <> 'string' then
        return null;
      end if;
      s := btrim(p_value #>> '{}');
      if s ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T' then
        s := left(s, 10);
      end if;
      return case when s ~ '^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$' then to_jsonb(s) end;
    when 'datetime' then
      if t <> 'string' then
        return null;
      end if;
      s := btrim(p_value #>> '{}');
      if s ~ '^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$' then
        return to_jsonb(s || 'T00:00:00Z');
      end if;
      return case
        when s ~ '^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])T([01][0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9](\.[0-9]+)?)?(Z|[+-]([01][0-9]|2[0-3]):[0-5][0-9])$'
        then to_jsonb(s)
      end;
    when 'object' then
      return case when t = 'object' then p_value end;
    when 'list' then
      return case when t = 'array' then p_value end;
    else
      return null;
  end case;
end $$;

-- ---------------------------------------------------------------------------
-- Validation: NULL when the value fits the field, else a message. Mirrors
-- data-core's `validateValue` (JSON null is always accepted: required is an
-- export-schema property, not a cell constraint).
-- ---------------------------------------------------------------------------
create or replace function public.field_value_error(p_field public.fields, p_value jsonb)
returns text
language plpgsql
stable
set search_path = public, extensions
as $$
declare
  t     text := jsonb_typeof(p_value);
  c     jsonb := p_field.config;
  nm    text := p_field.name;
  s     text;
  n     numeric;
  el    jsonb;
  k     text;
  ch    public.fields;
  err   text;
  vals  jsonb;
begin
  if p_value is null or t = 'null' then
    return null;
  end if;

  case p_field.type
    when 'json' then
      return null;
    when 'text', 'long_text', 'rich_text', 'phone', 'url', 'email', 'date', 'datetime', 'single_select' then
      if t <> 'string' then
        return format('%s: expected text', nm);
      end if;
      s := p_value #>> '{}';
      if p_field.type = 'url' and s !~ '^[A-Za-z][A-Za-z0-9+.-]*://\S+$' then
        return format('%s: expected a URL', nm);
      elsif p_field.type = 'email' and s !~ '^[^\s@]+@[^\s@]+\.[^\s@]+$' then
        return format('%s: expected an email address', nm);
      elsif p_field.type = 'date' and s !~ '^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$' then
        return format('%s: expected a date (YYYY-MM-DD)', nm);
      elsif p_field.type = 'datetime'
        and s !~ '^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])T([01][0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9](\.[0-9]+)?)?(Z|[+-]([01][0-9]|2[0-3]):[0-5][0-9])$' then
        return format('%s: expected an ISO date-time', nm);
      elsif p_field.type = 'single_select'
        and not exists (select 1 from jsonb_array_elements(coalesce(c -> 'options', '[]'::jsonb)) o where o -> 'value' = p_value) then
        return format('%s: "%s" is not an option', nm, s);
      end if;
      if c ? 'minLength' and char_length(s) < (c ->> 'minLength')::numeric then
        return format('%s: shorter than %s characters', nm, c ->> 'minLength');
      end if;
      if c ? 'maxLength' and char_length(s) > (c ->> 'maxLength')::numeric then
        return format('%s: longer than %s characters', nm, c ->> 'maxLength');
      end if;
      if c ? 'pattern' and s !~ (c ->> 'pattern') then
        return format('%s: does not match the pattern', nm);
      end if;
      return null;
    when 'number', 'currency', 'percent', 'integer', 'year' then
      if t <> 'number' then
        return format('%s: expected a number', nm);
      end if;
      n := (p_value #>> '{}')::numeric;
      if p_field.type in ('integer', 'year') and n <> trunc(n) then
        return format('%s: expected a whole number', nm);
      end if;
      if p_field.type = 'year' and (n < 1 or n > 9999) then
        return format('%s: expected a year', nm);
      end if;
      if c ? 'minimum' and n < (c ->> 'minimum')::numeric then
        return format('%s: less than %s', nm, c ->> 'minimum');
      end if;
      if c ? 'maximum' and n > (c ->> 'maximum')::numeric then
        return format('%s: greater than %s', nm, c ->> 'maximum');
      end if;
      return null;
    when 'checkbox' then
      return case when t <> 'boolean' then format('%s: expected true or false', nm) end;
    when 'multi_select', 'year_list', 'list' then
      if t <> 'array' then
        return format('%s: expected a list', nm);
      end if;
      if c ? 'minItems' and jsonb_array_length(p_value) < (c ->> 'minItems')::numeric then
        return format('%s: fewer than %s items', nm, c ->> 'minItems');
      end if;
      if c ? 'maxItems' and jsonb_array_length(p_value) > (c ->> 'maxItems')::numeric then
        return format('%s: more than %s items', nm, c ->> 'maxItems');
      end if;
      if p_field.type in ('multi_select', 'year_list')
         and (select count(distinct x) <> count(*) from jsonb_array_elements(p_value) x) then
        return format('%s: duplicate items', nm);
      end if;
      if p_field.type = 'multi_select' then
        vals := coalesce(c -> 'options', '[]'::jsonb);
        for el in select x from jsonb_array_elements(p_value) x loop
          if jsonb_typeof(el) <> 'string'
             or not exists (select 1 from jsonb_array_elements(vals) o where o -> 'value' = el) then
            return format('%s: "%s" is not an option', nm, el #>> '{}');
          end if;
        end loop;
      elsif p_field.type = 'year_list' then
        for el in select x from jsonb_array_elements(p_value) x loop
          if jsonb_typeof(el) <> 'number' or (el #>> '{}')::numeric <> trunc((el #>> '{}')::numeric)
             or (el #>> '{}')::numeric < 1 or (el #>> '{}')::numeric > 9999 then
            return format('%s: expected a list of years', nm);
          end if;
        end loop;
      else
        select * into ch from public.fields where parent_field_id = p_field.id and key = '[]';
        if ch.id is not null then
          for el in select x from jsonb_array_elements(p_value) x loop
            err := public.field_value_error(ch, el);
            if err is not null then
              return err;
            end if;
          end loop;
        end if;
      end if;
      return null;
    when 'object' then
      if t <> 'object' then
        return format('%s: expected an object', nm);
      end if;
      for k, el in select * from jsonb_each(p_value) loop
        select * into ch from public.fields where parent_field_id = p_field.id and key = k;
        if ch.id is null then
          return format('%s: unknown field "%s"', nm, k);
        end if;
        err := public.field_value_error(ch, el);
        if err is not null then
          return err;
        end if;
      end loop;
      return null;
    else
      return format('%s: a %s field stores nothing in row data', nm, p_field.type);
  end case;
end $$;

-- A whole row's data against the table's fields; NULL when valid.
create or replace function public.entry_data_error(p_dataset uuid, p_data jsonb)
returns text
language plpgsql
stable
set search_path = public, extensions
as $$
declare
  k   text;
  v   jsonb;
  f   public.fields;
  err text;
begin
  if jsonb_typeof(p_data) <> 'object' then
    return 'Row data must be a JSON object.';
  end if;
  for k, v in select * from jsonb_each(p_data) loop
    select * into f from public.fields
      where dataset_id = p_dataset and parent_field_id is null and key = k;
    if f.id is null then
      return format('Unknown field "%s".', k);
    end if;
    err := public.field_value_error(f, v);
    if err is not null then
      return err;
    end if;
  end loop;
  return null;
end $$;

create or replace function public.entries_validate_base()
returns trigger
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_base uuid;
  v_err  text;
begin
  if tg_op = 'UPDATE' and new.data is not distinct from old.data then
    return new;
  end if;
  select d.base_id into v_base from public.datasets d where d.id = new.dataset_id;
  if v_base is null then
    return new;
  end if;
  v_err := public.entry_data_error(new.dataset_id, new.data);
  if v_err is not null then
    raise exception using errcode = '23514', message = v_err;
  end if;
  return new;
end $$;

create trigger entries_validate_base
  before insert or update of data on public.entries
  for each row execute function public.entries_validate_base();

-- ---------------------------------------------------------------------------
-- RLS: read with the table; no direct writes (0042's RPCs only).
-- ---------------------------------------------------------------------------
alter table public.fields enable row level security;
create policy "fields select: can_view_dataset" on public.fields
  for select to authenticated
  using (public.can_view_dataset(dataset_id));
revoke all on public.fields from anon, authenticated;
grant select on public.fields to authenticated;
