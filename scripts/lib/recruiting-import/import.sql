-- Recruiting import (scripts/import-recruiting-tally.mjs). Run by psql with the import document as one
-- base64 line on stdin (never interpolated into SQL). Everything happens in one transaction; with
-- `-v dry_run=1` it is rolled back at the end, so a dry run reports exact counts and writes nothing.
--
-- The import never queues or sends messages, creates the cycle with automation_enabled = false and
-- refuses to write into a cycle that has automation enabled.
\set ON_ERROR_STOP on
\set QUIET on
begin;

create temp table recruiting_import_payload(chunk text) on commit drop;
\copy recruiting_import_payload(chunk) from pstdin

create function pg_temp.recruiting_import(p_doc jsonb) returns jsonb language plpgsql as $fn$
declare
  v_cycle_id text := p_doc->'cycle'->>'id';
  v_actor bigint := nullif(p_doc->>'actor', '')::bigint;
  v_cycle public.recruiting_cycles;
  v_cycle_created boolean := false;
  v_item jsonb;
  v_existing public.recruiting_applications;
  v_new public.recruiting_applications;
  v_found boolean;
  v_locked boolean;
  v_action text;
  v_patch jsonb;
  v_pipeline jsonb;
  v_full jsonb;
  v_owner bigint;
  v_co bigint[];
  v_member bigint;
  v_dropped integer;
  v_note text;
  v_note_id uuid;
  v_notes_added integer;
  v_events_added integer;
  v_last_payload jsonb;
  v_constraint text;
  v_results jsonb := '[]'::jsonb;
  v_summary jsonb;
begin
  if v_actor is not null and not exists (select 1 from public.members_main where id = v_actor) then
    raise exception 'Actor member % does not exist', v_actor;
  end if;

  select * into v_cycle from public.recruiting_cycles where id = v_cycle_id for update;
  if not found then
    -- Tally exports match form version 1 (the WiSe 26/27 questions), whatever the current default is.
    insert into public.recruiting_cycles(id, name, opens_at, closes_at, screening_due_at, form_version, automation_enabled, created_by)
      values (v_cycle_id, p_doc->'cycle'->>'name', (p_doc->'cycle'->>'opens_at')::timestamptz,
        (p_doc->'cycle'->>'closes_at')::timestamptz, (p_doc->'cycle'->>'screening_due_at')::timestamptz, 1, false, v_actor)
      returning * into v_cycle;
    insert into public.recruiting_events(cycle_id, actor_member_id, type, payload)
      values (v_cycle_id, v_actor, 'cycle_created', jsonb_build_object('name', v_cycle.name, 'source', 'import'));
    v_cycle_created := true;
  elsif v_cycle.automation_enabled then
    raise exception 'Cycle % has automation_enabled = true; the import only writes into cycles without automation', v_cycle_id;
  end if;

  for v_item in select value from jsonb_array_elements(p_doc->'applications') loop
    v_notes_added := 0;
    v_events_added := 0;
    v_dropped := 0;

    -- Key: cycle + normalised email; fall back to the Tally submission id (email corrected in Tally).
    select * into v_existing from public.recruiting_applications a
      where a.cycle_id = v_cycle_id and a.email_normalized = v_item->>'email_normalized' for update;
    v_found := found;
    if not v_found then
      select * into v_existing from public.recruiting_applications a
        where a.cycle_id = v_cycle_id and a.answers->>'tally_submission_id' = v_item->>'ref' for update;
      v_found := found;
    end if;

    if v_found and v_existing.source <> 'import' then
      v_results := v_results || jsonb_build_object('ref', v_item->>'ref', 'application_id', v_existing.id,
        'action', 'skipped_not_imported');
      continue;
    end if;

    -- Owner and co-interviewers must be existing members.
    v_owner := nullif(v_item->'pipeline'->>'owner_member_id', '')::bigint;
    if v_owner is not null and not exists (select 1 from public.members_main where id = v_owner) then
      v_owner := null; v_dropped := v_dropped + 1;
    end if;
    v_co := '{}';
    for v_member in select (value #>> '{}')::bigint from jsonb_array_elements(coalesce(v_item->'pipeline'->'co_interviewer_member_ids', '[]'::jsonb)) loop
      if not exists (select 1 from public.members_main where id = v_member) then
        v_dropped := v_dropped + 1;
      elsif v_member is distinct from v_owner and not (v_member = any(v_co)) then
        v_co := v_co || v_member;
      end if;
    end loop;

    v_patch := (v_item->'columns') || jsonb_build_object(
      'answers', v_item->'answers', 'department_ratings', v_item->'department_ratings', 'source', 'import');
    v_pipeline := (v_item->'pipeline') || jsonb_build_object(
      'owner_member_id', v_owner, 'co_interviewer_member_ids', to_jsonb(v_co), 'outcome_by', null);

    if v_found then
      v_locked := exists (select 1 from public.recruiting_events e
        where e.cycle_id = v_cycle_id and e.application_id = v_existing.id
          and e.type in ('invited','scheduled','rescheduled','interviewed','accepted','rejected','withdrawn','reopened'));
      v_new := jsonb_populate_record(v_existing, v_patch || case when v_locked then '{}'::jsonb else v_pipeline end);
      if to_jsonb(v_new) = to_jsonb(v_existing) then
        v_action := 'unchanged';
      else
        update public.recruiting_applications set
          full_name = v_new.full_name, email = v_new.email, email_normalized = v_new.email_normalized,
          linkedin_url = v_new.linkedin_url, github_url = v_new.github_url, in_munich = v_new.in_munich,
          motivation_remote = v_new.motivation_remote, university = v_new.university,
          university_other = v_new.university_other, subject = v_new.subject, degree = v_new.degree,
          degree_other = v_new.degree_other, semester = v_new.semester, hours_per_week = v_new.hours_per_week,
          hackathon_before = v_new.hackathon_before, onboarding_available = v_new.onboarding_available,
          privacy_consent_at = v_new.privacy_consent_at, submitted_at = v_new.submitted_at,
          answers = v_new.answers, department_ratings = v_new.department_ratings, source = v_new.source,
          stage = v_new.stage, outcome = v_new.outcome, outcome_at = v_new.outcome_at, outcome_by = v_new.outcome_by,
          final_department = v_new.final_department, owner_member_id = v_new.owner_member_id,
          co_interviewer_member_ids = v_new.co_interviewer_member_ids, interview_at = v_new.interview_at,
          last_outbound_at = v_new.last_outbound_at
        where cycle_id = v_cycle_id and id = v_existing.id
        returning * into v_new;
        v_action := 'updated';
      end if;
    else
      v_locked := false;
      for attempt in 1..6 loop
        v_full := jsonb_build_object(
            'id', gen_random_uuid(), 'cv_status', 'missing', 'follow_up_count', 0,
            'added_by_member_id', v_actor, 'created_at', now(), 'updated_at', now())
          || v_patch || v_pipeline
          || jsonb_build_object('cycle_id', v_cycle_id, 'reference', public.recruiting_new_reference(v_cycle_id));
        begin
          insert into public.recruiting_applications
            select (jsonb_populate_record(null::public.recruiting_applications, v_full)).*
            returning * into v_new;
          exit;
        exception when unique_violation then
          get stacked diagnostics v_constraint = constraint_name;
          if v_constraint not like '%reference%' or attempt = 6 then raise; end if;
        end;
      end loop;
      insert into public.recruiting_events(cycle_id, application_id, actor_member_id, type, payload, created_at)
        values (v_cycle_id, v_new.id, null, 'submitted',
          jsonb_build_object('source', 'import', 'reference', v_new.reference, 'tally_submission_id', v_item->>'ref'),
          v_new.submitted_at);
      v_events_added := v_events_added + 1;
      v_action := 'inserted';
    end if;

    -- Tracker notes: one note per distinct body, authored by the actor.
    for v_note in select value #>> '{}' from jsonb_array_elements(coalesce(v_item->'notes', '[]'::jsonb)) loop
      if char_length(btrim(v_note)) between 1 and 5000 and not exists (
          select 1 from public.recruiting_notes n where n.cycle_id = v_cycle_id and n.application_id = v_new.id and n.body = v_note) then
        insert into public.recruiting_notes(cycle_id, application_id, author_member_id, body)
          values (v_cycle_id, v_new.id, v_actor, v_note) returning id into v_note_id;
        insert into public.recruiting_events(cycle_id, application_id, actor_member_id, type, payload)
          values (v_cycle_id, v_new.id, v_actor, 'note_added', jsonb_build_object('note_id', v_note_id, 'source', 'import'));
        v_notes_added := v_notes_added + 1;
        v_events_added := v_events_added + 1;
      end if;
    end loop;

    -- Tracker state as an activity entry; a new entry only when it differs from the latest one.
    if jsonb_typeof(v_item->'tracker_event') = 'object' then
      select e.payload into v_last_payload from public.recruiting_events e
        where e.cycle_id = v_cycle_id and e.application_id = v_new.id and e.type = 'imported_tracker_state'
        order by e.created_at desc, e.id desc limit 1;
      if v_last_payload is distinct from v_item->'tracker_event' then
        insert into public.recruiting_events(cycle_id, application_id, actor_member_id, type, payload)
          values (v_cycle_id, v_new.id, v_actor, 'imported_tracker_state', v_item->'tracker_event');
        v_events_added := v_events_added + 1;
      end if;
      v_last_payload := null;
    end if;

    v_results := v_results || jsonb_build_object('ref', v_item->>'ref', 'application_id', v_new.id, 'action', v_action,
      'pipeline_locked', v_locked, 'notes_added', v_notes_added, 'events_added', v_events_added,
      'dropped_member_ids', v_dropped, 'cv_status', v_new.cv_status, 'cv_path', v_new.cv_path);
  end loop;

  select jsonb_build_object(
    'applications', (select count(*) from public.recruiting_applications where cycle_id = v_cycle_id),
    'by_stage', coalesce((select jsonb_object_agg(k, n) from (select stage k, count(*) n from public.recruiting_applications
      where cycle_id = v_cycle_id and outcome is null group by 1) s), '{}'::jsonb),
    'by_outcome', coalesce((select jsonb_object_agg(k, n) from (select coalesce(outcome, 'active') k, count(*) n
      from public.recruiting_applications where cycle_id = v_cycle_id group by 1) s), '{}'::jsonb),
    'by_owner', coalesce((select jsonb_object_agg(k, n) from (select coalesce(owner_member_id::text, 'none') k, count(*) n
      from public.recruiting_applications where cycle_id = v_cycle_id group by 1) s), '{}'::jsonb),
    'by_cv_status', coalesce((select jsonb_object_agg(k, n) from (select cv_status k, count(*) n
      from public.recruiting_applications where cycle_id = v_cycle_id group by 1) s), '{}'::jsonb),
    'notes', (select count(*) from public.recruiting_notes where cycle_id = v_cycle_id),
    'messages', (select count(*) from public.recruiting_messages where cycle_id = v_cycle_id),
    'automation_enabled', (select automation_enabled from public.recruiting_cycles where id = v_cycle_id)
  ) into v_summary;

  return jsonb_build_object('ok', true, 'cycle_created', v_cycle_created, 'results', v_results, 'database', v_summary);
end
$fn$;

select pg_temp.recruiting_import(convert_from(decode(string_agg(chunk, '' order by ctid), 'base64'), 'UTF8')::jsonb)::text
  from recruiting_import_payload;

\if :dry_run
rollback;
\else
commit;
\endif
