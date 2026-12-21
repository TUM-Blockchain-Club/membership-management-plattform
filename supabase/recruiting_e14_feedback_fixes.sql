-- Recruiting feedback fixes (E14):
--   1. Add `is_test` and `interviewed_at` columns to `recruiting_applications`.
--   2. Seed `is_test = false` in `recruiting_insert_application` and accept `p_is_test` in
--      `recruiting_add_manual_application`.
--   3. Reject reviews in `recruiting_submit_review` once an application has an outcome (`reviews_closed`).
--   4. Supersede obsolete queued outbound messages on transitions and applicant withdrawal.
--   5. Defer `next_follow_up_at` until `recruiting_mark_message_sent` confirms delivery of
--      `interview_invite` or `acceptance`.
--   6. Record `interviewed_at` on `mark_interviewed`, and `override_reason`/`bypassed_screening`
--      in `recruiting_events.payload` on `accept`.
--
-- Apply after supabase/recruiting.sql, recruiting_e4_mail.sql, recruiting_e9_golive.sql and
-- recruiting_e13_external_relations.sql. Idempotent (safe to re-run).

begin;

set local lock_timeout = '5s';

alter table public.recruiting_applications
  add column if not exists is_test boolean not null default false;

alter table public.recruiting_applications
  add column if not exists interviewed_at timestamptz;

-- Ensure jsonb_populate_record always receives a non-null default for `is_test`.
create or replace function public.recruiting_insert_application(p_cycle_id text, p_row jsonb)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare v_app public.recruiting_applications; v_constraint text; v_full jsonb;
begin
  for attempt in 1..6 loop
    v_full := jsonb_build_object(
        'id', gen_random_uuid(), 'submitted_at', now(), 'source', 'website', 'answers', '{}'::jsonb,
        'department_ratings', '{}'::jsonb, 'cv_status', 'missing', 'co_interviewer_member_ids', '[]'::jsonb,
        'follow_up_count', 0, 'is_test', false, 'created_at', now(), 'updated_at', now())
      || p_row
      || jsonb_build_object('cycle_id', p_cycle_id, 'reference', public.recruiting_new_reference(p_cycle_id),
        'stage', 'applied', 'outcome', null, 'outcome_at', null, 'outcome_by', null);
    begin
      insert into public.recruiting_applications
        select (jsonb_populate_record(null::public.recruiting_applications, v_full)).*
        returning * into v_app;
      return jsonb_build_object('ok', true, 'application', to_jsonb(v_app));
    exception when unique_violation then
      get stacked diagnostics v_constraint = constraint_name;
      if v_constraint like '%email%' then return public.recruiting_error('duplicate_email', 'email'); end if;
      if v_constraint like '%idempotency%' then return public.recruiting_error('conflict', 'idempotency_key'); end if;
      if v_constraint not like '%reference%' then raise; end if;
      -- Reference collision: try another code.
    end;
  end loop;
  raise exception 'Could not allocate an application reference';
end $$;

-- Replace the 4-argument signature with the 5-argument signature accepting `p_is_test`.
drop function if exists public.recruiting_add_manual_application(bigint, text, jsonb, text);

create or replace function public.recruiting_add_manual_application(
  p_actor_member_id bigint, p_cycle_id text, p_payload jsonb, p_cv_path text default null,
  p_is_test boolean default false)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare v_cycle public.recruiting_cycles; v_definition jsonb; v_prepared jsonb; v_cv_error jsonb; v_result jsonb;
  v_app public.recruiting_applications; v_cv text := nullif(public.recruiting_trim(coalesce(p_cv_path, '')), '');
  v_is_test boolean := coalesce(p_is_test, false);
begin
  if not public.recruiting_member_can(p_actor_member_id, 'access') then return public.recruiting_error('forbidden'); end if;
  select * into v_cycle from public.recruiting_cycles where id = p_cycle_id;
  if not found then return public.recruiting_error('not_found'); end if;
  select definition into v_definition from public.recruiting_form_versions where version = v_cycle.form_version;
  v_prepared := public.recruiting_prepare_application(v_definition, p_payload);
  if not (v_prepared->>'ok')::boolean then return v_prepared; end if;
  if v_cv is not null then
    v_cv_error := public.recruiting_check_cv(v_cv);
    if v_cv_error is not null then return v_cv_error; end if;
  end if;
  if exists (select 1 from public.recruiting_applications a
             where a.cycle_id = v_cycle.id and a.email_normalized = v_prepared->'row'->>'email_normalized') then
    return public.recruiting_error('duplicate_email', 'email');
  end if;
  v_result := public.recruiting_insert_application(v_cycle.id, (v_prepared->'row') || jsonb_build_object(
    'source', 'manual', 'added_by_member_id', p_actor_member_id, 'cv_path', v_cv,
    'cv_status', case when v_cv is null then 'missing' else 'pending_check' end,
    'is_test', v_is_test));
  if not (v_result->>'ok')::boolean then return v_result; end if;
  v_app := jsonb_populate_record(null::public.recruiting_applications, v_result->'application');
  insert into public.recruiting_events(cycle_id, application_id, actor_member_id, type, payload)
    values (v_app.cycle_id, v_app.id, p_actor_member_id, 'added_manually',
      jsonb_build_object('reference', v_app.reference, 'is_test', v_is_test));
  return jsonb_build_object('ok', true, 'application_id', v_app.id, 'reference', v_app.reference, 'cycle_id', v_app.cycle_id);
end $$;

-- Lock down the new 5-argument signature to service_role only.
do $$ begin
  revoke all on function public.recruiting_add_manual_application(bigint,text,jsonb,text,boolean) from public;
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on function public.recruiting_add_manual_application(bigint,text,jsonb,text,boolean) from anon, authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.recruiting_add_manual_application(bigint,text,jsonb,text,boolean) to service_role;
  end if;
end $$;

create or replace function public.recruiting_submit_review(
  p_actor_member_id bigint, p_application_id uuid, p_state text, p_scores jsonb default '{}'::jsonb,
  p_recommendation text default null, p_comment text default null)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare v_app public.recruiting_applications; v_review public.recruiting_reviews; v_scores jsonb := coalesce(p_scores, '{}'::jsonb);
  v_comment text := nullif(public.recruiting_trim(coalesce(p_comment, '')), '');
  v_keys constant text[] := array['motivation','blockchain','proof_of_work','initiative','department_fit'];
begin
  if not public.recruiting_member_can(p_actor_member_id, 'access') then return public.recruiting_error('forbidden'); end if;
  select * into v_app from public.recruiting_applications where id = p_application_id limit 1;
  if not found then return public.recruiting_error('not_found'); end if;
  if v_app.outcome is not null then
    raise exception 'reviews_closed' using errcode = 'P0001';
  end if;
  if p_state is null or p_state not in ('submitted','skipped') then return public.recruiting_error('invalid_payload', 'state'); end if;
  if v_comment is not null and char_length(v_comment) > 2000 then return public.recruiting_error('invalid_payload', 'comment'); end if;
  if p_state = 'submitted' then
    if jsonb_typeof(v_scores) <> 'object'
       or (select count(*) from jsonb_object_keys(v_scores)) <> cardinality(v_keys)
       or exists (select 1 from jsonb_each(v_scores) s where not (s.key = any(v_keys))
                  or jsonb_typeof(s.value) <> 'number' or (s.value #>> '{}') !~ '^[1-4]$') then
      return public.recruiting_error('invalid_payload', 'scores');
    end if;
    if p_recommendation is null or p_recommendation not in ('strong_no','no','yes','strong_yes') then
      return public.recruiting_error('invalid_payload', 'recommendation');
    end if;
  else
    v_scores := '{}'::jsonb;
  end if;
  insert into public.recruiting_reviews(cycle_id, application_id, reviewer_member_id, kind, state, scores, recommendation, comment)
    values (v_app.cycle_id, v_app.id, p_actor_member_id, 'board', p_state, v_scores,
      case when p_state = 'submitted' then p_recommendation end, v_comment)
  on conflict (application_id, reviewer_member_id, kind) do update set
    state = excluded.state, scores = excluded.scores, recommendation = excluded.recommendation,
    comment = excluded.comment, submitted_at = now(), updated_at = now()
  returning * into v_review;
  insert into public.recruiting_events(cycle_id, application_id, actor_member_id, type, payload)
    values (v_app.cycle_id, v_app.id, p_actor_member_id,
      case when p_state = 'submitted' then 'review_submitted' else 'review_skipped' end,
      jsonb_build_object('recommendation', v_review.recommendation));
  return jsonb_build_object('ok', true, 'review', to_jsonb(v_review));
end $$;

create or replace function public.recruiting_withdraw_application(p_token text)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare v_app public.recruiting_applications; v_status text; v_automation boolean;
begin
  if p_token is null or p_token !~ '^[0-9a-f]{64}$' then
    return jsonb_build_object('ok', false, 'status', 'invalid');
  end if;
  select * into v_app from public.recruiting_applications
    where withdraw_token_hash = public.recruiting_hash_token(p_token) limit 1 for update;
  if not found then return jsonb_build_object('ok', false, 'status', 'invalid'); end if;
  v_status := public.recruiting_withdraw_status(v_app);
  if v_status = 'withdrawn' then return jsonb_build_object('ok', true, 'status', 'withdrawn'); end if;
  if v_status <> 'active' then return jsonb_build_object('ok', false, 'status', v_status); end if;

  update public.recruiting_applications
    set outcome = 'withdrawn', outcome_at = now(), outcome_by = null, next_follow_up_at = null
    where cycle_id = v_app.cycle_id and id = v_app.id
    returning * into v_app;

  update public.recruiting_messages
    set state = 'failed', last_error = 'superseded_by_transition', updated_at = now()
    where cycle_id = v_app.cycle_id and application_id = v_app.id
      and direction = 'out' and state = 'queued';

  insert into public.recruiting_events(cycle_id, application_id, type, payload)
    values (v_app.cycle_id, v_app.id, 'withdrawn', jsonb_build_object('by', 'applicant'));
  select automation_enabled into v_automation from public.recruiting_cycles where id = v_app.cycle_id;
  if v_automation then
    perform public.recruiting_queue_message(v_app, 'withdrawal_confirmed', public.recruiting_applicant_variables(v_app), null);
  end if;
  return jsonb_build_object('ok', true, 'status', 'withdrawn');
end $$;

create or replace function public.recruiting_transition(
  p_actor_member_id bigint, p_application_id uuid, p_action text, p_payload jsonb default '{}'::jsonb,
  p_expected_updated_at timestamptz default null)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  v_app public.recruiting_applications; v_new public.recruiting_applications; v_cycle public.recruiting_cycles;
  v_actor public.members_main; v_payload jsonb := coalesce(p_payload, '{}'::jsonb);
  v_template text; v_event text; v_follow boolean := false; v_message_id uuid; v_co bigint[]; v_value jsonb;
  v_review_count integer := 0; v_bypassed_screening boolean := false; v_override_reason text := null;
  v_event_payload jsonb;
begin
  if not public.recruiting_member_can(p_actor_member_id, 'access') then return public.recruiting_error('forbidden'); end if;
  if p_action is null or p_action not in ('invite','schedule','mark_interviewed','accept','reject','withdraw','reopen') then
    return public.recruiting_error('invalid_payload', 'action');
  end if;
  if jsonb_typeof(v_payload) <> 'object' then return public.recruiting_error('invalid_payload', 'payload'); end if;
  if p_action = 'reopen' and not public.recruiting_member_can(p_actor_member_id, 'manage_cycles') then
    return public.recruiting_error('forbidden');
  end if;

  select * into v_app from public.recruiting_applications where id = p_application_id limit 1 for update;
  if not found then return public.recruiting_error('not_found'); end if;
  if p_expected_updated_at is not null and v_app.updated_at <> p_expected_updated_at then
    return public.recruiting_error('conflict') || jsonb_build_object('application', public.recruiting_application_json(v_app));
  end if;
  select * into v_cycle from public.recruiting_cycles where id = v_app.cycle_id;
  select * into v_actor from public.members_main where id = p_actor_member_id;
  v_new := v_app;

  if p_action = 'reopen' then
    if v_app.outcome is null then return public.recruiting_error('invalid_transition'); end if;
  elsif v_app.outcome is not null then
    return public.recruiting_error('invalid_transition');
  end if;

  case p_action
  when 'invite' then
    if v_app.stage <> 'applied' then return public.recruiting_error('invalid_transition'); end if;
    if nullif(btrim(coalesce(v_actor.booking_url, '')), '') is null then return public.recruiting_error('missing_booking_link'); end if;
    v_new.stage := 'invited'; v_new.owner_member_id := p_actor_member_id;
    v_template := 'interview_invite'; v_event := 'invited'; v_follow := true;
  when 'schedule' then
    if v_app.stage not in ('invited','scheduled') then return public.recruiting_error('invalid_transition'); end if;
    if jsonb_typeof(v_payload->'interview_at') is distinct from 'string' then
      return public.recruiting_error('invalid_payload', 'interview_at');
    end if;
    begin
      v_new.interview_at := (v_payload->>'interview_at')::timestamptz;
    exception when others then
      return public.recruiting_error('invalid_payload', 'interview_at');
    end;
    if v_payload ? 'co_interviewer_member_ids' then
      v_value := v_payload->'co_interviewer_member_ids';
      if jsonb_typeof(v_value) = 'null' then
        v_co := '{}';
      elsif jsonb_typeof(v_value) <> 'array' or exists (
          select 1 from jsonb_array_elements(v_value) e
          where jsonb_typeof(e) <> 'number' or (e #>> '{}') !~ '^[0-9]+$') then
        return public.recruiting_error('invalid_payload', 'co_interviewer_member_ids');
      else
        select coalesce(array_agg(distinct (e #>> '{}')::bigint), '{}') into v_co from jsonb_array_elements(v_value) e;
        if cardinality(v_co) > 5 or (select count(*) from public.members_main m where m.id = any(v_co)) <> cardinality(v_co) then
          return public.recruiting_error('invalid_payload', 'co_interviewer_member_ids');
        end if;
      end if;
      v_new.co_interviewer_member_ids := v_co;
    end if;
    v_event := case when v_app.stage = 'scheduled' then 'rescheduled' else 'scheduled' end;
    v_new.stage := 'scheduled';
  when 'mark_interviewed' then
    if v_app.stage <> 'scheduled' then return public.recruiting_error('invalid_transition'); end if;
    begin
      v_new.interviewed_at := coalesce(nullif(v_payload->>'interviewed_at', '')::timestamptz, now());
    exception when others then
      return public.recruiting_error('invalid_payload', 'interviewed_at');
    end;
    v_new.stage := 'interviewed'; v_event := 'interviewed';
  when 'accept' then
    if nullif(btrim(coalesce(v_actor.booking_url, '')), '') is null then return public.recruiting_error('missing_booking_link'); end if;
    if v_payload ? 'final_department' and jsonb_typeof(v_payload->'final_department') <> 'null' then
      if v_payload->>'final_department' not in
         ('Marketing','Legal & Finance','Industry','IT & Development','Web3 Talents','External Relations','Research') then
        return public.recruiting_error('invalid_payload', 'final_department');
      end if;
      v_new.final_department := v_payload->>'final_department';
    end if;
    if v_payload ? 'override_reason' and jsonb_typeof(v_payload->'override_reason') = 'string' then
      v_override_reason := nullif(public.recruiting_trim(v_payload->>'override_reason'), '');
    end if;
    select count(*) into v_review_count
      from public.recruiting_reviews r
      where r.cycle_id = v_app.cycle_id
        and r.application_id = v_app.id
        and r.kind = 'board'
        and r.state = 'submitted';
    v_bypassed_screening := (v_app.stage <> 'interviewed' or v_review_count < 2);
    v_new.outcome := 'accepted'; v_new.outcome_at := now(); v_new.outcome_by := p_actor_member_id;
    v_new.owner_member_id := p_actor_member_id;
    v_template := 'acceptance'; v_event := 'accepted'; v_follow := true;
  when 'reject' then
    if v_payload ? 'reason' and jsonb_typeof(v_payload->'reason') <> 'null' then
      if jsonb_typeof(v_payload->'reason') <> 'string' or char_length(v_payload->>'reason') > 2000 then
        return public.recruiting_error('invalid_payload', 'reason');
      end if;
      v_new.rejection_reason := nullif(public.recruiting_trim(v_payload->>'reason'), '');
    end if;
    v_new.outcome := 'rejected'; v_new.outcome_at := now(); v_new.outcome_by := p_actor_member_id;
    v_template := 'rejection'; v_event := 'rejected';
  when 'withdraw' then
    v_new.outcome := 'withdrawn'; v_new.outcome_at := now(); v_new.outcome_by := p_actor_member_id;
    v_event := 'withdrawn';
  when 'reopen' then
    v_new.outcome := null; v_new.outcome_at := null; v_new.outcome_by := null;
    v_new.final_department := null; v_new.rejection_reason := null; v_new.unresponsive_at := null;
    v_event := 'reopened';
  end case;

  -- Follow-ups (plan 10.4): next_follow_up_at stays null until recruiting_mark_message_sent
  -- confirms delivery of interview_invite / acceptance; invite/accept reset the counter.
  v_new.next_follow_up_at := null;
  if v_follow and v_cycle.automation_enabled then
    v_new.follow_up_count := 0;
    v_new.unresponsive_at := null;
  end if;

  update public.recruiting_applications set
    stage = v_new.stage, outcome = v_new.outcome, outcome_at = v_new.outcome_at, outcome_by = v_new.outcome_by,
    owner_member_id = v_new.owner_member_id, co_interviewer_member_ids = v_new.co_interviewer_member_ids,
    interview_at = v_new.interview_at, interviewed_at = v_new.interviewed_at,
    final_department = v_new.final_department, rejection_reason = v_new.rejection_reason,
    next_follow_up_at = v_new.next_follow_up_at, follow_up_count = v_new.follow_up_count,
    unresponsive_at = v_new.unresponsive_at
  where cycle_id = v_app.cycle_id and id = v_app.id
  returning * into v_new;

  -- Supersede any pending queued outbound messages rendered obsolete by this transition.
  if p_action in ('withdraw', 'accept', 'reject') then
    update public.recruiting_messages
      set state = 'failed', last_error = 'superseded_by_transition', updated_at = now()
      where cycle_id = v_app.cycle_id and application_id = v_app.id
        and direction = 'out' and state = 'queued';
  elsif p_action in ('schedule', 'mark_interviewed') then
    update public.recruiting_messages
      set state = 'failed', last_error = 'superseded_by_transition', updated_at = now()
      where cycle_id = v_app.cycle_id and application_id = v_app.id
        and direction = 'out' and state = 'queued'
        and template_key in ('interview_invite', 'interview_invite_follow_up');
  elsif p_action = 'reopen' then
    update public.recruiting_messages
      set state = 'failed', last_error = 'superseded_by_transition', updated_at = now()
      where cycle_id = v_app.cycle_id and application_id = v_app.id
        and direction = 'out' and state = 'queued'
        and template_key in ('acceptance', 'acceptance_follow_up', 'rejection', 'withdrawal_confirmed');
  end if;

  v_event_payload := v_payload || jsonb_build_object(
    'from_stage', v_app.stage, 'to_stage', v_new.stage, 'from_outcome', v_app.outcome, 'to_outcome', v_new.outcome);
  if p_action = 'accept' then
    v_event_payload := v_event_payload || jsonb_build_object(
      'bypassed_screening', v_bypassed_screening,
      'override_reason', v_override_reason);
  end if;

  insert into public.recruiting_events(cycle_id, application_id, actor_member_id, type, payload)
    values (v_new.cycle_id, v_new.id, p_actor_member_id, v_event, v_event_payload);

  if v_template is not null and v_cycle.automation_enabled then
    v_message_id := public.recruiting_queue_message(v_new, v_template,
      public.recruiting_applicant_variables(v_new) || jsonb_build_object(
        'sender_name', coalesce(v_actor."Name", ''),
        'sender_role', coalesce(nullif(btrim(coalesce(v_actor."Department", '')), ''), btrim(coalesce(v_actor."Role", ''))),
        'booking_link', coalesce(v_actor.booking_url, '')),
      p_actor_member_id);
  end if;

  return jsonb_build_object('ok', true, 'application', public.recruiting_application_json(v_new), 'message_id', v_message_id);
end $$;

create or replace function public.recruiting_mark_message_sent(
  p_id uuid, p_gmail_message_id text, p_gmail_thread_id text, p_subject text, p_html text, p_text text,
  p_from_email text default null)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare v_message public.recruiting_messages;
begin
  update public.recruiting_messages set state = 'sent', sent_at = now(), gmail_message_id = p_gmail_message_id,
      gmail_thread_id = p_gmail_thread_id, subject = p_subject, body_html = p_html, body_text = p_text,
      from_email = coalesce(p_from_email, from_email), last_error = null, updated_at = now()
    where id = p_id and direction = 'out' and state = 'sending'
    returning * into v_message;
  if not found then
    return public.recruiting_error(case when exists (select 1 from public.recruiting_messages where id = p_id)
      then 'invalid_state' else 'not_found' end);
  end if;
  update public.recruiting_applications a set
      last_outbound_at = now(),
      gmail_thread_id = coalesce(a.gmail_thread_id, p_gmail_thread_id),
      next_follow_up_at = case
        when v_message.template_key = 'interview_invite'
          and a.outcome is null
          and a.stage = 'invited'
          and (a.last_inbound_at is null or a.last_inbound_at < now())
          and exists (select 1 from public.recruiting_cycles c where c.id = a.cycle_id and c.automation_enabled)
        then now() + interval '4 days'
        when v_message.template_key = 'acceptance'
          and a.outcome = 'accepted'
          and (a.last_inbound_at is null or a.last_inbound_at < now())
          and exists (select 1 from public.recruiting_cycles c where c.id = a.cycle_id and c.automation_enabled)
        then now() + interval '4 days'
        else a.next_follow_up_at
      end
    where a.cycle_id = v_message.cycle_id and a.id = v_message.application_id;
  insert into public.recruiting_events(cycle_id, application_id, actor_member_id, type, payload)
    values (v_message.cycle_id, v_message.application_id, v_message.triggered_by_member_id, 'message_sent',
      jsonb_build_object('message_id', v_message.id, 'template_key', v_message.template_key));
  return jsonb_build_object('ok', true, 'message', to_jsonb(v_message));
end $$;

commit;
