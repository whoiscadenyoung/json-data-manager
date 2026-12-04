-- 0045_grid_rows.sql — Bases phase 3 (#374), design docs/bases-design.md §5/§8.
--
-- The editable grid's write path for multi-cell actions. One grid action
-- (a paste, a fill, a bulk delete, an undo) is one call and therefore one
-- transaction and one change_log batch:
--
--   apply_row_changes(dataset, creates?, updates?, deletes?, batch?) → jsonb
--     creates  [{id?, cells: [{path, value}]}]  new rows (the client may
--              choose the id so undo/redo can re-create a row it deleted)
--     updates  [{entry, path, value}]           cell writes (set_cell each)
--     deletes  uuid[]                           rows to remove
--   returns {created: [ids], updated: n, deleted: n}
--
-- SECURITY INVOKER: entries RLS (contributor+) is the gate, exactly like
-- set_cell, which every cell write goes through (path checks, select
-- options, the 0039 validation trigger). Rows outside `p_dataset` are
-- refused rather than silently skipped.

create or replace function public.apply_row_changes(
  p_dataset  uuid,
  p_creates  jsonb  default '[]'::jsonb,
  p_updates  jsonb  default '[]'::jsonb,
  p_deletes  uuid[] default '{}',
  p_batch_id uuid   default null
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
  v_updated integer := 0;
  v_deleted integer := 0;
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
     or jsonb_typeof(coalesce(p_updates, '[]'::jsonb)) <> 'array' then
    raise exception 'apply_row_changes takes arrays of creates and updates.';
  end if;
  v_batch := public.begin_change_batch(p_batch_id);

  -- Every named row must belong to this table.
  select x into v_stray
    from (
      select unnest(coalesce(p_deletes, '{}')) as x
      union all
      select (u ->> 'entry')::uuid from jsonb_array_elements(coalesce(p_updates, '[]'::jsonb)) u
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
    insert into public.entries (id, dataset_id, data)
      values (coalesce((rw ->> 'id')::uuid, gen_random_uuid()), p_dataset, '{}'::jsonb)
      returning id into v_id;
    v_created := v_created || v_id;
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

  return jsonb_build_object(
    'created', to_jsonb(v_created),
    'updated', v_updated,
    'deleted', v_deleted,
    'batch_id', v_batch
  );
end $$;

revoke execute on function public.apply_row_changes(uuid, jsonb, jsonb, uuid[], uuid) from public, anon;
grant execute on function public.apply_row_changes(uuid, jsonb, jsonb, uuid[], uuid) to authenticated, service_role;
