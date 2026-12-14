-- Recruiting schema (E0: foundations and contracts).
--
-- Applications are stored in one physical table per semester: `recruiting_applications` is
-- PARTITION BY LIST (cycle_id) and every cycle gets `recruiting_applications_<slug>` when it is
-- inserted (trigger on `recruiting_cycles`). All recruiting tables are server-only: RLS is enabled
-- without policies and anon/authenticated have no privileges; partitions get the same treatment.
--
-- Who calls what (see docs/recruiting/contracts.md):
--   * Website (anon key, server-side): recruiting_submit_application, recruiting_withdraw_preview,
--     recruiting_withdraw_application, view recruiting_public_cycle, signed CV uploads under
--     recruiting-cvs/incoming/.
--   * Platform (service role only): every other RPC. Each takes p_actor_member_id and re-checks
--     recruiting_member_can(actor, capability).
--
-- Adds the `recruiting` admin scope and members_main.booking_url. Safe to re-run. Apply after
-- supabase/admin_access.sql and the other scope migrations (event_grants.sql, yearbook.sql).
-- Postgres 13+ (partitioned row triggers, gen_random_uuid, sha256); no extensions needed.

begin;

-- ---------------------------------------------------------------------------------------------
-- Admin scope `recruiting`
-- ---------------------------------------------------------------------------------------------

alter table public.admin_assignments drop constraint if exists admin_assignments_scope_check;
alter table public.admin_assignments add constraint admin_assignments_scope_check
  check (scope in ('coffee_chats','nfts','newsletter','grants','yearbook','recruiting'));
alter table public.admin_access_audit drop constraint if exists admin_access_audit_scope_check;
alter table public.admin_access_audit add constraint admin_access_audit_scope_check
  check (scope in ('coffee_chats','nfts','newsletter','grants','yearbook','recruiting'));

create or replace function public.check_email_has_admin_scope(check_email text,check_scope text)
returns boolean language sql stable security definer set search_path='' as $$
  select check_scope in ('coffee_chats','nfts','newsletter','grants','yearbook','recruiting') and exists (
    select 1 from public.members_main m
    where lower(m."TBC Email")=lower(check_email)
      and (btrim(m."Role")='Board Member' or exists (
        select 1 from public.admin_assignments a where a.member_id=m.id and a.scope=check_scope
      ))
  )
$$;
revoke all on function public.check_email_has_admin_scope(text,text) from public,anon,authenticated;
grant execute on function public.check_email_has_admin_scope(text,text) to service_role;

create or replace function public.set_admin_access(p_member_id bigint,p_scope text,p_enabled boolean)
returns jsonb language plpgsql security definer set search_path='' as $$
declare actor_id bigint; target public.members_main; affected integer;
begin
  if auth.uid() is null then raise exception 'Authentication required' using errcode='42501'; end if;
  select id into actor_id from public.members_main
    where lower("TBC Email")=lower(auth.jwt()->>'email') and btrim("Role")='Board Member' for share;
  if actor_id is null then raise exception 'Only board members can manage admin access' using errcode='42501'; end if;
  if p_scope is null or p_scope not in ('coffee_chats','nfts','newsletter','grants','yearbook','recruiting') or p_enabled is null then
    raise exception 'Invalid access change' using errcode='22023';
  end if;
  -- Board rights are inherited from the member role and cannot be toggled.
  select * into target from public.members_main where id=p_member_id;
  if target.id is null then raise exception 'Member not found' using errcode='22023'; end if;
  if btrim(target."Role")='Board Member' then raise exception 'Board access is automatic' using errcode='22023'; end if;
  select * into target from public.members_main where id=p_member_id for update;
  if btrim(target."Role")='Board Member' then raise exception 'Board access is automatic' using errcode='22023'; end if;
  if p_enabled and target."Status" is distinct from 'Active' then
    raise exception 'Only active members can receive new access' using errcode='22023';
  end if;
  if p_enabled then
    insert into public.admin_assignments(member_id,scope,assigned_by) values(p_member_id,p_scope,actor_id) on conflict do nothing;
  else
    delete from public.admin_assignments where member_id=p_member_id and scope=p_scope;
  end if;
  get diagnostics affected=row_count;
  if affected>0 then
    insert into public.admin_access_audit(member_id,scope,action,actor_member_id,actor_user_id)
      values(p_member_id,p_scope,case when p_enabled then 'granted' else 'revoked' end,actor_id,auth.uid());
  end if;
  return jsonb_build_object('changed',affected>0);
end $$;
revoke all on function public.set_admin_access(bigint,text,boolean) from public,anon,service_role;
grant execute on function public.set_admin_access(bigint,text,boolean) to authenticated;

create or replace function public.check_email_can_manage_recruiting(check_email text)
returns boolean language sql stable security definer set search_path='' as $$
  select public.check_email_has_admin_scope(check_email,'recruiting')
$$;
revoke all on function public.check_email_can_manage_recruiting(text) from public,anon;
grant execute on function public.check_email_can_manage_recruiting(text) to authenticated,service_role;

-- Capabilities: access (Board Member or `recruiting` scope), edit_templates (Board Member),
-- manage_cycles (Board Member whose Department lists President or Vice President).
-- Like check_email_has_admin_scope, member Status is not checked here; inactive members only
-- lose access when their scope is revoked or their Role changes.
create or replace function public.recruiting_member_can(p_member_id bigint, p_capability text)
returns boolean language sql stable security definer set search_path='' as $$
  select coalesce((
    select case p_capability
      when 'access' then btrim(coalesce(m."Role",''))='Board Member' or exists (
        select 1 from public.admin_assignments a where a.member_id=m.id and a.scope='recruiting')
      when 'edit_templates' then btrim(coalesce(m."Role",''))='Board Member'
      when 'manage_cycles' then btrim(coalesce(m."Role",''))='Board Member' and exists (
        select 1 from unnest(string_to_array(coalesce(m."Department",''),',')) d
        where btrim(d) in ('President','Vice President'))
      else false end
    from public.members_main m where m.id=p_member_id
  ), false)
$$;
revoke all on function public.recruiting_member_can(bigint,text) from public,anon,authenticated;
grant execute on function public.recruiting_member_can(bigint,text) to service_role;

-- ---------------------------------------------------------------------------------------------
-- Member booking link
-- ---------------------------------------------------------------------------------------------

alter table public.members_main add column if not exists booking_url text;
alter table public.members_main drop constraint if exists members_main_booking_url_check;
alter table public.members_main add constraint members_main_booking_url_check
  check (booking_url is null or (booking_url ~ '^https://[^[:space:]]+$' and char_length(booking_url) <= 500));

-- ---------------------------------------------------------------------------------------------
-- Settings, form versions, cycles
-- ---------------------------------------------------------------------------------------------

create table if not exists public.recruiting_settings (
  key text primary key,
  value text not null,
  updated_at timestamptz not null default now()
);
insert into public.recruiting_settings(key,value)
values ('website_base_url','https://www.tum-blockchain.com')
on conflict (key) do nothing;

create table if not exists public.recruiting_form_versions (
  version integer primary key check (version > 0),
  definition jsonb not null check (jsonb_typeof(definition)='object' and jsonb_typeof(definition->'fields')='array'),
  created_at timestamptz not null default now()
);

-- Version 1 = lib/recruiting/form-v1.json (tests/recruiting-domain.spec.ts checks they are equal).
-- A published version is immutable; changes get a new version.
insert into public.recruiting_form_versions(version,definition) values (1, $form_v1$
{
  "version": 1,
  "title": "Apply to be a TBC Member",
  "steps": [
    {
      "key": "about_you",
      "title": "About you"
    },
    {
      "key": "studies",
      "title": "Studies"
    },
    {
      "key": "your_story",
      "title": "Your story"
    },
    {
      "key": "departments",
      "title": "Departments and commitment"
    },
    {
      "key": "cv_consent",
      "title": "CV and consent"
    }
  ],
  "fields": [
    {
      "key": "full_name",
      "step": "about_you",
      "label": "What is your full name?",
      "help": null,
      "type": "short_text",
      "required": true,
      "maxLength": 120,
      "maps_to": "full_name"
    },
    {
      "key": "email",
      "step": "about_you",
      "label": "What is your email?",
      "help": "We send every update about your application to this address.",
      "type": "email",
      "required": true,
      "maxLength": 254,
      "maps_to": "email"
    },
    {
      "key": "linkedin_url",
      "step": "about_you",
      "label": "What is your Linkedin?",
      "help": null,
      "type": "url",
      "required": true,
      "maxLength": 300,
      "maps_to": "linkedin_url",
      "placeholder": "https://www.linkedin.com/in/..."
    },
    {
      "key": "github_url",
      "step": "about_you",
      "label": "What is your Github? (if you have one)",
      "help": null,
      "type": "url",
      "required": false,
      "maxLength": 300,
      "maps_to": "github_url",
      "placeholder": "https://github.com/..."
    },
    {
      "key": "in_munich",
      "step": "about_you",
      "label": "Are you located in Munich for the upcoming semester?",
      "help": null,
      "type": "yes_no",
      "required": true,
      "maps_to": "in_munich"
    },
    {
      "key": "motivation_remote",
      "step": "about_you",
      "label": "We are a club located in Munich, with our activities primarily in-person. Knowing that, what is your motivation for applying to the club?",
      "help": null,
      "type": "long_text",
      "required": true,
      "maxLength": 3000,
      "maps_to": "motivation_remote",
      "showIf": {
        "field": "in_munich",
        "equals": false
      }
    },
    {
      "key": "university",
      "step": "studies",
      "label": "Which university are you enrolled in?",
      "help": null,
      "type": "select",
      "required": true,
      "options": [
        {
          "value": "TUM",
          "label": "Technical University of Munich (TUM)"
        },
        {
          "value": "LMU",
          "label": "Ludwig Maximilian University of Munich (LMU)"
        },
        {
          "value": "Other",
          "label": "Other"
        }
      ],
      "maps_to": "university"
    },
    {
      "key": "university_other",
      "step": "studies",
      "label": "University Name",
      "help": null,
      "type": "short_text",
      "required": true,
      "maxLength": 150,
      "maps_to": "university_other",
      "showIf": {
        "field": "university",
        "equals": "Other"
      }
    },
    {
      "key": "subject",
      "step": "studies",
      "label": "What subject do you study?",
      "help": null,
      "type": "short_text",
      "required": true,
      "maxLength": 150,
      "maps_to": "subject",
      "suggestions": [
        "Informatics",
        "Information Systems",
        "Management",
        "Management & Technology",
        "Economics",
        "Mathematics",
        "Physics",
        "Electrical Engineering",
        "Mechanical Engineering",
        "Data Science",
        "Law",
        "Business Administration"
      ]
    },
    {
      "key": "degree",
      "step": "studies",
      "label": "Which degree are you currently pursuing?",
      "help": null,
      "type": "select",
      "required": true,
      "options": [
        {
          "value": "Bachelor",
          "label": "Bachelor's"
        },
        {
          "value": "Master",
          "label": "Master's"
        },
        {
          "value": "PhD",
          "label": "PhD"
        },
        {
          "value": "Other",
          "label": "Other"
        }
      ],
      "maps_to": "degree"
    },
    {
      "key": "degree_other",
      "step": "studies",
      "label": "Please Specify",
      "help": null,
      "type": "short_text",
      "required": true,
      "maxLength": 150,
      "maps_to": "degree_other",
      "showIf": {
        "field": "degree",
        "equals": "Other"
      }
    },
    {
      "key": "semester",
      "step": "studies",
      "label": "Which semester are you in currently?",
      "help": "The semester of your current degree.",
      "type": "select",
      "required": true,
      "options": [
        {
          "value": "1",
          "label": "1st semester"
        },
        {
          "value": "2",
          "label": "2nd semester"
        },
        {
          "value": "3",
          "label": "3rd semester"
        },
        {
          "value": "4",
          "label": "4th semester"
        },
        {
          "value": "5",
          "label": "5th semester"
        },
        {
          "value": "6",
          "label": "6th semester"
        },
        {
          "value": "7",
          "label": "7th semester"
        },
        {
          "value": "8",
          "label": "8th semester"
        },
        {
          "value": "9",
          "label": "9th semester"
        },
        {
          "value": "10",
          "label": "10th semester"
        },
        {
          "value": "11+",
          "label": "11th semester or higher"
        },
        {
          "value": "not_enrolled",
          "label": "Not currently enrolled"
        }
      ],
      "maps_to": "semester"
    },
    {
      "key": "blockchain_connection",
      "step": "your_story",
      "label": "What’s your connection to blockchain?",
      "help": null,
      "type": "long_text",
      "required": true,
      "maxLength": 3000,
      "maps_to": "answers"
    },
    {
      "key": "proud_projects",
      "step": "your_story",
      "label": "What projects are you most proud of?",
      "help": null,
      "type": "long_text",
      "required": true,
      "maxLength": 3000,
      "maps_to": "answers"
    },
    {
      "key": "stand_out",
      "step": "your_story",
      "label": "What makes you stand out or unique?",
      "help": null,
      "type": "long_text",
      "required": true,
      "maxLength": 3000,
      "maps_to": "answers"
    },
    {
      "key": "hackathon_before",
      "step": "your_story",
      "label": "Have you ever taken part in a Hackathon or something similar before?",
      "help": null,
      "type": "yes_no",
      "required": true,
      "maps_to": "hackathon_before"
    },
    {
      "key": "hackathon_experience",
      "step": "your_story",
      "label": "What was your experience like? What project did you make? (Feel free to link it as well so we can take a look!)",
      "help": null,
      "type": "long_text",
      "required": true,
      "maxLength": 3000,
      "maps_to": "answers",
      "showIf": {
        "field": "hackathon_before",
        "equals": true
      }
    },
    {
      "key": "own_initiative",
      "step": "your_story",
      "label": "Own Initiative!",
      "help": null,
      "type": "long_text",
      "required": false,
      "maxLength": 3000,
      "maps_to": "answers"
    },
    {
      "key": "department_ratings",
      "step": "departments",
      "label": "How interested are you in each department?",
      "help": "0 = not interested, 5 = very interested.",
      "type": "rating_group",
      "required": true,
      "min": 0,
      "max": 5,
      "options": [
        {
          "value": "Marketing",
          "label": "Marketing"
        },
        {
          "value": "Legal & Finance",
          "label": "Legal & Finance"
        },
        {
          "value": "Industry",
          "label": "Industry"
        },
        {
          "value": "IT & Development",
          "label": "IT & Development"
        },
        {
          "value": "Web3 Talents",
          "label": "Web3 Talents"
        },
        {
          "value": "External Relations",
          "label": "External Relations"
        },
        {
          "value": "Research",
          "label": "Research"
        }
      ],
      "maps_to": "department_ratings"
    },
    {
      "key": "hours_per_week",
      "step": "departments",
      "label": "How many hours per week can you commit?",
      "help": "A whole number between 1 and 40.",
      "type": "number",
      "required": true,
      "min": 1,
      "max": 40,
      "maps_to": "hours_per_week"
    },
    {
      "key": "onboarding_available",
      "step": "departments",
      "label": "Onboarding Availability",
      "help": null,
      "type": "checkbox",
      "required": false,
      "checkboxLabel": "I am available for the onboarding weekend: Friday 27th - Sunday 29th November 2026",
      "maps_to": "onboarding_available"
    },
    {
      "key": "cv",
      "step": "cv_consent",
      "label": "Please Upload your CV here so we can get a better idea of your story",
      "help": "PDF, at most 5 MB.",
      "type": "file",
      "required": true,
      "accept": "application/pdf",
      "maxBytes": 5242880,
      "maps_to": "cv_path"
    },
    {
      "key": "privacy_consent",
      "step": "cv_consent",
      "label": "Privacy Policy",
      "help": null,
      "type": "consent",
      "required": true,
      "checkboxLabel": "I understand that the information provided by me is subject to the Privacy Policy and that my answers and personal data is stored for the application process.",
      "maps_to": "privacy_consent_at"
    }
  ]
}
$form_v1$::jsonb)
on conflict (version) do nothing;

create table if not exists public.recruiting_cycles (
  id text primary key,
  name text not null,
  opens_at timestamptz not null,
  closes_at timestamptz not null,
  screening_due_at timestamptz not null,
  form_version integer not null default 1 references public.recruiting_form_versions(version),
  automation_enabled boolean not null default true,
  created_by bigint references public.members_main(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint recruiting_cycles_id_check check (id ~ '^(wise|sose)-[0-9]{4}(-[0-9]{2})?$'),
  constraint recruiting_cycles_name_check check (char_length(btrim(name)) between 1 and 80),
  constraint recruiting_cycles_dates_check check (opens_at < closes_at and closes_at <= screening_due_at),
  -- At most one cycle can be open at any moment.
  constraint recruiting_cycles_no_overlap exclude using gist (tstzrange(opens_at, closes_at, '[)') with &&)
);

create or replace function public.recruiting_phase_at(p_opens_at timestamptz, p_closes_at timestamptz, p_screening_due_at timestamptz, p_at timestamptz)
returns text language sql immutable set search_path='' as $$
  select case
    when p_at < p_opens_at then 'upcoming'
    when p_at < p_closes_at then 'open'
    when p_at < p_screening_due_at then 'screening'
    else 'closed' end
$$;

-- upcoming → open (opens_at ≤ now < closes_at) → screening (closes_at ≤ now < screening_due_at) → closed.
create or replace function public.recruiting_cycle_phase(p_cycle public.recruiting_cycles)
returns text language sql stable set search_path='' as $$
  select public.recruiting_phase_at(p_cycle.opens_at, p_cycle.closes_at, p_cycle.screening_due_at, now())
$$;

create or replace function public.recruiting_cycle_phase(p_cycle_id text)
returns text language sql stable security definer set search_path='' as $$
  select public.recruiting_phase_at(c.opens_at, c.closes_at, c.screening_due_at, now())
  from public.recruiting_cycles c where c.id = p_cycle_id
$$;

-- ---------------------------------------------------------------------------------------------
-- Applications (one partition per cycle)
-- ---------------------------------------------------------------------------------------------

create table if not exists public.recruiting_applications (
  cycle_id text not null references public.recruiting_cycles(id) on delete restrict,
  id uuid not null default gen_random_uuid(),
  reference text not null,
  idempotency_key uuid,
  submitted_at timestamptz not null default now(),
  source text not null default 'website',
  added_by_member_id bigint references public.members_main(id) on delete set null,
  full_name text not null,
  email text not null,
  email_normalized text not null,
  linkedin_url text,
  github_url text,
  in_munich boolean,
  motivation_remote text,
  university text,
  university_other text,
  subject text,
  degree text,
  degree_other text,
  semester text,
  hours_per_week integer,
  hackathon_before boolean,
  onboarding_available boolean,
  privacy_consent_at timestamptz,
  answers jsonb not null default '{}'::jsonb,
  department_ratings jsonb not null default '{}'::jsonb,
  cv_path text,
  cv_status text not null default 'missing',
  stage text not null default 'applied',
  outcome text,
  outcome_at timestamptz,
  outcome_by bigint references public.members_main(id) on delete set null,
  final_department text,
  rejection_reason text,
  owner_member_id bigint references public.members_main(id) on delete set null,
  co_interviewer_member_ids bigint[] not null default '{}',
  interview_at timestamptz,
  gmail_thread_id text,
  last_outbound_at timestamptz,
  last_inbound_at timestamptz,
  follow_up_count integer not null default 0,
  next_follow_up_at timestamptz,
  unresponsive_at timestamptz,
  withdraw_token_hash text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint recruiting_applications_pkey primary key (cycle_id, id),
  constraint recruiting_applications_email_key unique (cycle_id, email_normalized),
  constraint recruiting_applications_reference_key unique (cycle_id, reference),
  constraint recruiting_applications_idempotency_key unique (cycle_id, idempotency_key),
  constraint recruiting_applications_source_check check (source in ('website','manual','import')),
  constraint recruiting_applications_stage_check check (stage in ('applied','invited','scheduled','interviewed')),
  constraint recruiting_applications_outcome_check check (outcome is null or outcome in ('accepted','rejected','withdrawn')),
  constraint recruiting_applications_outcome_at_check check ((outcome is null) = (outcome_at is null)),
  constraint recruiting_applications_cv_status_check check (cv_status in ('pending_check','ok','invalid','missing')),
  constraint recruiting_applications_name_check check (char_length(btrim(full_name)) between 1 and 200),
  constraint recruiting_applications_email_check check (email_normalized = lower(btrim(email))),
  constraint recruiting_applications_hours_check check (hours_per_week is null or hours_per_week between 0 and 168),
  constraint recruiting_applications_answers_check check (jsonb_typeof(answers)='object' and jsonb_typeof(department_ratings)='object'),
  constraint recruiting_applications_follow_up_check check (follow_up_count >= 0)
) partition by list (cycle_id);

create index if not exists recruiting_applications_board_idx on public.recruiting_applications (cycle_id, stage, outcome);
create index if not exists recruiting_applications_id_idx on public.recruiting_applications (id);
create index if not exists recruiting_applications_token_idx on public.recruiting_applications (withdraw_token_hash);
create index if not exists recruiting_applications_idempotency_idx on public.recruiting_applications (idempotency_key);
create index if not exists recruiting_applications_cv_path_idx on public.recruiting_applications (cv_path);
create index if not exists recruiting_applications_thread_idx on public.recruiting_applications (gmail_thread_id);
create index if not exists recruiting_applications_email_idx on public.recruiting_applications (email_normalized);
create index if not exists recruiting_applications_follow_up_idx on public.recruiting_applications (next_follow_up_at);

-- updated_at is the optimistic-concurrency token for pipeline actions. Email tracking and CV
-- bookkeeping (written by background jobs) do not bump it, so they never cause "conflict".
create or replace function public.recruiting_applications_touch()
returns trigger language plpgsql set search_path='' as $$
begin
  if (to_jsonb(new) - array['updated_at','gmail_thread_id','last_outbound_at','last_inbound_at','follow_up_count',
        'next_follow_up_at','unresponsive_at','cv_path','cv_status'])
     is distinct from
     (to_jsonb(old) - array['updated_at','gmail_thread_id','last_outbound_at','last_inbound_at','follow_up_count',
        'next_follow_up_at','unresponsive_at','cv_path','cv_status']) then
    new.updated_at := clock_timestamp();
  else
    new.updated_at := old.updated_at;
  end if;
  return new;
end $$;
drop trigger if exists recruiting_applications_touch on public.recruiting_applications;
create trigger recruiting_applications_touch before update on public.recruiting_applications
  for each row execute function public.recruiting_applications_touch();

-- Creates (if missing) and locks down a cycle's partition. Partitions do not inherit the parent's
-- RLS setting or grants, and Supabase's default privileges grant new tables to anon/authenticated.
create or replace function public.recruiting_ensure_partition(p_cycle_id text)
returns text language plpgsql security definer set search_path='' as $$
declare v_name text := 'recruiting_applications_' || replace(p_cycle_id, '-', '_'); v_role text;
begin
  if p_cycle_id is null or p_cycle_id !~ '^(wise|sose)-[0-9]{4}(-[0-9]{2})?$' then
    raise exception 'Invalid cycle id' using errcode='22023';
  end if;
  execute format('create table if not exists public.%I partition of public.recruiting_applications for values in (%L)', v_name, p_cycle_id);
  execute format('alter table public.%I enable row level security', v_name);
  execute format('revoke all on table public.%I from public', v_name);
  foreach v_role in array array['anon','authenticated'] loop
    if exists (select 1 from pg_catalog.pg_roles where rolname = v_role) then
      execute format('revoke all on table public.%I from %I', v_name, v_role);
    end if;
  end loop;
  if exists (select 1 from pg_catalog.pg_roles where rolname = 'service_role') then
    execute format('grant select, insert, update, delete on table public.%I to service_role', v_name);
  end if;
  return v_name;
end $$;
revoke all on function public.recruiting_ensure_partition(text) from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname='anon') then
    revoke all on function public.recruiting_ensure_partition(text) from anon, authenticated;
  end if;
end $$;

create or replace function public.recruiting_cycles_after_insert()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  perform public.recruiting_ensure_partition(new.id);
  return null;
end $$;
drop trigger if exists recruiting_cycles_partition on public.recruiting_cycles;
create trigger recruiting_cycles_partition after insert on public.recruiting_cycles
  for each row execute function public.recruiting_cycles_after_insert();

create or replace function public.recruiting_cycles_touch()
returns trigger language plpgsql set search_path='' as $$
begin new.updated_at := now(); return new; end $$;
drop trigger if exists recruiting_cycles_touch on public.recruiting_cycles;
create trigger recruiting_cycles_touch before update on public.recruiting_cycles
  for each row execute function public.recruiting_cycles_touch();

-- Re-lock every existing partition on each run (idempotent).
do $$ declare c record; begin
  for c in select id from public.recruiting_cycles loop perform public.recruiting_ensure_partition(c.id); end loop;
end $$;

-- ---------------------------------------------------------------------------------------------
-- Supporting tables
-- ---------------------------------------------------------------------------------------------

create table if not exists public.recruiting_reviews (
  id uuid primary key default gen_random_uuid(),
  cycle_id text not null,
  application_id uuid not null,
  reviewer_member_id bigint not null references public.members_main(id) on delete cascade,
  kind text not null default 'board',
  state text not null,
  scores jsonb not null default '{}'::jsonb,
  recommendation text,
  comment text,
  submitted_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint recruiting_reviews_application_fkey foreign key (cycle_id, application_id)
    references public.recruiting_applications(cycle_id, id) on delete cascade,
  constraint recruiting_reviews_unique unique (application_id, reviewer_member_id, kind),
  constraint recruiting_reviews_kind_check check (kind in ('board','ai')),
  constraint recruiting_reviews_state_check check (state in ('submitted','skipped')),
  constraint recruiting_reviews_recommendation_check check (recommendation is null or recommendation in ('strong_no','no','yes','strong_yes')),
  constraint recruiting_reviews_shape_check check (
    (state='submitted' and recommendation is not null) or (state='skipped' and recommendation is null and scores='{}'::jsonb)),
  constraint recruiting_reviews_comment_check check (comment is null or char_length(comment) <= 2000)
);
create index if not exists recruiting_reviews_cycle_idx on public.recruiting_reviews (cycle_id, application_id);
create index if not exists recruiting_reviews_reviewer_idx on public.recruiting_reviews (reviewer_member_id);

create table if not exists public.recruiting_potential_marks (
  cycle_id text not null,
  application_id uuid not null,
  member_id bigint not null references public.members_main(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (application_id, member_id),
  constraint recruiting_potential_marks_application_fkey foreign key (cycle_id, application_id)
    references public.recruiting_applications(cycle_id, id) on delete cascade
);
create index if not exists recruiting_potential_marks_cycle_idx on public.recruiting_potential_marks (cycle_id);

create table if not exists public.recruiting_notes (
  id uuid primary key default gen_random_uuid(),
  cycle_id text not null,
  application_id uuid not null,
  author_member_id bigint references public.members_main(id) on delete set null,
  body text not null,
  created_at timestamptz not null default now(),
  constraint recruiting_notes_application_fkey foreign key (cycle_id, application_id)
    references public.recruiting_applications(cycle_id, id) on delete cascade,
  constraint recruiting_notes_body_check check (char_length(btrim(body)) between 1 and 5000)
);
create index if not exists recruiting_notes_application_idx on public.recruiting_notes (application_id, created_at);

create table if not exists public.recruiting_messages (
  id uuid primary key default gen_random_uuid(),
  cycle_id text not null,
  application_id uuid not null,
  direction text not null default 'out',
  template_key text,
  variables jsonb not null default '{}'::jsonb,
  to_email text,
  from_email text,
  subject text,
  body_html text,
  body_text text,
  triggered_by_member_id bigint references public.members_main(id) on delete set null,
  state text not null default 'queued',
  attempts integer not null default 0,
  next_attempt_at timestamptz not null default now(),
  claimed_at timestamptz,
  last_error text,
  gmail_message_id text,
  gmail_thread_id text,
  sent_at timestamptz,
  received_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint recruiting_messages_application_fkey foreign key (cycle_id, application_id)
    references public.recruiting_applications(cycle_id, id) on delete cascade,
  constraint recruiting_messages_direction_check check (direction in ('out','in')),
  constraint recruiting_messages_state_check check (
    (direction='out' and state in ('queued','sending','sent','failed')) or (direction='in' and state='received')),
  constraint recruiting_messages_template_check check (template_key is null or template_key in (
    'application_received','interview_invite','interview_invite_follow_up','acceptance','acceptance_follow_up','rejection','withdrawal_confirmed')),
  constraint recruiting_messages_attempts_check check (attempts >= 0)
);
create index if not exists recruiting_messages_outbox_idx on public.recruiting_messages (state, next_attempt_at) where direction='out';
create index if not exists recruiting_messages_application_idx on public.recruiting_messages (application_id, created_at);
create unique index if not exists recruiting_messages_gmail_id_idx on public.recruiting_messages (gmail_message_id) where gmail_message_id is not null;
create index if not exists recruiting_messages_thread_idx on public.recruiting_messages (gmail_thread_id);

create table if not exists public.recruiting_email_templates (
  key text primary key,
  subject text not null,
  body_md text not null,
  updated_by bigint references public.members_main(id) on delete set null,
  updated_at timestamptz not null default now(),
  constraint recruiting_email_templates_key_check check (key in (
    'application_received','interview_invite','interview_invite_follow_up','acceptance','acceptance_follow_up','rejection','withdrawal_confirmed')),
  constraint recruiting_email_templates_subject_check check (char_length(btrim(subject)) between 1 and 200),
  constraint recruiting_email_templates_body_check check (char_length(btrim(body_md)) between 1 and 20000)
);

-- Default templates. Single newlines are line breaks (E4 renders Markdown with `breaks: true`).
insert into public.recruiting_email_templates(key,subject,body_md) values
('application_received', 'We received your application to TUM Blockchain Club', $t$Hi {{first_name}},

thank you for applying to TUM Blockchain Club for the {{cycle_name}} intake! Your application has arrived safely and the board is now reading through it.

**What happens next:** two board members review every application. If we would like to get to know you better, we will invite you to a short online interview. Either way, you will hear from us by email.

Changed your mind? You can withdraw your application at any time: [withdraw my application]({{withdraw_link}})

Best regards,
The TUM Blockchain Club recruiting team$t$),
('interview_invite', 'Let''s talk: your interview with TUM Blockchain Club', $t$Hi {{first_name}},

thank you for your application for the {{cycle_name}} intake. We enjoyed reading it and would love to get to know you in a short online interview of about 30 minutes.

Please pick a time that suits you here: {{booking_link}}

If none of the slots work for you, just reply to this email and we will find another time.

Looking forward to meeting you!

Best regards,
{{sender_name}}
{{sender_role}}, TUM Blockchain Club$t$),
('interview_invite_follow_up', 'Reminder: your interview with TUM Blockchain Club', $t$Hi {{first_name}},

just a friendly reminder about our interview invitation for the {{cycle_name}} intake. We would still love to meet you! You can book a 30-minute slot here: {{booking_link}}

If you are no longer interested, a short reply is enough and we will close your application.

Best regards,
{{sender_name}}
{{sender_role}}, TUM Blockchain Club$t$),
('acceptance', 'Welcome to TUM Blockchain Club!', $t$Hi {{first_name}},

congratulations! We are happy to offer you a place in TUM Blockchain Club for the {{cycle_name}} intake.

Please reply to this email to confirm that you would like to join. We will then send you everything you need for onboarding.

We are looking forward to building great things with you!

Best regards,
{{sender_name}}
{{sender_role}}, TUM Blockchain Club$t$),
('acceptance_follow_up', 'Reminder: please confirm your place at TUM Blockchain Club', $t$Hi {{first_name}},

we have not heard back from you yet about joining TUM Blockchain Club for the {{cycle_name}} intake. Please reply to this email to confirm your place, or let us know if your plans have changed.

Best regards,
{{sender_name}}
{{sender_role}}, TUM Blockchain Club$t$),
('rejection', 'Your application to TUM Blockchain Club', $t$Hi {{first_name}},

thank you for applying to TUM Blockchain Club for the {{cycle_name}} intake and for the time you put into your application.

We received many strong applications this semester and, unfortunately, we cannot offer you a place this time. This was not an easy decision.

You are always welcome at our public events, and we would be happy to see you apply again in a future semester.

All the best,
{{sender_name}}
{{sender_role}}, TUM Blockchain Club$t$),
('withdrawal_confirmed', 'Your application has been withdrawn', $t$Hi {{first_name}},

this confirms that you have withdrawn your application to TUM Blockchain Club for the {{cycle_name}} intake. We have stopped processing it.

If this was a mistake, just reply to this email.

Thank you for your interest, and we hope to see you at one of our events!

Best regards,
The TUM Blockchain Club recruiting team$t$)
on conflict (key) do nothing;

create table if not exists public.recruiting_events (
  id bigint generated always as identity primary key,
  cycle_id text not null references public.recruiting_cycles(id) on delete cascade,
  application_id uuid,
  actor_member_id bigint references public.members_main(id) on delete set null,
  type text not null,
  payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  constraint recruiting_events_application_fkey foreign key (cycle_id, application_id)
    references public.recruiting_applications(cycle_id, id) on delete cascade
);
create index if not exists recruiting_events_cycle_idx on public.recruiting_events (cycle_id, created_at);
create index if not exists recruiting_events_application_idx on public.recruiting_events (application_id, created_at);

create table if not exists public.recruiting_saved_views (
  id uuid primary key default gen_random_uuid(),
  owner_member_id bigint not null references public.members_main(id) on delete cascade,
  name text not null,
  shared boolean not null default false,
  position integer not null default 0,
  config jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint recruiting_saved_views_name_check check (char_length(btrim(name)) between 1 and 60),
  constraint recruiting_saved_views_config_check check (jsonb_typeof(config)='object')
);
create index if not exists recruiting_saved_views_owner_idx on public.recruiting_saved_views (owner_member_id, position);
create index if not exists recruiting_saved_views_shared_idx on public.recruiting_saved_views (shared, position) where shared;

create table if not exists public.recruiting_gmail_sync (
  id boolean primary key default true check (id),
  history_id text,
  synced_at timestamptz,
  last_error text,
  updated_at timestamptz not null default now()
);
insert into public.recruiting_gmail_sync(id) values (true) on conflict (id) do nothing;

create table if not exists public.recruiting_submission_attempts (
  id bigint generated always as identity primary key,
  fingerprint_hash text not null,
  created_at timestamptz not null default clock_timestamp()
);
create index if not exists recruiting_submission_attempts_idx on public.recruiting_submission_attempts (fingerprint_hash, created_at);

-- ---------------------------------------------------------------------------------------------
-- Server-only access
-- ---------------------------------------------------------------------------------------------

alter table public.recruiting_settings enable row level security;
alter table public.recruiting_form_versions enable row level security;
alter table public.recruiting_cycles enable row level security;
alter table public.recruiting_applications enable row level security;
alter table public.recruiting_reviews enable row level security;
alter table public.recruiting_potential_marks enable row level security;
alter table public.recruiting_notes enable row level security;
alter table public.recruiting_messages enable row level security;
alter table public.recruiting_email_templates enable row level security;
alter table public.recruiting_events enable row level security;
alter table public.recruiting_saved_views enable row level security;
alter table public.recruiting_gmail_sync enable row level security;
alter table public.recruiting_submission_attempts enable row level security;

revoke all on public.recruiting_settings, public.recruiting_form_versions, public.recruiting_cycles,
  public.recruiting_applications, public.recruiting_reviews, public.recruiting_potential_marks,
  public.recruiting_notes, public.recruiting_messages, public.recruiting_email_templates,
  public.recruiting_events, public.recruiting_saved_views, public.recruiting_gmail_sync,
  public.recruiting_submission_attempts
  from public, anon, authenticated;
grant select, insert, update, delete on public.recruiting_settings, public.recruiting_form_versions,
  public.recruiting_cycles, public.recruiting_applications, public.recruiting_reviews,
  public.recruiting_potential_marks, public.recruiting_notes, public.recruiting_messages,
  public.recruiting_email_templates, public.recruiting_events, public.recruiting_saved_views,
  public.recruiting_gmail_sync, public.recruiting_submission_attempts
  to service_role;

-- ---------------------------------------------------------------------------------------------
-- Internal helpers (no client access)
-- ---------------------------------------------------------------------------------------------

-- Trims all leading/trailing whitespace (btrim only removes spaces), like JS String.trim.
create or replace function public.recruiting_trim(p_value text)
returns text language sql immutable set search_path='' as $$
  select regexp_replace(p_value, '^[[:space:]]+|[[:space:]]+$', '', 'g')
$$;

create or replace function public.recruiting_first_name(p_full_name text)
returns text language sql immutable set search_path='' as $$
  select split_part(public.recruiting_trim(coalesce(p_full_name,'')), ' ', 1)
$$;

create or replace function public.recruiting_hash_token(p_token text)
returns text language sql immutable set search_path='' as $$
  select encode(sha256(convert_to(p_token, 'UTF8')), 'hex')
$$;

create or replace function public.recruiting_error(p_error text, p_field text default null, p_reason text default null)
returns jsonb language sql immutable set search_path='' as $$
  select jsonb_strip_nulls(jsonb_build_object('ok', false, 'error', p_error, 'field', p_field, 'reason', p_reason))
$$;

-- The application as RPCs return it (without the withdraw token hash).
create or replace function public.recruiting_application_json(p_app public.recruiting_applications)
returns jsonb language sql immutable set search_path='' as $$
  select to_jsonb(p_app) - 'withdraw_token_hash'
$$;

-- Human reference such as TBC-S27-7K2QF (cycle letter + year, 5 unambiguous characters).
create or replace function public.recruiting_new_reference(p_cycle_id text)
returns text language plpgsql volatile set search_path='' as $$
declare
  v_alphabet constant text := '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  v_bytes bytea := uuid_send(gen_random_uuid());
  v_code text := '';
begin
  for i in 0..4 loop
    v_code := v_code || substr(v_alphabet, (get_byte(v_bytes, i) % 32) + 1, 1);
  end loop;
  return 'TBC-' || upper(left(p_cycle_id, 1)) || substr(p_cycle_id, 8, 2) || '-' || v_code;
end $$;

-- Validates answers against a form definition and maps them to application columns.
-- Mirrors lib/recruiting/validate.ts. Returns {ok:true, row, values} or
-- {ok:false, error:'invalid_field', field, reason}.
create or replace function public.recruiting_prepare_application(p_definition jsonb, p_payload jsonb)
returns jsonb language plpgsql stable set search_path='' as $$
declare
  f jsonb; v_key text; v_type text; v_raw jsonb; v_value jsonb; v_dep jsonb; v_str text; v_num numeric;
  v_clean jsonb := '{}'::jsonb; v_row jsonb := '{}'::jsonb; v_answers jsonb := '{}'::jsonb;
  v_ratings jsonb; v_option text; v_rating jsonb; v_map text; v_required boolean;
begin
  if p_payload is null or jsonb_typeof(p_payload) <> 'object' then
    return public.recruiting_error('invalid_field', 'payload', 'type');
  end if;
  for f in select value from jsonb_array_elements(p_definition->'fields') loop
    v_key := f->>'key'; v_type := f->>'type'; v_required := coalesce((f->>'required')::boolean, false);
    continue when v_type = 'file';
    if jsonb_typeof(f->'showIf') = 'object' then
      v_dep := v_clean -> (f->'showIf'->>'field');
      if v_dep is null or jsonb_typeof(v_dep) = 'null' or v_dep <> f->'showIf'->'equals' then
        v_clean := v_clean || jsonb_build_object(v_key, null);
        continue;
      end if;
    end if;
    v_raw := p_payload -> v_key;
    if f->>'maps_to' = 'department_ratings' and jsonb_typeof(v_raw) = 'object'
       and v_raw ? 'External Affairs'
       and exists (select 1 from jsonb_array_elements(f->'options') o where o->>'value' = 'External Relations') then
      -- A form opened before the rename can still submit its original rating key.
      v_raw := (v_raw - 'External Affairs') || jsonb_build_object(
        'External Relations', coalesce(v_raw->'External Relations', v_raw->'External Affairs'));
    end if;
    if v_raw is null or jsonb_typeof(v_raw) = 'null'
       or (jsonb_typeof(v_raw) = 'string' and public.recruiting_trim(v_raw #>> '{}') = '')
       or v_raw = '{}'::jsonb then
      if v_required then return public.recruiting_error('invalid_field', v_key, 'required'); end if;
      v_clean := v_clean || jsonb_build_object(v_key, null);
      continue;
    end if;

    if v_type in ('short_text','long_text','email','url','select') then
      if jsonb_typeof(v_raw) <> 'string' then return public.recruiting_error('invalid_field', v_key, 'type'); end if;
      v_str := public.recruiting_trim(v_raw #>> '{}');
      if v_type = 'select' then
        if not exists (select 1 from jsonb_array_elements(f->'options') o where o->>'value' = v_str) then
          return public.recruiting_error('invalid_field', v_key, 'option');
        end if;
      else
        if v_type = 'url' and v_str !~* '^https?://' and v_str ~ '^[^[:space:]/:]+\.[^[:space:]]+$' then
          v_str := 'https://' || v_str;
        end if;
        if f ? 'maxLength' and char_length(v_str) > (f->>'maxLength')::integer then
          return public.recruiting_error('invalid_field', v_key, 'too_long');
        end if;
        if v_type = 'email' and v_str !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' then
          return public.recruiting_error('invalid_field', v_key, 'format');
        end if;
        if v_type = 'url' and v_str !~* '^https?://[^[:space:]/]+\.[^[:space:]]+$' then
          return public.recruiting_error('invalid_field', v_key, 'format');
        end if;
      end if;
      v_value := to_jsonb(v_str);
    elsif v_type in ('yes_no','checkbox') then
      if jsonb_typeof(v_raw) <> 'boolean' then return public.recruiting_error('invalid_field', v_key, 'type'); end if;
      v_value := v_raw;
    elsif v_type = 'consent' then
      if jsonb_typeof(v_raw) <> 'boolean' then return public.recruiting_error('invalid_field', v_key, 'type'); end if;
      if v_raw = 'false'::jsonb then
        return public.recruiting_error('invalid_field', v_key, case when v_required then 'consent' else 'type' end);
      end if;
      v_value := v_raw;
    elsif v_type = 'number' then
      if jsonb_typeof(v_raw) <> 'number' then return public.recruiting_error('invalid_field', v_key, 'type'); end if;
      v_num := (v_raw #>> '{}')::numeric;
      if v_num <> trunc(v_num) then return public.recruiting_error('invalid_field', v_key, 'type'); end if;
      if (f ? 'min' and v_num < (f->>'min')::numeric) or (f ? 'max' and v_num > (f->>'max')::numeric) then
        return public.recruiting_error('invalid_field', v_key, 'range');
      end if;
      v_value := to_jsonb(v_num::bigint);
    elsif v_type = 'rating_group' then
      if jsonb_typeof(v_raw) <> 'object' then return public.recruiting_error('invalid_field', v_key, 'type'); end if;
      if exists (select 1 from jsonb_object_keys(v_raw) k
                 where k not in (select o->>'value' from jsonb_array_elements(f->'options') o)) then
        return public.recruiting_error('invalid_field', v_key, 'option');
      end if;
      v_ratings := '{}'::jsonb;
      for v_option in select o->>'value' from jsonb_array_elements(f->'options') o loop
        v_rating := v_raw -> v_option;
        if v_rating is null or jsonb_typeof(v_rating) = 'null' then
          return public.recruiting_error('invalid_field', v_key, 'required');
        end if;
        if jsonb_typeof(v_rating) <> 'number' or (v_rating #>> '{}')::numeric <> trunc((v_rating #>> '{}')::numeric) then
          return public.recruiting_error('invalid_field', v_key, 'type');
        end if;
        v_num := (v_rating #>> '{}')::numeric;
        if (f ? 'min' and v_num < (f->>'min')::numeric) or (f ? 'max' and v_num > (f->>'max')::numeric) then
          return public.recruiting_error('invalid_field', v_key, 'range');
        end if;
        v_ratings := v_ratings || jsonb_build_object(v_option, v_num::integer);
      end loop;
      v_value := v_ratings;
    else
      return public.recruiting_error('invalid_field', v_key, 'type');
    end if;
    v_clean := v_clean || jsonb_build_object(v_key, v_value);
  end loop;

  for f in select value from jsonb_array_elements(p_definition->'fields') loop
    v_key := f->>'key'; v_map := f->>'maps_to';
    continue when f->>'type' = 'file' or v_map is null;
    v_value := v_clean -> v_key;
    if v_map = 'answers' then
      if jsonb_typeof(v_value) = 'string' then v_answers := v_answers || jsonb_build_object(v_key, v_value); end if;
    elsif v_map = 'privacy_consent_at' then
      v_row := v_row || jsonb_build_object('privacy_consent_at', case when v_value = 'true'::jsonb then now() end);
    elsif v_map = 'department_ratings' then
      v_row := v_row || jsonb_build_object('department_ratings', coalesce(nullif(v_value, 'null'::jsonb), '{}'::jsonb));
    else
      v_row := v_row || jsonb_build_object(v_map, v_value);
    end if;
  end loop;
  v_row := v_row || jsonb_build_object('answers', v_answers);
  if v_row ? 'email' and jsonb_typeof(v_row->'email') = 'string' then
    v_row := v_row || jsonb_build_object('email_normalized', lower(v_row->>'email'));
  end if;
  return jsonb_build_object('ok', true, 'row', v_row, 'values', v_clean);
end $$;

-- Checks a CV object uploaded by the website under recruiting-cvs/incoming/.
-- Returns null when fine, otherwise an error object (cv_missing or invalid_field for `cv`).
create or replace function public.recruiting_check_cv(p_path text)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare v_found boolean; v_metadata jsonb;
begin
  if p_path is null or public.recruiting_trim(p_path) = '' then
    return public.recruiting_error('cv_missing', 'cv', 'missing');
  end if;
  if p_path !~ '^incoming/[A-Za-z0-9][A-Za-z0-9._-]{0,127}\.pdf$' then
    return public.recruiting_error('invalid_field', 'cv', 'format');
  end if;
  if to_regclass('storage.objects') is null then
    return public.recruiting_error('cv_missing', 'cv', 'not_found');
  end if;
  execute 'select true, to_jsonb(o)->''metadata'' from storage.objects o where o.bucket_id = $1 and o.name = $2'
    into v_found, v_metadata using 'recruiting-cvs', p_path;
  if v_found is null then return public.recruiting_error('cv_missing', 'cv', 'not_found'); end if;
  if jsonb_typeof(v_metadata) = 'object' then
    if (v_metadata->>'size') ~ '^[0-9]+$' and (v_metadata->>'size')::bigint > 5242880 then
      return public.recruiting_error('invalid_field', 'cv', 'too_large');
    end if;
    if v_metadata->>'mimetype' is not null and v_metadata->>'mimetype' <> 'application/pdf' then
      return public.recruiting_error('invalid_field', 'cv', 'format');
    end if;
  end if;
  if exists (select 1 from public.recruiting_applications a where a.cv_path = p_path) then
    return public.recruiting_error('cv_missing', 'cv', 'already_used');
  end if;
  return null;
end $$;

-- Inserts a prepared application row into the cycle's partition with a fresh reference.
-- Returns {ok:true, application} or {ok:false, error:'duplicate_email'}.
create or replace function public.recruiting_insert_application(p_cycle_id text, p_row jsonb)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare v_app public.recruiting_applications; v_constraint text; v_full jsonb;
begin
  for attempt in 1..6 loop
    v_full := jsonb_build_object(
        'id', gen_random_uuid(), 'submitted_at', now(), 'source', 'website', 'answers', '{}'::jsonb,
        'department_ratings', '{}'::jsonb, 'cv_status', 'missing', 'co_interviewer_member_ids', '[]'::jsonb,
        'follow_up_count', 0, 'created_at', now(), 'updated_at', now())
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

-- Queues an outbound message with a variable snapshot. Returns the message id.
create or replace function public.recruiting_queue_message(
  p_app public.recruiting_applications, p_template_key text, p_variables jsonb, p_actor_member_id bigint)
returns uuid language plpgsql volatile security definer set search_path='' as $$
declare v_id uuid;
begin
  insert into public.recruiting_messages(cycle_id, application_id, direction, template_key, variables, to_email,
      triggered_by_member_id, state)
    values (p_app.cycle_id, p_app.id, 'out', p_template_key, coalesce(p_variables, '{}'::jsonb), p_app.email,
      p_actor_member_id, 'queued')
    returning id into v_id;
  return v_id;
end $$;

-- Applicant/semester variables shared by all templates.
create or replace function public.recruiting_applicant_variables(p_app public.recruiting_applications)
returns jsonb language sql stable security definer set search_path='' as $$
  select jsonb_build_object(
    'first_name', public.recruiting_first_name(p_app.full_name),
    'full_name', p_app.full_name,
    'cycle_name', coalesce((select c.name from public.recruiting_cycles c where c.id = p_app.cycle_id), ''))
$$;

-- Why a submission cannot go to an open cycle: deadline_passed or not_open.
create or replace function public.recruiting_closed_error()
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare v_id text;
begin
  -- Just closed and still screening: the applicant missed the deadline.
  select id into v_id from public.recruiting_cycles
    where closes_at <= now() and screening_due_at > now() order by closes_at desc limit 1;
  if v_id is not null then
    return jsonb_build_object('ok', false, 'error', 'deadline_passed', 'cycle_id', v_id);
  end if;
  select id into v_id from public.recruiting_cycles where opens_at > now() order by opens_at limit 1;
  if v_id is not null then
    return jsonb_build_object('ok', false, 'error', 'not_open', 'cycle_id', v_id);
  end if;
  select id into v_id from public.recruiting_cycles where closes_at <= now() order by closes_at desc limit 1;
  if v_id is not null then
    return jsonb_build_object('ok', false, 'error', 'deadline_passed', 'cycle_id', v_id);
  end if;
  return jsonb_build_object('ok', false, 'error', 'not_open');
end $$;

-- ---------------------------------------------------------------------------------------------
-- Website RPCs (anon)
-- ---------------------------------------------------------------------------------------------

create or replace function public.recruiting_submit_application(
  p_payload jsonb, p_cv_path text, p_client_fingerprint text, p_idempotency_key uuid default null)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  v_existing record; v_fingerprint text; v_attempts integer; v_cycle public.recruiting_cycles;
  v_definition jsonb; v_prepared jsonb; v_cv_error jsonb; v_token text; v_result jsonb;
  v_app public.recruiting_applications; v_base_url text;
begin
  -- A retry with the same key returns the original result.
  if p_idempotency_key is not null then
    select a.cycle_id, a.reference into v_existing from public.recruiting_applications a
      where a.idempotency_key = p_idempotency_key limit 1;
    if found then
      return jsonb_build_object('ok', true, 'reference', v_existing.reference, 'cycle_id', v_existing.cycle_id);
    end if;
  end if;

  -- Throttle: at most 5 attempts per fingerprint in 10 minutes.
  v_fingerprint := public.recruiting_hash_token(coalesce(nullif(public.recruiting_trim(coalesce(p_client_fingerprint,'')), ''), 'unknown'));
  perform pg_advisory_xact_lock(hashtext('recruiting_submit:' || v_fingerprint));
  delete from public.recruiting_submission_attempts where created_at < now() - interval '1 day';
  select count(*) into v_attempts from public.recruiting_submission_attempts
    where fingerprint_hash = v_fingerprint and created_at > now() - interval '10 minutes';
  if v_attempts >= 5 then return public.recruiting_error('rate_limited'); end if;
  insert into public.recruiting_submission_attempts(fingerprint_hash) values (v_fingerprint);

  select * into v_cycle from public.recruiting_cycles where opens_at <= now() and closes_at > now() limit 1;
  if not found then return public.recruiting_closed_error(); end if;

  select definition into v_definition from public.recruiting_form_versions where version = v_cycle.form_version;
  v_prepared := public.recruiting_prepare_application(v_definition, p_payload);
  if not (v_prepared->>'ok')::boolean then return v_prepared; end if;

  v_cv_error := public.recruiting_check_cv(p_cv_path);
  if v_cv_error is not null then return v_cv_error; end if;

  if exists (select 1 from public.recruiting_applications a
             where a.cycle_id = v_cycle.id and a.email_normalized = v_prepared->'row'->>'email_normalized') then
    return public.recruiting_error('duplicate_email', 'email');
  end if;

  v_token := replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
  v_result := public.recruiting_insert_application(v_cycle.id, (v_prepared->'row') || jsonb_build_object(
    'source', 'website', 'idempotency_key', p_idempotency_key, 'cv_path', p_cv_path, 'cv_status', 'pending_check',
    'withdraw_token_hash', public.recruiting_hash_token(v_token)));
  if not (v_result->>'ok')::boolean then
    if v_result->>'error' = 'conflict' and p_idempotency_key is not null then
      -- A concurrent retry with the same key won the race.
      select a.cycle_id, a.reference into v_existing from public.recruiting_applications a
        where a.idempotency_key = p_idempotency_key limit 1;
      return jsonb_build_object('ok', true, 'reference', v_existing.reference, 'cycle_id', v_existing.cycle_id);
    end if;
    return v_result;
  end if;
  v_app := jsonb_populate_record(null::public.recruiting_applications, v_result->'application');

  insert into public.recruiting_events(cycle_id, application_id, type, payload)
    values (v_app.cycle_id, v_app.id, 'submitted', jsonb_build_object('source', 'website', 'reference', v_app.reference));

  if v_cycle.automation_enabled then
    select value into v_base_url from public.recruiting_settings where key = 'website_base_url';
    perform public.recruiting_queue_message(v_app, 'application_received',
      public.recruiting_applicant_variables(v_app) || jsonb_build_object('withdraw_link',
        rtrim(coalesce(v_base_url, 'https://www.tum-blockchain.com'), '/') || '/membership/withdraw?token=' || v_token),
      null);
  end if;

  return jsonb_build_object('ok', true, 'reference', v_app.reference, 'cycle_id', v_app.cycle_id);
end $$;

create or replace function public.recruiting_withdraw_status(p_app public.recruiting_applications)
returns text language sql immutable set search_path='' as $$
  select case
    when p_app.id is null then 'invalid'
    when p_app.outcome = 'withdrawn' then 'withdrawn'
    when p_app.outcome is not null then 'decided'
    else 'active' end
$$;

create or replace function public.recruiting_withdraw_preview(p_token text)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare v_app public.recruiting_applications; v_cycle_name text; v_status text;
begin
  if p_token is null or p_token !~ '^[0-9a-f]{64}$' then
    return jsonb_build_object('ok', false, 'status', 'invalid', 'cycle_name', null, 'first_name', null);
  end if;
  select * into v_app from public.recruiting_applications where withdraw_token_hash = public.recruiting_hash_token(p_token) limit 1;
  if not found then
    return jsonb_build_object('ok', false, 'status', 'invalid', 'cycle_name', null, 'first_name', null);
  end if;
  select name into v_cycle_name from public.recruiting_cycles where id = v_app.cycle_id;
  v_status := public.recruiting_withdraw_status(v_app);
  return jsonb_build_object('ok', true, 'status', v_status, 'cycle_name', v_cycle_name,
    'first_name', public.recruiting_first_name(v_app.full_name));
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
  insert into public.recruiting_events(cycle_id, application_id, type, payload)
    values (v_app.cycle_id, v_app.id, 'withdrawn', jsonb_build_object('by', 'applicant'));
  select automation_enabled into v_automation from public.recruiting_cycles where id = v_app.cycle_id;
  if v_automation then
    perform public.recruiting_queue_message(v_app, 'withdrawal_confirmed', public.recruiting_applicant_variables(v_app), null);
  end if;
  return jsonb_build_object('ok', true, 'status', 'withdrawn');
end $$;

-- What the website may know about recruiting: the open cycle, else the next upcoming one, else
-- the most recently closed one. Runs with the owner's rights; anon has no table access.
create or replace view public.recruiting_public_cycle as
select c.id, c.name, c.opens_at, c.closes_at,
  case
    when now() < c.opens_at then 'upcoming'
    when now() < c.closes_at then 'open'
    when now() < c.screening_due_at then 'screening'
    else 'closed' end as phase,
  c.form_version,
  f.definition as form_definition
from public.recruiting_cycles c
join public.recruiting_form_versions f on f.version = c.form_version
order by
  case when now() >= c.opens_at and now() < c.closes_at then 0 when now() < c.opens_at then 1 else 2 end,
  case when now() < c.opens_at then c.opens_at end asc,
  c.closes_at desc
limit 1;
revoke all on public.recruiting_public_cycle from public, anon, authenticated;
grant select on public.recruiting_public_cycle to anon, authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- Platform RPCs (service role; every one re-checks the actor)
-- ---------------------------------------------------------------------------------------------

create or replace function public.recruiting_create_cycle(
  p_actor_member_id bigint, p_id text, p_name text, p_opens_at timestamptz, p_closes_at timestamptz,
  p_screening_due_at timestamptz, p_automation_enabled boolean default true)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare v_cycle public.recruiting_cycles;
begin
  if not public.recruiting_member_can(p_actor_member_id, 'manage_cycles') then return public.recruiting_error('forbidden'); end if;
  if p_id is null or p_id !~ '^(wise|sose)-[0-9]{4}(-[0-9]{2})?$' then return public.recruiting_error('invalid_payload', 'id'); end if;
  if p_name is null or char_length(btrim(p_name)) not between 1 and 80 then return public.recruiting_error('invalid_payload', 'name'); end if;
  if p_opens_at is null or p_closes_at is null or p_screening_due_at is null
     or not (p_opens_at < p_closes_at and p_closes_at <= p_screening_due_at) then
    return public.recruiting_error('invalid_payload', 'dates');
  end if;
  if exists (select 1 from public.recruiting_cycles where id = p_id) then return public.recruiting_error('conflict', 'id'); end if;
  begin
    insert into public.recruiting_cycles(id, name, opens_at, closes_at, screening_due_at, automation_enabled, created_by)
      values (p_id, btrim(p_name), p_opens_at, p_closes_at, p_screening_due_at, coalesce(p_automation_enabled, true), p_actor_member_id)
      returning * into v_cycle;
  exception when exclusion_violation then
    return public.recruiting_error('overlap', 'dates');
  end;
  insert into public.recruiting_events(cycle_id, actor_member_id, type, payload)
    values (v_cycle.id, p_actor_member_id, 'cycle_created', jsonb_build_object('name', v_cycle.name));
  return jsonb_build_object('ok', true, 'cycle', to_jsonb(v_cycle));
end $$;

create or replace function public.recruiting_update_cycle_dates(
  p_actor_member_id bigint, p_id text, p_opens_at timestamptz, p_closes_at timestamptz,
  p_screening_due_at timestamptz, p_name text default null, p_automation_enabled boolean default null)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare v_cycle public.recruiting_cycles;
begin
  if not public.recruiting_member_can(p_actor_member_id, 'manage_cycles') then return public.recruiting_error('forbidden'); end if;
  if p_opens_at is null or p_closes_at is null or p_screening_due_at is null
     or not (p_opens_at < p_closes_at and p_closes_at <= p_screening_due_at) then
    return public.recruiting_error('invalid_payload', 'dates');
  end if;
  if p_name is not null and char_length(btrim(p_name)) not between 1 and 80 then return public.recruiting_error('invalid_payload', 'name'); end if;
  begin
    update public.recruiting_cycles
      set opens_at = p_opens_at, closes_at = p_closes_at, screening_due_at = p_screening_due_at,
          name = coalesce(btrim(p_name), name), automation_enabled = coalesce(p_automation_enabled, automation_enabled)
      where id = p_id returning * into v_cycle;
  exception when exclusion_violation then
    return public.recruiting_error('overlap', 'dates');
  end;
  if not found then return public.recruiting_error('not_found'); end if;
  insert into public.recruiting_events(cycle_id, actor_member_id, type, payload)
    values (v_cycle.id, p_actor_member_id, 'cycle_updated', jsonb_build_object(
      'opens_at', v_cycle.opens_at, 'closes_at', v_cycle.closes_at, 'screening_due_at', v_cycle.screening_due_at));
  return jsonb_build_object('ok', true, 'cycle', to_jsonb(v_cycle));
end $$;

create or replace function public.recruiting_set_booking_url(p_actor_member_id bigint, p_url text)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare v_url text := nullif(public.recruiting_trim(coalesce(p_url, '')), '');
begin
  if not public.recruiting_member_can(p_actor_member_id, 'access') then return public.recruiting_error('forbidden'); end if;
  if v_url is not null and (v_url !~ '^https://[^[:space:]/]+\.[^[:space:]]+$' or char_length(v_url) > 500) then
    return public.recruiting_error('invalid_payload', 'booking_url');
  end if;
  update public.members_main set booking_url = v_url where id = p_actor_member_id;
  return jsonb_build_object('ok', true, 'booking_url', v_url);
end $$;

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

create or replace function public.recruiting_add_manual_application(
  p_actor_member_id bigint, p_cycle_id text, p_payload jsonb, p_cv_path text default null)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare v_cycle public.recruiting_cycles; v_definition jsonb; v_prepared jsonb; v_cv_error jsonb; v_result jsonb;
  v_app public.recruiting_applications; v_cv text := nullif(public.recruiting_trim(coalesce(p_cv_path, '')), '');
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
    'cv_status', case when v_cv is null then 'missing' else 'pending_check' end));
  if not (v_result->>'ok')::boolean then return v_result; end if;
  v_app := jsonb_populate_record(null::public.recruiting_applications, v_result->'application');
  insert into public.recruiting_events(cycle_id, application_id, actor_member_id, type, payload)
    values (v_app.cycle_id, v_app.id, p_actor_member_id, 'added_manually', jsonb_build_object('reference', v_app.reference));
  return jsonb_build_object('ok', true, 'application_id', v_app.id, 'reference', v_app.reference, 'cycle_id', v_app.cycle_id);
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

create or replace function public.recruiting_toggle_potential(p_actor_member_id bigint, p_application_id uuid)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare v_app public.recruiting_applications; v_marked boolean;
begin
  if not public.recruiting_member_can(p_actor_member_id, 'access') then return public.recruiting_error('forbidden'); end if;
  select * into v_app from public.recruiting_applications where id = p_application_id limit 1;
  if not found then return public.recruiting_error('not_found'); end if;
  delete from public.recruiting_potential_marks where application_id = v_app.id and member_id = p_actor_member_id;
  if found then
    v_marked := false;
  else
    insert into public.recruiting_potential_marks(cycle_id, application_id, member_id)
      values (v_app.cycle_id, v_app.id, p_actor_member_id) on conflict do nothing;
    v_marked := true;
  end if;
  insert into public.recruiting_events(cycle_id, application_id, actor_member_id, type)
    values (v_app.cycle_id, v_app.id, p_actor_member_id, case when v_marked then 'potential_marked' else 'potential_unmarked' end);
  return jsonb_build_object('ok', true, 'marked', v_marked);
end $$;

create or replace function public.recruiting_add_note(p_actor_member_id bigint, p_application_id uuid, p_body text)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare v_app public.recruiting_applications; v_note public.recruiting_notes; v_body text := public.recruiting_trim(coalesce(p_body, ''));
begin
  if not public.recruiting_member_can(p_actor_member_id, 'access') then return public.recruiting_error('forbidden'); end if;
  select * into v_app from public.recruiting_applications where id = p_application_id limit 1;
  if not found then return public.recruiting_error('not_found'); end if;
  if char_length(v_body) not between 1 and 5000 then return public.recruiting_error('invalid_payload', 'body'); end if;
  insert into public.recruiting_notes(cycle_id, application_id, author_member_id, body)
    values (v_app.cycle_id, v_app.id, p_actor_member_id, v_body) returning * into v_note;
  insert into public.recruiting_events(cycle_id, application_id, actor_member_id, type, payload)
    values (v_app.cycle_id, v_app.id, p_actor_member_id, 'note_added', jsonb_build_object('note_id', v_note.id));
  return jsonb_build_object('ok', true, 'note', to_jsonb(v_note));
end $$;

create or replace function public.recruiting_update_template(p_actor_member_id bigint, p_key text, p_subject text, p_body_md text)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare v_template public.recruiting_email_templates; v_subject text := public.recruiting_trim(coalesce(p_subject, ''));
  v_body text := coalesce(p_body_md, ''); v_required text[]; v_var text;
begin
  if not public.recruiting_member_can(p_actor_member_id, 'edit_templates') then return public.recruiting_error('forbidden'); end if;
  if not exists (select 1 from public.recruiting_email_templates where key = p_key) then return public.recruiting_error('not_found'); end if;
  if char_length(v_subject) not between 1 and 200 then return public.recruiting_error('invalid_payload', 'subject'); end if;
  if char_length(public.recruiting_trim(v_body)) not between 1 and 20000 then return public.recruiting_error('invalid_payload', 'body_md'); end if;
  v_required := case p_key
    when 'application_received' then array['withdraw_link']
    when 'interview_invite' then array['booking_link']
    when 'interview_invite_follow_up' then array['booking_link']
    else array[]::text[] end;
  foreach v_var in array v_required loop
    if (v_subject || E'\n' || v_body) !~ ('\{\{[[:space:]]*' || v_var || '[[:space:]]*\}\}') then
      return public.recruiting_error('missing_variable', v_var);
    end if;
  end loop;
  update public.recruiting_email_templates set subject = v_subject, body_md = v_body, updated_by = p_actor_member_id, updated_at = now()
    where key = p_key returning * into v_template;
  return jsonb_build_object('ok', true, 'template', to_jsonb(v_template));
end $$;

-- ---------------------------------------------------------------------------------------------
-- Outbox (E4). At-least-once on worker crashes: a message stuck in `sending` for 15 minutes is
-- claimable again.
-- ---------------------------------------------------------------------------------------------

create or replace function public.recruiting_claim_messages(p_limit integer default 10, p_message_id uuid default null)
returns setof public.recruiting_messages language plpgsql volatile security definer set search_path='' as $$
begin
  return query
  with candidates as (
    select m.id from public.recruiting_messages m
    where m.direction = 'out'
      and (p_message_id is null or m.id = p_message_id)
      and ((m.state = 'queued' and m.next_attempt_at <= now())
        or (m.state = 'sending' and m.claimed_at < now() - interval '15 minutes'))
    order by m.next_attempt_at, m.created_at
    limit greatest(1, least(coalesce(p_limit, 10), 100))
    for update skip locked
  )
  update public.recruiting_messages m
    set state = 'sending', attempts = m.attempts + 1, claimed_at = now(), updated_at = now()
  from candidates c where m.id = c.id
  returning m.*;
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
  update public.recruiting_applications set last_outbound_at = now(),
      gmail_thread_id = coalesce(gmail_thread_id, p_gmail_thread_id)
    where cycle_id = v_message.cycle_id and id = v_message.application_id;
  insert into public.recruiting_events(cycle_id, application_id, actor_member_id, type, payload)
    values (v_message.cycle_id, v_message.application_id, v_message.triggered_by_member_id, 'message_sent',
      jsonb_build_object('message_id', v_message.id, 'template_key', v_message.template_key));
  return jsonb_build_object('ok', true, 'message', to_jsonb(v_message));
end $$;

create or replace function public.recruiting_mark_message_failed(p_id uuid, p_error text)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare v_message public.recruiting_messages;
begin
  update public.recruiting_messages set
      state = case when attempts >= 8 then 'failed' else 'queued' end,
      next_attempt_at = case when attempts >= 8 then next_attempt_at
        else now() + make_interval(mins => power(2, greatest(attempts, 1) - 1)::integer) end,
      last_error = left(coalesce(p_error, 'unknown error'), 1000), updated_at = now()
    where id = p_id and direction = 'out' and state = 'sending'
    returning * into v_message;
  if not found then
    return public.recruiting_error(case when exists (select 1 from public.recruiting_messages where id = p_id)
      then 'invalid_state' else 'not_found' end);
  end if;
  if v_message.state = 'failed' then
    insert into public.recruiting_events(cycle_id, application_id, type, payload)
      values (v_message.cycle_id, v_message.application_id, 'message_failed',
        jsonb_build_object('message_id', v_message.id, 'template_key', v_message.template_key, 'error', v_message.last_error));
  end if;
  return jsonb_build_object('ok', true, 'state', v_message.state, 'next_attempt_at', v_message.next_attempt_at,
    'attempts', v_message.attempts);
end $$;

-- ---------------------------------------------------------------------------------------------
-- Function privileges
-- ---------------------------------------------------------------------------------------------

do $$
declare fn text;
begin
  -- Internal helpers and platform RPCs: service role only.
  foreach fn in array array[
    'public.recruiting_phase_at(timestamptz,timestamptz,timestamptz,timestamptz)',
    'public.recruiting_cycle_phase(public.recruiting_cycles)',
    'public.recruiting_cycle_phase(text)',
    'public.recruiting_applications_touch()',
    'public.recruiting_cycles_after_insert()',
    'public.recruiting_cycles_touch()',
    'public.recruiting_trim(text)',
    'public.recruiting_first_name(text)',
    'public.recruiting_hash_token(text)',
    'public.recruiting_error(text,text,text)',
    'public.recruiting_application_json(public.recruiting_applications)',
    'public.recruiting_new_reference(text)',
    'public.recruiting_prepare_application(jsonb,jsonb)',
    'public.recruiting_check_cv(text)',
    'public.recruiting_insert_application(text,jsonb)',
    'public.recruiting_queue_message(public.recruiting_applications,text,jsonb,bigint)',
    'public.recruiting_applicant_variables(public.recruiting_applications)',
    'public.recruiting_closed_error()',
    'public.recruiting_withdraw_status(public.recruiting_applications)',
    'public.recruiting_create_cycle(bigint,text,text,timestamptz,timestamptz,timestamptz,boolean)',
    'public.recruiting_update_cycle_dates(bigint,text,timestamptz,timestamptz,timestamptz,text,boolean)',
    'public.recruiting_set_booking_url(bigint,text)',
    'public.recruiting_transition(bigint,uuid,text,jsonb,timestamptz)',
    'public.recruiting_add_manual_application(bigint,text,jsonb,text)',
    'public.recruiting_submit_review(bigint,uuid,text,jsonb,text,text)',
    'public.recruiting_toggle_potential(bigint,uuid)',
    'public.recruiting_add_note(bigint,uuid,text)',
    'public.recruiting_update_template(bigint,text,text,text)',
    'public.recruiting_claim_messages(integer,uuid)',
    'public.recruiting_mark_message_sent(uuid,text,text,text,text,text,text)',
    'public.recruiting_mark_message_failed(uuid,text)'
  ] loop
    execute format('revoke all on function %s from public, anon, authenticated', fn);
    execute format('grant execute on function %s to service_role', fn);
  end loop;
  -- Website RPCs: anon (server-side anon key) and the service role.
  foreach fn in array array[
    'public.recruiting_submit_application(jsonb,text,text,uuid)',
    'public.recruiting_withdraw_preview(text)',
    'public.recruiting_withdraw_application(text)'
  ] loop
    execute format('revoke all on function %s from public, authenticated', fn);
    execute format('grant execute on function %s to anon, service_role', fn);
  end loop;
end $$;
revoke all on function public.recruiting_ensure_partition(text) from service_role;

-- ---------------------------------------------------------------------------------------------
-- Storage: private CV bucket; anon may only create objects under incoming/
-- ---------------------------------------------------------------------------------------------

do $$
begin
  if to_regclass('storage.buckets') is not null then
    insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
    values ('recruiting-cvs', 'recruiting-cvs', false, 5242880, array['application/pdf'])
    on conflict (id) do update
      set public = false,
          file_size_limit = excluded.file_size_limit,
          allowed_mime_types = excluded.allowed_mime_types;
  end if;
  if to_regclass('storage.objects') is not null then
    drop policy if exists "recruiting cvs anon upload to incoming" on storage.objects;
    create policy "recruiting cvs anon upload to incoming" on storage.objects for insert to anon
      with check (bucket_id = 'recruiting-cvs' and name ~ '^incoming/[A-Za-z0-9][A-Za-z0-9._-]{0,127}\.pdf$');
  end if;
end $$;

commit;
