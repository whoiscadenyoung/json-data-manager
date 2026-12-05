-- 0047_change_log_undo.sql — Bases phase 6 (#377), design docs/bases-design.md §8/§14.
--
-- Change log surfaces and undo over the 0041 change_log:
--
--   base_activity(base, limit?, before_batch_at?, actor?, dataset?, since?, until?)
--     → [{batch_id, actor, at, last_at, count, ops{op:n}, datasets[], rows[≤25]}]
--     newest batch first; everyone who can view the base (viewers included,
--     §14.3) — the change_log select policy is the gate (SECURITY INVOKER).
--   revert_batch(batch, force?) → {batch_id|null, reverted, conflicts[], skipped}
--     applies the inverse of a batch's DATA rows (insert/update/delete/link/
--     unlink) as ONE new logged batch. Contributors revert only batches that
--     are entirely theirs; managers/owners any batch (§14.2). If a later
--     change touched the same entry + field path (or the same link pair), the
--     call returns the conflicts and changes nothing unless `force`.
--     Schema rows are not reverted (reported in `skipped`).
--   restore_record(entry, log_id, force?) → same shape
--     managers/owners: undo every later data change of one record (its own
--     cells and its links in either direction) back to the state just after
--     change_log row `log_id`.
--
-- Inverses (applied newest first, invoker — entries/record_links RLS apply):
--   insert → delete the row     delete → re-insert it with its id and data
--   update → put `before` back at the path (absent → remove the key)
--   link   → remove the pair    unlink → re-add the pair (positions kept)

create or replace function public.base_activity(
  p_base     uuid,
  p_limit    integer default 50,
  p_before   timestamptz default null,
  p_actor    uuid default null,
  p_dataset  uuid default null,
  p_since    timestamptz default null,
  p_until    timestamptz default null
)
returns jsonb
language sql
stable
set search_path = public, extensions
as $$
  with batches as (
    select c.batch_id, min(c.at) as at, max(c.at) as last_at
    from public.change_log c
    where c.base_id = p_base
      and (p_actor is null or c.actor = p_actor)
      and (p_dataset is null or c.dataset_id = p_dataset)
      and (p_since is null or c.at >= p_since)
      and (p_until is null or c.at < p_until)
    group by c.batch_id
    having p_before is null or min(c.at) < p_before
    order by min(c.at) desc
    limit least(greatest(coalesce(p_limit, 50), 1), 200)
  )
  select coalesce(jsonb_agg(
    jsonb_build_object(
      'batch_id', b.batch_id,
      'at', b.at,
      'last_at', b.last_at,
      'actor', (select c.actor from public.change_log c where c.batch_id = b.batch_id order by c.id limit 1),
      'count', (select count(*) from public.change_log c where c.batch_id = b.batch_id),
      'ops', (select jsonb_object_agg(op, n) from (
                select c.op, count(*) as n from public.change_log c where c.batch_id = b.batch_id group by c.op
              ) o),
      'datasets', (select coalesce(jsonb_agg(distinct c.dataset_id), '[]'::jsonb)
                   from public.change_log c where c.batch_id = b.batch_id and c.dataset_id is not null),
      'rows', (select coalesce(jsonb_agg(to_jsonb(r) - 'base_id' order by r.id), '[]'::jsonb) from (
                 select * from public.change_log c where c.batch_id = b.batch_id order by c.id limit 25
               ) r)
    ) order by b.at desc), '[]'::jsonb)
  from batches b
$$;

-- The data rows of a set of change_log ids that a later change overlaps.
create or replace function public.change_log_conflicts(p_ids bigint[])
returns jsonb
language sql
stable
set search_path = public, extensions
as $$
  with mine as (
    select c.* from public.change_log c where c.id = any (p_ids)
      and c.op in ('insert', 'update', 'delete', 'link', 'unlink')
  ),
  hi as (select max(id) as id from mine)
  select coalesce(jsonb_agg(distinct jsonb_build_object(
    'id', later.id, 'entry_id', later.entry_id, 'field_path', later.field_path,
    'op', later.op, 'actor', later.actor, 'at', later.at)), '[]'::jsonb)
  from mine m, hi, public.change_log later
  where later.id > hi.id
    and not (later.id = any (p_ids))
    and later.entry_id = m.entry_id
    and (
      -- whole-row changes collide with anything on the row
      m.op in ('insert', 'delete') or later.op in ('insert', 'delete')
      -- same cell: one path is a prefix of the other
      or (m.op = 'update' and later.op = 'update'
          and (later.field_path[1:cardinality(m.field_path)] = m.field_path
               or m.field_path[1:cardinality(later.field_path)] = later.field_path))
      -- same link pair
      or (m.op in ('link', 'unlink') and later.op in ('link', 'unlink')
          and later.field_id = m.field_id
          and coalesce(later.after, later.before) ->> 'to' = coalesce(m.after, m.before) ->> 'to')
    )
$$;

-- Apply the inverse of change_log rows (newest first) in the current batch.
create or replace function public.change_log_apply_inverse(p_ids bigint[])
returns integer
language plpgsql
set search_path = public, extensions
as $$
declare
  c   public.change_log;
  n   integer := 0;
  v   jsonb;
begin
  -- Deleted rows come back first: their cascaded unlink rows may have been
  -- logged before or after the delete row, and re-linking needs both ends.
  for c in
    select * from public.change_log where id = any (p_ids)
      and op in ('insert', 'update', 'delete', 'link', 'unlink')
    order by (op = 'delete') desc, id desc
  loop
    if c.op = 'insert' then
      delete from public.entries where id = c.entry_id;
    elsif c.op = 'delete' then
      insert into public.entries (id, dataset_id, data)
        select c.entry_id, c.dataset_id, coalesce(c.before, '{}'::jsonb)
        where exists (select 1 from public.datasets d where d.id = c.dataset_id)
        on conflict (id) do nothing;
    elsif c.op = 'update' then
      select data into v from public.entries where id = c.entry_id;
      if found then
        if c.before is null then
          v := v #- c.field_path;
        else
          v := public.jsonb_set_deep(v, c.field_path, c.before);
        end if;
        update public.entries set data = v where id = c.entry_id and data is distinct from v;
      end if;
    elsif c.op = 'link' then
      if c.before is null then
        delete from public.record_links
          where field_id = c.field_id and from_entry = c.entry_id and to_entry = (c.after ->> 'to')::uuid;
      else
        update public.record_links
          set position = (c.before ->> 'position')::double precision,
              inverse_position = (c.before ->> 'inverse_position')::double precision
          where field_id = c.field_id and from_entry = c.entry_id and to_entry = (c.before ->> 'to')::uuid;
      end if;
    elsif c.op = 'unlink' then
      insert into public.record_links (field_id, from_entry, to_entry, position, inverse_position, base_id)
        select c.field_id, c.entry_id, (c.before ->> 'to')::uuid,
               (c.before ->> 'position')::double precision,
               (c.before ->> 'inverse_position')::double precision, c.base_id
        where exists (select 1 from public.entries e where e.id = c.entry_id)
          and exists (select 1 from public.entries e where e.id = (c.before ->> 'to')::uuid)
          and exists (select 1 from public.fields f where f.id = c.field_id)
        on conflict (field_id, from_entry, to_entry) do nothing;
    end if;
    n := n + 1;
  end loop;
  return n;
end $$;

create or replace function public.change_log_revert_ids(p_base uuid, p_ids bigint[], p_force boolean)
returns jsonb
language plpgsql
set search_path = public, extensions
as $$
declare
  v_conflicts jsonb;
  v_skipped   integer;
  v_batch     uuid;
  v_n         integer;
begin
  select count(*) into v_skipped from public.change_log where id = any (p_ids) and op = 'schema';
  v_conflicts := public.change_log_conflicts(p_ids);
  if jsonb_array_length(v_conflicts) > 0 and not coalesce(p_force, false) then
    return jsonb_build_object('batch_id', null, 'reverted', 0, 'conflicts', v_conflicts, 'skipped', v_skipped);
  end if;
  -- always a NEW batch, even inside a transaction that already logged one
  v_batch := public.begin_change_batch(gen_random_uuid());
  v_n := public.change_log_apply_inverse(p_ids);
  return jsonb_build_object('batch_id', v_batch, 'reverted', v_n, 'conflicts', v_conflicts, 'skipped', v_skipped);
end $$;

create or replace function public.revert_batch(p_batch uuid, p_force boolean default false)
returns jsonb
language plpgsql
set search_path = public, extensions
as $$
declare
  v_base   uuid;
  v_others boolean;
  v_ids    bigint[];
begin
  select c.base_id, bool_or(c.actor is distinct from auth.uid()), array_agg(c.id)
    into v_base, v_others, v_ids
    from public.change_log c where c.batch_id = p_batch
    group by c.base_id;
  if v_base is null then
    raise exception 'That change was not found.';
  end if;
  if not public.can_edit_base_data(v_base) then
    raise exception using errcode = '42501', message = 'You can view this base but not edit its data.';
  end if;
  if v_others and not public.can_edit_base_schema(v_base) then
    raise exception using errcode = '42501', message = 'Only managers can revert someone else''s changes.';
  end if;
  return public.change_log_revert_ids(v_base, v_ids, p_force);
end $$;

create or replace function public.restore_record(p_entry uuid, p_log_id bigint, p_force boolean default false)
returns jsonb
language plpgsql
set search_path = public, extensions
as $$
declare
  v_base uuid;
  v_ids  bigint[];
begin
  select c.base_id into v_base from public.change_log c where c.id = p_log_id;
  if v_base is null then
    raise exception 'That point in the history was not found.';
  end if;
  if not public.can_edit_base_schema(v_base) then
    raise exception using errcode = '42501', message = 'Only managers can restore a record.';
  end if;
  select coalesce(array_agg(c.id), '{}') into v_ids
    from public.change_log c
    where c.base_id = v_base and c.id > p_log_id
      and c.op in ('update', 'link', 'unlink')
      and (c.entry_id = p_entry
           or (c.op in ('link', 'unlink') and coalesce(c.after, c.before) ->> 'to' = p_entry::text));
  if cardinality(v_ids) = 0 then
    return jsonb_build_object('batch_id', null, 'reverted', 0, 'conflicts', '[]'::jsonb, 'skipped', 0);
  end if;
  -- every later change is being undone on purpose: no conflict prompt
  return public.change_log_revert_ids(v_base, v_ids, true);
end $$;

do $$
declare
  fn text;
begin
  foreach fn in array array[
    'public.base_activity(uuid, integer, timestamptz, uuid, uuid, timestamptz, timestamptz)',
    'public.revert_batch(uuid, boolean)',
    'public.restore_record(uuid, bigint, boolean)'
  ] loop
    execute format('revoke execute on function %s from public, anon', fn);
    execute format('grant execute on function %s to authenticated, service_role', fn);
  end loop;
  foreach fn in array array[
    'public.change_log_conflicts(bigint[])',
    'public.change_log_apply_inverse(bigint[])',
    'public.change_log_revert_ids(uuid, bigint[], boolean)'
  ] loop
    -- invoker helpers called from the RPCs above; callable but not advertised
    execute format('revoke execute on function %s from public, anon', fn);
    execute format('grant execute on function %s to authenticated, service_role', fn);
  end loop;
end $$;
