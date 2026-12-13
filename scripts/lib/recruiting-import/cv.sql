-- Marks imported CVs as uploaded (scripts/import-recruiting-tally.mjs --cvs-dir). Data arrives as one
-- base64 JSON line on stdin: { cycle_id, actor, items: [{ application_id, cv_path }] }.
-- CV bookkeeping does not bump updated_at (see recruiting_applications_touch).
\set ON_ERROR_STOP on
\set QUIET on
begin;

create temp table recruiting_import_payload(chunk text) on commit drop;
\copy recruiting_import_payload(chunk) from pstdin

with doc as (
  select convert_from(decode(string_agg(chunk, '' order by ctid), 'base64'), 'UTF8')::jsonb as d from recruiting_import_payload
), items as (
  select d->>'cycle_id' as cycle_id, nullif(d->>'actor', '')::bigint as actor, (i->>'application_id')::uuid as application_id, i->>'cv_path' as cv_path
  from doc, jsonb_array_elements(d->'items') i
), updated as (
  update public.recruiting_applications a set cv_path = items.cv_path, cv_status = 'ok'
  from items
  where a.cycle_id = items.cycle_id and a.id = items.application_id
    and (a.cv_path is distinct from items.cv_path or a.cv_status <> 'ok')
  returning a.cycle_id, a.id, a.cv_path, items.actor
), events as (
  insert into public.recruiting_events(cycle_id, application_id, actor_member_id, type, payload)
  select cycle_id, id, actor, 'cv_imported', jsonb_build_object('cv_path', cv_path, 'source', 'import') from updated
  returning 1
)
select jsonb_build_object('ok', true, 'updated', (select count(*) from updated), 'events', (select count(*) from events))::text;

commit;
