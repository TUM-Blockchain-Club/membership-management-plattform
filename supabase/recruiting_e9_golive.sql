-- Recruiting go-live adjustments (2026-12-14, board decisions recorded in docs/recruiting/go-live-log.md).
--
-- 1. `final_department` of an accepted application uses the member-side spelling
--    (`members_main."Department"`, `cms_departments`): "External Relations" instead of the form's
--    "External Affairs". The form, its ratings and `department_ratings` keep "External Affairs".
--    recruiting_transition is recreated from supabase/recruiting.sql with only that list changed;
--    `create or replace` keeps its grants (service_role only). TS mirror: RECRUITING_FINAL_DEPARTMENTS.
-- 2. Withdraw links are built from https://tum-blockchain.com (without www).
--
-- Apply after supabase/recruiting.sql, recruiting_e0_form_v2.sql and recruiting_e4_mail.sql.
-- Idempotent (safe to re-run).

begin;

update public.recruiting_applications set final_department = 'External Relations'
where final_department = 'External Affairs';

update public.recruiting_settings set value = 'https://tum-blockchain.com', updated_at = now()
where key = 'website_base_url' and value = 'https://www.tum-blockchain.com';

create or replace function public.recruiting_transition(
  p_actor_member_id bigint, p_application_id uuid, p_action text, p_payload jsonb default '{}'::jsonb,
  p_expected_updated_at timestamptz default null)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  v_app public.recruiting_applications; v_new public.recruiting_applications; v_cycle public.recruiting_cycles;
  v_actor public.members_main; v_payload jsonb := coalesce(p_payload, '{}'::jsonb);
  v_template text; v_event text; v_follow boolean := false; v_message_id uuid; v_co bigint[]; v_value jsonb;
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

  -- Follow-ups (plan 10.4): invite/accept start the 4/8-day sequence; any other move stops it.
  if v_follow and v_cycle.automation_enabled then
    v_new.next_follow_up_at := now() + interval '4 days'; v_new.follow_up_count := 0; v_new.unresponsive_at := null;
  else
    v_new.next_follow_up_at := null;
  end if;

  update public.recruiting_applications set
    stage = v_new.stage, outcome = v_new.outcome, outcome_at = v_new.outcome_at, outcome_by = v_new.outcome_by,
    owner_member_id = v_new.owner_member_id, co_interviewer_member_ids = v_new.co_interviewer_member_ids,
    interview_at = v_new.interview_at, final_department = v_new.final_department,
    rejection_reason = v_new.rejection_reason, next_follow_up_at = v_new.next_follow_up_at,
    follow_up_count = v_new.follow_up_count, unresponsive_at = v_new.unresponsive_at
  where cycle_id = v_app.cycle_id and id = v_app.id
  returning * into v_new;

  insert into public.recruiting_events(cycle_id, application_id, actor_member_id, type, payload)
    values (v_new.cycle_id, v_new.id, p_actor_member_id, v_event, v_payload || jsonb_build_object(
      'from_stage', v_app.stage, 'to_stage', v_new.stage, 'from_outcome', v_app.outcome, 'to_outcome', v_new.outcome));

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

commit;
