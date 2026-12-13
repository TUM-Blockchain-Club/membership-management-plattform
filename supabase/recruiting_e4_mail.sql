-- Recruiting email engine (E4): Gmail reply sync, follow-ups, CV check and outbox helpers.
--
-- Apply after supabase/recruiting.sql. Idempotent (safe to re-run). Every function is
-- SECURITY DEFINER with an empty search_path and executable by service_role only; the platform's
-- cron jobs (app/api/cron/recruiting/[job]) and lib/server/recruiting/mail/** call them.
-- See docs/database/schema.md ("Recruiting email engine (E4)").

begin;

-- RFC 5322 Message-ID of a sent or received message, used for In-Reply-To/References when a
-- follow-up continues the thread. Headers only; no body of inbound mail is ever stored.
alter table public.recruiting_messages add column if not exists rfc_message_id text;

-- ---------------------------------------------------------------------------------------------
-- Gmail sync: record one message seen in the recruiting@ mailbox (metadata only)
-- ---------------------------------------------------------------------------------------------
-- p_direction 'in'  = written by someone else to recruiting@ (applicant reply),
--             'out' = sent from recruiting@ in Gmail by a board member (not through the platform).
-- Matching: first by Gmail thread (our sent messages / the application's thread), then by the
-- counterpart address (sender for 'in', recipient for 'out') among active applications
-- (no outcome, or accepted) of cycles that are not closed; the newest application wins.
-- Idempotent by gmail_message_id. Returns {ok, status: recorded|duplicate|unmatched, application_id?}.
create or replace function public.recruiting_mail_record_message(
  p_gmail_message_id text, p_gmail_thread_id text, p_direction text, p_counterpart_email text,
  p_from_email text, p_to_email text, p_rfc_message_id text, p_at timestamptz)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  v_app public.recruiting_applications;
  v_email text := lower(btrim(coalesce(p_counterpart_email, '')));
  v_at timestamptz := coalesce(p_at, now());
  v_message_id uuid;
begin
  if coalesce(btrim(p_gmail_message_id), '') = '' or p_direction not in ('in', 'out') then
    return public.recruiting_error('invalid_payload', 'gmail_message_id');
  end if;
  if exists (select 1 from public.recruiting_messages where gmail_message_id = p_gmail_message_id) then
    return jsonb_build_object('ok', true, 'status', 'duplicate');
  end if;

  if coalesce(p_gmail_thread_id, '') <> '' then
    select a.* into v_app from public.recruiting_applications a
      where a.gmail_thread_id = p_gmail_thread_id
         or a.id in (select m.application_id from public.recruiting_messages m where m.gmail_thread_id = p_gmail_thread_id)
      order by a.submitted_at desc limit 1;
  end if;
  if v_app.id is null and v_email <> '' then
    select a.* into v_app from public.recruiting_applications a
      join public.recruiting_cycles c on c.id = a.cycle_id
      where a.email_normalized = v_email
        and (a.outcome is null or a.outcome = 'accepted')
        and public.recruiting_phase_at(c.opens_at, c.closes_at, c.screening_due_at, now()) <> 'closed'
      order by a.submitted_at desc limit 1;
  end if;
  if v_app.id is null then
    return jsonb_build_object('ok', true, 'status', 'unmatched');
  end if;

  -- Serialise with pipeline transitions and follow-ups on the same application.
  perform 1 from public.recruiting_applications where cycle_id = v_app.cycle_id and id = v_app.id for update;

  insert into public.recruiting_messages(cycle_id, application_id, direction, template_key, variables, to_email,
      from_email, state, attempts, gmail_message_id, gmail_thread_id, rfc_message_id, sent_at, received_at,
      created_at, updated_at)
    values (v_app.cycle_id, v_app.id, p_direction, null, '{}'::jsonb, nullif(left(btrim(coalesce(p_to_email, '')), 320), ''),
      nullif(left(btrim(coalesce(p_from_email, '')), 320), ''),
      case when p_direction = 'in' then 'received' else 'sent' end, 0, p_gmail_message_id,
      nullif(p_gmail_thread_id, ''), nullif(left(btrim(coalesce(p_rfc_message_id, '')), 998), ''),
      case when p_direction = 'out' then v_at end, case when p_direction = 'in' then v_at end, now(), now())
    on conflict (gmail_message_id) where gmail_message_id is not null do nothing
    returning id into v_message_id;
  if v_message_id is null then
    return jsonb_build_object('ok', true, 'status', 'duplicate');
  end if;

  if p_direction = 'in' then
    -- A reply newer than our last email stops the follow-up sequence and clears "unresponsive".
    update public.recruiting_applications set
        last_inbound_at = greatest(coalesce(last_inbound_at, v_at), v_at),
        gmail_thread_id = coalesce(gmail_thread_id, nullif(p_gmail_thread_id, '')),
        next_follow_up_at = case when last_outbound_at is null or v_at >= last_outbound_at then null else next_follow_up_at end,
        unresponsive_at = case when last_outbound_at is null or v_at >= last_outbound_at then null else unresponsive_at end
      where cycle_id = v_app.cycle_id and id = v_app.id;
    insert into public.recruiting_events(cycle_id, application_id, type, payload)
      values (v_app.cycle_id, v_app.id, 'reply_received',
        jsonb_build_object('message_id', v_message_id, 'gmail_thread_id', nullif(p_gmail_thread_id, '')));
  else
    update public.recruiting_applications set
        last_outbound_at = greatest(coalesce(last_outbound_at, v_at), v_at),
        gmail_thread_id = coalesce(gmail_thread_id, nullif(p_gmail_thread_id, ''))
      where cycle_id = v_app.cycle_id and id = v_app.id;
    insert into public.recruiting_events(cycle_id, application_id, type, payload)
      values (v_app.cycle_id, v_app.id, 'message_sent',
        jsonb_build_object('message_id', v_message_id, 'template_key', null, 'via', 'gmail'));
  end if;
  return jsonb_build_object('ok', true, 'status', 'recorded', 'application_id', v_app.id, 'message_id', v_message_id);
end $$;

-- ---------------------------------------------------------------------------------------------
-- Follow-ups (plan 10.4)
-- ---------------------------------------------------------------------------------------------
-- For applications of cycles with automation enabled, stage `invited` (no outcome) or outcome
-- `accepted`, whose next_follow_up_at <= p_now:
--   * an unsent outbound message is pending      → wait (checked again next run);
--   * nothing was ever sent, or the applicant replied after our last email → stop the sequence;
--   * fewer than 2 follow-ups                    → queue the *_follow_up template in the same
--     thread (dispatch handles threading), follow_up_count + 1, next run 4 days later;
--   * 2 follow-ups sent and 4 more days passed   → set unresponsive_at, stop.
-- p_now exists for tests; the cron passes now(). Returns
-- {ok, queued: [{application_id, message_id}], unresponsive: [application_id], stopped: n}.
create or replace function public.recruiting_mail_queue_follow_ups(p_now timestamptz default now(), p_limit integer default 50)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  v_now timestamptz := coalesce(p_now, now());
  v_app public.recruiting_applications;
  v_template text; v_parent_templates text[]; v_vars jsonb; v_sender public.members_main;
  v_sender_id bigint; v_message_id uuid; v_number integer;
  v_queued jsonb := '[]'::jsonb; v_unresponsive jsonb := '[]'::jsonb; v_stopped integer := 0;
begin
  for v_app in
    select a.* from public.recruiting_applications a
      join public.recruiting_cycles c on c.id = a.cycle_id
      where a.next_follow_up_at is not null and a.next_follow_up_at <= v_now
        and c.automation_enabled
        and ((a.outcome is null and a.stage = 'invited') or a.outcome = 'accepted')
      order by a.next_follow_up_at
      limit greatest(1, least(coalesce(p_limit, 50), 500))
      for update of a skip locked
  loop
    if exists (select 1 from public.recruiting_messages m where m.application_id = v_app.id
               and m.direction = 'out' and m.state in ('queued', 'sending')) then
      continue;
    end if;
    if v_app.last_outbound_at is null
       or (v_app.last_inbound_at is not null and v_app.last_inbound_at >= v_app.last_outbound_at) then
      update public.recruiting_applications set next_follow_up_at = null
        where cycle_id = v_app.cycle_id and id = v_app.id;
      v_stopped := v_stopped + 1;
      continue;
    end if;
    if v_app.follow_up_count >= 2 then
      update public.recruiting_applications set unresponsive_at = v_now, next_follow_up_at = null
        where cycle_id = v_app.cycle_id and id = v_app.id;
      insert into public.recruiting_events(cycle_id, application_id, type, payload)
        values (v_app.cycle_id, v_app.id, 'marked_unresponsive', jsonb_build_object('follow_up_count', v_app.follow_up_count));
      v_unresponsive := v_unresponsive || to_jsonb(v_app.id);
      continue;
    end if;

    if v_app.outcome = 'accepted' then
      v_template := 'acceptance_follow_up'; v_parent_templates := array['acceptance', 'acceptance_follow_up'];
    else
      v_template := 'interview_invite_follow_up'; v_parent_templates := array['interview_invite', 'interview_invite_follow_up'];
    end if;
    -- Start from the variables of the email being followed up, refresh applicant and sender data.
    select m.variables, m.triggered_by_member_id into v_vars, v_sender_id from public.recruiting_messages m
      where m.application_id = v_app.id and m.direction = 'out' and m.template_key = any(v_parent_templates)
      order by m.created_at desc limit 1;
    v_vars := coalesce(v_vars, '{}'::jsonb) || public.recruiting_applicant_variables(v_app);
    v_sender_id := coalesce(v_app.owner_member_id, v_sender_id);
    v_sender := null;
    if v_sender_id is not null then
      select * into v_sender from public.members_main where id = v_sender_id;
    end if;
    if v_sender.id is not null then
      v_vars := v_vars || jsonb_strip_nulls(jsonb_build_object(
        'sender_name', nullif(btrim(coalesce(v_sender."Name", '')), ''),
        'sender_role', coalesce(nullif(btrim(coalesce(v_sender."Department", '')), ''), nullif(btrim(coalesce(v_sender."Role", '')), '')),
        'booking_link', nullif(btrim(coalesce(v_sender.booking_url, '')), '')));
    end if;
    v_number := v_app.follow_up_count + 1;
    v_vars := v_vars || jsonb_build_object('follow_up_number', v_number::text);
    v_message_id := public.recruiting_queue_message(v_app, v_template, v_vars, v_sender_id);
    update public.recruiting_applications set follow_up_count = v_number, next_follow_up_at = v_now + interval '4 days'
      where cycle_id = v_app.cycle_id and id = v_app.id;
    insert into public.recruiting_events(cycle_id, application_id, type, payload)
      values (v_app.cycle_id, v_app.id, 'follow_up_queued',
        jsonb_build_object('message_id', v_message_id, 'template_key', v_template, 'follow_up_number', v_number));
    v_queued := v_queued || jsonb_build_object('application_id', v_app.id, 'message_id', v_message_id);
  end loop;
  return jsonb_build_object('ok', true, 'queued', v_queued, 'unresponsive', v_unresponsive, 'stopped', v_stopped);
end $$;

-- ---------------------------------------------------------------------------------------------
-- Outbox helpers
-- ---------------------------------------------------------------------------------------------

-- Gives up on a claimed message without retrying (permanent error or obsolete follow-up):
-- `sending` → `failed`, logs message_failed. {ok, state} · not_found, invalid_state.
create or replace function public.recruiting_mail_cancel_message(p_id uuid, p_reason text)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare v_message public.recruiting_messages;
begin
  update public.recruiting_messages set state = 'failed', last_error = left(coalesce(p_reason, 'cancelled'), 1000), updated_at = now()
    where id = p_id and direction = 'out' and state = 'sending'
    returning * into v_message;
  if not found then
    return public.recruiting_error(case when exists (select 1 from public.recruiting_messages where id = p_id)
      then 'invalid_state' else 'not_found' end);
  end if;
  insert into public.recruiting_events(cycle_id, application_id, type, payload)
    values (v_message.cycle_id, v_message.application_id, 'message_failed',
      jsonb_build_object('message_id', v_message.id, 'template_key', v_message.template_key, 'error', v_message.last_error,
        'cancelled', true));
  return jsonb_build_object('ok', true, 'state', v_message.state);
end $$;

-- Manual retry from the side panel: a `failed` (or backing-off `queued`) outbound message of the
-- application becomes due now. Capability `access`. {ok, state: 'queued'} · forbidden, not_found, invalid_state.
create or replace function public.recruiting_mail_retry_message(p_actor_member_id bigint, p_application_id uuid, p_message_id uuid)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare v_message public.recruiting_messages;
begin
  if not public.recruiting_member_can(p_actor_member_id, 'access') then return public.recruiting_error('forbidden'); end if;
  select * into v_message from public.recruiting_messages
    where id = p_message_id and application_id = p_application_id for update;
  if not found or v_message.direction <> 'out' then return public.recruiting_error('not_found'); end if;
  if v_message.state not in ('failed', 'queued') then return public.recruiting_error('invalid_state'); end if;
  update public.recruiting_messages set state = 'queued', next_attempt_at = now(), updated_at = now()
    where id = v_message.id;
  return jsonb_build_object('ok', true, 'state', 'queued');
end $$;

-- ---------------------------------------------------------------------------------------------
-- CV check
-- ---------------------------------------------------------------------------------------------

-- Records the cv-check result for an application still `pending_check` at p_expected_path.
-- p_status: ok | invalid | missing. {ok, changed} · invalid_payload, not_found.
create or replace function public.recruiting_mail_set_cv_status(
  p_application_id uuid, p_expected_path text, p_status text, p_cv_path text)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare v_app public.recruiting_applications;
begin
  if p_status not in ('ok', 'invalid', 'missing') then return public.recruiting_error('invalid_payload', 'status'); end if;
  select * into v_app from public.recruiting_applications where id = p_application_id for update;
  if not found then return public.recruiting_error('not_found'); end if;
  if v_app.cv_status <> 'pending_check' or v_app.cv_path is distinct from p_expected_path then
    return jsonb_build_object('ok', true, 'changed', false);
  end if;
  update public.recruiting_applications set cv_status = p_status, cv_path = p_cv_path
    where cycle_id = v_app.cycle_id and id = v_app.id;
  insert into public.recruiting_events(cycle_id, application_id, type, payload)
    values (v_app.cycle_id, v_app.id, 'cv_checked', jsonb_build_object('status', p_status));
  return jsonb_build_object('ok', true, 'changed', true);
end $$;

-- incoming/ objects older than p_older_than that no application references (cleanup candidates).
create or replace function public.recruiting_mail_stale_incoming_cvs(p_older_than interval default interval '24 hours', p_limit integer default 100)
returns setof text language plpgsql stable security definer set search_path='' as $$
begin
  if to_regclass('storage.objects') is null then return; end if;
  return query execute
    'select o.name from storage.objects o
      where o.bucket_id = $1 and o.name like $2 and o.created_at < now() - $3
        and not exists (select 1 from public.recruiting_applications a where a.cv_path = o.name)
      order by o.created_at limit $4'
    using 'recruiting-cvs', 'incoming/%', coalesce(p_older_than, interval '24 hours'), greatest(1, least(coalesce(p_limit, 100), 1000));
end $$;

-- ---------------------------------------------------------------------------------------------
-- Privileges: service role only
-- ---------------------------------------------------------------------------------------------

do $$
declare fn text;
begin
  foreach fn in array array[
    'public.recruiting_mail_record_message(text,text,text,text,text,text,text,timestamptz)',
    'public.recruiting_mail_queue_follow_ups(timestamptz,integer)',
    'public.recruiting_mail_cancel_message(uuid,text)',
    'public.recruiting_mail_retry_message(bigint,uuid,uuid)',
    'public.recruiting_mail_set_cv_status(uuid,text,text,text)',
    'public.recruiting_mail_stale_incoming_cvs(interval,integer)'
  ] loop
    execute format('revoke all on function %s from public, anon, authenticated', fn);
    execute format('grant execute on function %s to service_role', fn);
  end loop;
end $$;

commit;
