-- 0042_retire_references.sql — Bases phase 1 (#372), design §3.1/§11.1.
--
-- Links leave the jsonb: `record_links` (0040) replaces the `x-reference`
-- keyword's derived index and key-kind dataset relations.
--   * entry_references + its maintenance trigger/function are dropped. An
--     `x-reference` keyword left in a legacy schema is now inert (and a field
--     import keeps it verbatim in schema_extras, §4).
--   * dataset_relations keeps SPATIAL relations only; key rows are deleted
--     (data reset allowed) and the RPC loses its key branch.
--   * datasets_reindex_entries no longer fires on json_schema writes — it
--     existed for the reference index; search reindexing follows `properties`
--     only. (Base tables recompile json_schema on every field change; touching
--     every row each time would be needless.)

drop trigger if exists entry_refs_maintain_insert on public.entries;
drop trigger if exists entry_refs_maintain_update on public.entries;
drop trigger if exists entry_refs_maintain_delete on public.entries;
drop function if exists public.entry_refs_sync();
drop table if exists public.entry_references;

delete from public.dataset_relations where kind = 'key';
alter table public.dataset_relations drop constraint if exists dataset_relations_key_config_check;
alter table public.dataset_relations drop constraint if exists dataset_relations_kind_check;
alter table public.dataset_relations add constraint dataset_relations_kind_check check (kind = 'spatial');

drop trigger if exists datasets_reindex_entries on public.datasets;
create or replace function public.datasets_reindex_entries()
returns trigger
language plpgsql
security definer
set search_path = public, extensions
as $$
begin
  if new.properties is not distinct from old.properties then
    return null;
  end if;
  update public.entries e set data = e.data where e.dataset_id = new.id;
  return null;
end $$;
create trigger datasets_reindex_entries
  after update of properties on public.datasets
  for each row execute function public.datasets_reindex_entries();

create or replace function public.dataset_relation_records(p_relation uuid, p_project uuid, p_dataset uuid, p_entry uuid, p_bbox jsonb, p_offset integer DEFAULT 0, p_limit integer DEFAULT 200)
 RETURNS TABLE(entry_id uuid, data jsonb, geometry jsonb, geometry_type text, has_more boolean)
 LANGUAGE plpgsql
 SET search_path TO 'public', 'extensions'
AS $function$
declare
  v_rel            public.dataset_relations;
  v_other          uuid;
  v_clicked_is_from boolean;
  v_offset         integer := greatest(coalesce(p_offset, 0), 0);
  v_limit          integer := least(greatest(coalesce(p_limit, 200), 1), 500);
  v_pinned_version uuid;
begin
  -- The relation row, through the caller's RLS (a relation whose ends the
  -- viewer can't both see reads as not-found — the no-existence-leak rule).
  select * into v_rel from public.dataset_relations where id = p_relation;
  if v_rel.id is null then
    raise exception 'Relation not found or not visible.';
  end if;
  if p_dataset = v_rel.from_dataset then
    v_clicked_is_from := true;
    v_other := v_rel.to_dataset;
  elsif p_dataset = v_rel.to_dataset then
    v_clicked_is_from := false;
    v_other := v_rel.from_dataset;
  else
    raise exception 'The clicked dataset is not an end of this relation.';
  end if;
  if not exists (
    select 1 from public.entries e where e.id = p_entry and e.dataset_id = p_dataset
  ) then
    raise exception 'The clicked entry does not belong to the clicked dataset.';
  end if;

  -- The other side's pin: its membership in the consuming project (kind
  -- dataset) with a consumer_reference edge pinned at a version (0009).
  -- No membership / float / owned ⇒ live tables.
  select cr.pinned_version_id into v_pinned_version
  from public.project_artifacts pa
  join public.consumer_references cr
    on cr.consumer_id = pa.id::text and cr.consumer_kind = 'fork'
  where pa.project_id = p_project
    and pa.artifact_kind = 'dataset'
    and pa.artifact_id = v_other::text
    and cr.mode = 'pin'
  limit 1;

  if v_rel.kind <> 'spatial' then
    raise exception 'Only spatial relations remain; key relations became link fields.';
  end if;

  ------------------------------------------------------------------
  -- SPATIAL: PostGIS predicate between the clicked feature and the other
  -- side. The subject/object order comes from direction (§ preamble), and
  -- every combo reduces to ST_Within/ST_Intersects over (clicked, other):
  --   within   ⇒ ST_Within(subject, object) — other first when the OTHER
  --              side is the subject;
  --   contains ⇒ ST_Within(object, subject) — the within order SWAPPED;
  --   intersects ⇒ order-free.
  --   (Other-first ⇔ (predicate = 'within') = v_other_is_subject.)
  ------------------------------------------------------------------
  declare
    v_bbox               jsonb := p_bbox;
    v_min_lon            double precision;
    v_min_lat            double precision;
    v_max_lon            double precision;
    v_max_lat            double precision;
    v_clicked_geom       geometry;
    v_predicate          text;
    -- true ⇒ the other side's rows are the predicate's SUBJECT.
    v_other_is_subject   boolean;
  begin
    if v_bbox is null or jsonb_typeof(v_bbox) is distinct from 'array'
      or jsonb_array_length(v_bbox) <> 4 then
      raise exception 'p_bbox must be [minLon, minLat, maxLon, maxLat]';
    end if;
    if exists (select 1 from jsonb_array_elements(v_bbox) el where jsonb_typeof(el) <> 'number') then
      raise exception 'p_bbox must be four numbers';
    end if;
    v_min_lon := (v_bbox ->> 0)::double precision;
    v_min_lat := (v_bbox ->> 1)::double precision;
    v_max_lon := (v_bbox ->> 2)::double precision;
    v_max_lat := (v_bbox ->> 3)::double precision;
    if v_min_lon > v_max_lon or v_min_lat > v_max_lat then
      raise exception 'p_bbox must satisfy minLon <= maxLon and minLat <= maxLat';
    end if;

    -- The clicked feature's geometry, resolved server-side (tile-path clicks
    -- carry only the entry id). Storage-backed rows have no server geom —
    -- honestly empty (the same rows the tile path draws from Storage).
    select g.geom into v_clicked_geom
    from public.geometries g
    where g.entry_id = p_entry and g.geom is not null;
    if v_clicked_geom is null then
      return;
    end if;

    v_predicate := v_rel.config ->> 'predicate';
    v_other_is_subject :=
      case
        when v_predicate = 'intersects' then false  -- order-free; any branch is right
        when (v_rel.config ->> 'direction') = 'forward' then not v_clicked_is_from
        else v_clicked_is_from  -- reverse: the TO side is the subject
      end;

    if v_pinned_version is not null then
      -- Frozen side: bbox-envelope prefilter per row (cheap st_makeenvelope
      -- from the frozen [minLon,minLat,maxLon,maxLat] — no index, but no
      -- GeoJSON parse either); the exact predicate parses only the
      -- bbox-passing rows' verbatim geometry. Storage-backed frozen rows
      -- (geometry null) are skipped — publish_version's recorded caveat.
      return query
      select t.entry_id, t.data, t.geometry, t.geometry_type,
             t.page_size = v_limit + 1 as has_more
      from (
        select p.*, count(*) over () as page_size
        from (
          select q.*, row_number() over (order by q.entry_id) as rn
          from (
            select ve.entry_id, ve.data, ve.geometry, ve.geometry_type
            from public.version_entries ve
            where ve.version_id = v_pinned_version
              and ve.bbox is not null and ve.geometry is not null
              and st_makeenvelope(ve.bbox[1], ve.bbox[2], ve.bbox[3], ve.bbox[4], 4326)
                    && st_makeenvelope(v_min_lon, v_min_lat, v_max_lon, v_max_lat, 4326)
              and (
                case
                  when v_predicate = 'intersects' then
                    st_intersects(st_geomfromgeojson(ve.geometry::text), v_clicked_geom)
                  when (v_predicate = 'within') = v_other_is_subject then
                    st_within(st_geomfromgeojson(ve.geometry::text), v_clicked_geom)
                  else
                    st_within(v_clicked_geom, st_geomfromgeojson(ve.geometry::text))
                end
              )
            order by ve.ordinal
            offset v_offset
            limit v_limit + 1
          ) q
        ) p
      ) t
      where t.rn <= v_limit;
    else
      -- Live side: geom && envelope is served by geometries_geom_gist; the
      -- exact predicate rechecks the GiST candidates (the plan shape the
      -- perf criterion pins).
      return query
      select t.entry_id, t.data, t.geometry, t.geometry_type,
             t.page_size = v_limit + 1 as has_more
      from (
        select p.*, count(*) over () as page_size
        from (
          select q.*, row_number() over (order by q.entry_id) as rn
          from (
            select e.id as entry_id, e.data, g.source as geometry, e.geometry_type
            from public.entries e
            join public.geometries g on g.entry_id = e.id
            where e.dataset_id = v_other
              and g.geom is not null
              and g.geom && st_makeenvelope(v_min_lon, v_min_lat, v_max_lon, v_max_lat, 4326)
              and (
                case
                  when v_predicate = 'intersects' then st_intersects(g.geom, v_clicked_geom)
                  when (v_predicate = 'within') = v_other_is_subject then st_within(g.geom, v_clicked_geom)
                  else st_within(v_clicked_geom, g.geom)
                end
              )
            order by e.id
            offset v_offset
            limit v_limit + 1
          ) q
        ) p
      ) t
      where t.rn <= v_limit;
    end if;
    return;
  end;
end
$function$;
