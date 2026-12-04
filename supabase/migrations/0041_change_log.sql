-- 0041_change_log.sql — Bases phase 1 (#372), design docs/bases-design.md §8/§14.
--
-- Append-only, trigger-written audit of every base write:
--   * entries   — insert/delete log the whole row; an update logs ONE row per
--                 changed field path (a diff of old vs new `data`, recursing
--                 into objects; arrays are leaves), not the whole row.
--   * record_links — link/unlink log the pair (entry_id = from_entry,
--                 field_id = the canonical link field).
--   * fields / base tables — op 'schema' with the definition diff.
-- `batch_id` groups one user action (a paste, an import, a type change) for
-- display and undo: RPCs take an optional p_batch_id; otherwise one batch per
-- transaction (the first log write mints it into a transaction-local GUC).
--
-- Visibility: everyone with access to the base, viewers included (§14.3).
-- Nobody writes it directly; the trigger functions are SECURITY DEFINER.

create table public.change_log (
  id         bigint generated always as identity primary key,
  base_id    uuid not null references public.bases (id) on delete cascade,
  dataset_id uuid,
  entry_id   uuid,
  field_id   uuid,
  field_path text[],
  op         text not null check (op in ('insert', 'update', 'delete', 'link', 'unlink', 'schema')),
  before     jsonb,
  after      jsonb,
  actor      uuid default auth.uid(),
  at         timestamptz not null default clock_timestamp(),
  batch_id   uuid not null
);
create index change_log_by_base on public.change_log (base_id, id desc);
create index change_log_by_entry on public.change_log (entry_id, id desc) where entry_id is not null;
create index change_log_by_batch on public.change_log (batch_id);

create or replace function public.change_log_refuse_update()
returns trigger
language plpgsql
as $$
begin
  raise exception 'change_log is append-only.';
end $$;
create trigger change_log_append_only
  before update on public.change_log
  for each row execute function public.change_log_refuse_update();

alter table public.change_log enable row level security;
create policy "change_log select: base members" on public.change_log
  for select to authenticated
  using (public.can_view_base(base_id));
revoke all on public.change_log from anon, authenticated;
grant select on public.change_log to authenticated;

-- ---------------------------------------------------------------------------
-- Batches
-- ---------------------------------------------------------------------------
create or replace function public.change_batch_id()
returns uuid
language plpgsql
volatile
set search_path = public, extensions
as $$
declare
  v text := current_setting('bases.batch_id', true);
begin
  if v is null or v = '' then
    v := gen_random_uuid()::text;
    perform set_config('bases.batch_id', v, true);
  end if;
  return v::uuid;
end $$;

-- RPCs call this with the caller's p_batch_id (or NULL for a fresh one) so
-- several calls can share one batch (a 200-cell paste = one undo step).
create or replace function public.begin_change_batch(p_batch_id uuid)
returns uuid
language plpgsql
volatile
set search_path = public, extensions
as $$
begin
  if p_batch_id is not null then
    perform set_config('bases.batch_id', p_batch_id::text, true);
    return p_batch_id;
  end if;
  return public.change_batch_id();
end $$;

-- ---------------------------------------------------------------------------
-- Per-path diff of two JSON values (objects recurse; everything else is a leaf).
-- ---------------------------------------------------------------------------
create or replace function public.jsonb_diff_paths(p_old jsonb, p_new jsonb, p_prefix text[] default '{}')
returns table (path text[], before jsonb, after jsonb)
language plpgsql
immutable
set search_path = public, extensions
as $$
declare
  k text;
begin
  if jsonb_typeof(p_old) = 'object' and jsonb_typeof(p_new) = 'object' then
    for k in
      select x from jsonb_object_keys(p_old) x
      union
      select x from jsonb_object_keys(p_new) x
      order by 1
    loop
      if (p_old -> k) is distinct from (p_new -> k) then
        return query select * from public.jsonb_diff_paths(p_old -> k, p_new -> k, p_prefix || k);
      end if;
    end loop;
  elsif p_old is distinct from p_new then
    path := p_prefix;
    before := p_old;
    after := p_new;
    return next;
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- Writers
-- ---------------------------------------------------------------------------
create or replace function public.change_log_entries()
returns trigger
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_dataset uuid := coalesce(new.dataset_id, old.dataset_id);
  v_base    uuid;
  v_batch   uuid;
  d         record;
begin
  -- A cascade from a deleted table/base finds no dataset row: nothing to log
  -- (the table deletion itself is logged by change_log_datasets).
  select ds.base_id into v_base from public.datasets ds where ds.id = v_dataset;
  if v_base is null then
    return null;
  end if;
  v_batch := public.change_batch_id();
  if tg_op = 'INSERT' then
    insert into public.change_log (base_id, dataset_id, entry_id, op, after, batch_id)
      values (v_base, v_dataset, new.id, 'insert', new.data, v_batch);
  elsif tg_op = 'DELETE' then
    insert into public.change_log (base_id, dataset_id, entry_id, op, before, batch_id)
      values (v_base, v_dataset, old.id, 'delete', old.data, v_batch);
  elsif new.data is distinct from old.data then
    for d in select * from public.jsonb_diff_paths(old.data, new.data) loop
      insert into public.change_log
        (base_id, dataset_id, entry_id, field_id, field_path, op, before, after, batch_id)
      values (
        v_base, v_dataset, new.id, public.field_at_path(v_dataset, d.path), d.path,
        'update', d.before, d.after, v_batch
      );
    end loop;
  end if;
  return null;
end $$;

create trigger change_log_entries
  after insert or update or delete on public.entries
  for each row execute function public.change_log_entries();

create or replace function public.change_log_record_links()
returns trigger
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  r         public.record_links;
  v_dataset uuid;
begin
  if tg_op = 'DELETE' then
    r := old;
  else
    r := new;
  end if;
  if not exists (select 1 from public.bases b where b.id = r.base_id) then
    return null;
  end if;
  select f.dataset_id into v_dataset from public.fields f where f.id = r.field_id;
  if tg_op = 'INSERT' then
    insert into public.change_log (base_id, dataset_id, entry_id, field_id, op, after, batch_id)
      values (r.base_id, v_dataset, r.from_entry, r.field_id, 'link',
              jsonb_build_object('to', r.to_entry, 'position', r.position, 'inverse_position', r.inverse_position),
              public.change_batch_id());
  elsif tg_op = 'DELETE' then
    insert into public.change_log (base_id, dataset_id, entry_id, field_id, op, before, batch_id)
      values (r.base_id, v_dataset, r.from_entry, r.field_id, 'unlink',
              jsonb_build_object('to', r.to_entry, 'position', r.position, 'inverse_position', r.inverse_position),
              public.change_batch_id());
  elsif new.position is distinct from old.position or new.inverse_position is distinct from old.inverse_position then
    insert into public.change_log (base_id, dataset_id, entry_id, field_id, op, before, after, batch_id)
      values (r.base_id, v_dataset, r.from_entry, r.field_id, 'link',
              jsonb_build_object('to', old.to_entry, 'position', old.position, 'inverse_position', old.inverse_position),
              jsonb_build_object('to', new.to_entry, 'position', new.position, 'inverse_position', new.inverse_position),
              public.change_batch_id());
  end if;
  return null;
end $$;

create trigger change_log_record_links
  after insert or update or delete on public.record_links
  for each row execute function public.change_log_record_links();

create or replace function public.change_log_fields()
returns trigger
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_dataset uuid := coalesce(new.dataset_id, old.dataset_id);
  v_base    uuid;
  v_before  jsonb;
  v_after   jsonb;
begin
  select ds.base_id into v_base from public.datasets ds where ds.id = v_dataset;
  if v_base is null then
    return null;
  end if;
  if tg_op <> 'INSERT' then
    v_before := to_jsonb(old) - 'created_at' - 'updated_at';
  end if;
  if tg_op <> 'DELETE' then
    v_after := to_jsonb(new) - 'created_at' - 'updated_at';
  end if;
  if v_before is not distinct from v_after then
    return null;
  end if;
  insert into public.change_log (base_id, dataset_id, field_id, op, before, after, batch_id)
    values (v_base, v_dataset, coalesce(new.id, old.id), 'schema', v_before, v_after, public.change_batch_id());
  return null;
end $$;

create trigger change_log_fields
  after insert or update or delete on public.fields
  for each row execute function public.change_log_fields();

create or replace function public.change_log_datasets()
returns trigger
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_base   uuid := coalesce(new.base_id, old.base_id);
  v_before jsonb;
  v_after  jsonb;
begin
  if v_base is null or not exists (select 1 from public.bases b where b.id = v_base) then
    return null;
  end if;
  if tg_op <> 'INSERT' then
    v_before := jsonb_build_object(
      'table', 'dataset', 'title', old.title, 'description', old.description,
      'primary_field_id', old.primary_field_id, 'schema_extras', old.schema_extras,
      'is_junction', old.is_junction
    );
  end if;
  if tg_op <> 'DELETE' then
    v_after := jsonb_build_object(
      'table', 'dataset', 'title', new.title, 'description', new.description,
      'primary_field_id', new.primary_field_id, 'schema_extras', new.schema_extras,
      'is_junction', new.is_junction
    );
  end if;
  if v_before is not distinct from v_after then
    return null;
  end if;
  insert into public.change_log (base_id, dataset_id, op, before, after, batch_id)
    values (v_base, coalesce(new.id, old.id), 'schema', v_before, v_after, public.change_batch_id());
  return null;
end $$;

create trigger change_log_datasets
  after insert or update or delete on public.datasets
  for each row execute function public.change_log_datasets();
