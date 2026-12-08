-- New Joiner Funnel: `joiner_log` tracking table and atomic, permission-checked RPCs.
--
-- Targets the MAIN membership Supabase database (where `public.members_main` and
-- `public.can_manage_access_provisioning()` live). Apply after
-- `supabase/members_board_access.sql` and `supabase/access_provisioning_rules.sql`.
--
-- `joiner_log` intentionally stores zero PII (no names, emails, passwords, or
-- form answers). Direct table writes are revoked; all mutations go through the
-- `SECURITY DEFINER` RPCs below.

begin;

create table if not exists public.joiner_log (
  submission_id text primary key check (btrim(submission_id) <> ''),
  member_id bigint not null unique references public.members_main(id) on delete cascade,
  created_by bigint references public.members_main(id) on delete set null,
  created_at timestamptz not null default now(),
  google_account_created_at timestamptz,
  last_email_sent_at timestamptz,
  last_email_sent_by bigint references public.members_main(id) on delete set null,
  access_granted_at timestamptz
);

create index if not exists joiner_log_created_by_idx
  on public.joiner_log (created_by);

create index if not exists joiner_log_last_email_sent_by_idx
  on public.joiner_log (last_email_sent_by);

alter table public.joiner_log enable row level security;

drop policy if exists "provisioning managers read joiner log" on public.joiner_log;
create policy "provisioning managers read joiner log"
  on public.joiner_log
  for select
  to authenticated
  using (public.can_manage_access_provisioning());

revoke all on public.joiner_log from public, anon, authenticated, service_role;
grant select on public.joiner_log to authenticated, service_role;

create or replace function public.create_joiner_entry(
  p_submission_id text,
  p_member jsonb
)
returns table(
  member_id bigint,
  submission_id text,
  created boolean
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor_id bigint;
  v_submission_id text;
  v_name text;
  v_department text;
  v_tbc_email text;
  v_private_email text;
  v_university_email text;
  v_existing_member_id bigint;
  v_new_member_id bigint;
begin
  if auth.uid() is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;

  if not public.can_manage_access_provisioning() then
    raise exception 'Only active Head of IT, President, or Vice President can create joiner entries'
      using errcode = '42501';
  end if;

  select m.id
  into v_actor_id
  from public.members_main m
  where lower(m."TBC Email") = lower(auth.jwt() ->> 'email')
  limit 1;

  if v_actor_id is null then
    raise exception 'Actor member profile not found' using errcode = '42501';
  end if;

  v_submission_id := btrim(coalesce(p_submission_id, ''));
  if v_submission_id = '' then
    raise exception 'submission_id must be non-empty' using errcode = '22023';
  end if;

  if p_member is null or jsonb_typeof(p_member) <> 'object' then
    raise exception 'member payload must be a JSON object' using errcode = '22023';
  end if;

  v_name := nullif(btrim(coalesce(p_member ->> 'Name', '')), '');
  if v_name is null then
    raise exception 'Name is required' using errcode = '22023';
  end if;

  -- Keep in sync with SELF_SELECTABLE_DEPARTMENTS in lib/memberOptions.ts and supabase/members_board_access.sql.
  v_department := nullif(btrim(coalesce(p_member ->> 'Department', '')), '');
  if v_department is null or not (v_department = any (array[
    'Industry',
    'Web3 Talents',
    'Legal & Finance',
    'External Relations',
    'Education',
    'Marketing',
    'IT & Development',
    'Research'
  ]::text[])) then
    raise exception 'Invalid department "%"', coalesce(p_member ->> 'Department', '')
      using errcode = '22023';
  end if;

  -- Serialize concurrent retries for the same submission_id so only one member row is created.
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('joiner_entry:' || v_submission_id, 0)
  );

  select jl.member_id
  into v_existing_member_id
  from public.joiner_log jl
  where jl.submission_id = v_submission_id;

  if v_existing_member_id is not null then
    member_id := v_existing_member_id;
    submission_id := v_submission_id;
    created := false;
    return next;
    return;
  end if;

  v_tbc_email := nullif(lower(btrim(coalesce(p_member ->> 'TBC Email', ''))), '');
  v_private_email := nullif(btrim(coalesce(p_member ->> 'Private Email', '')), '');
  v_university_email := nullif(btrim(coalesce(p_member ->> 'University Email', '')), '');

  if exists (
    select 1
    from public.members_main m
    cross join (
      values (v_tbc_email), (v_private_email), (v_university_email)
    ) as candidate(email)
    where candidate.email is not null
      and (
        lower(btrim(coalesce(m."TBC Email", ''))) = lower(candidate.email)
        or lower(btrim(coalesce(m."Private Email", ''))) = lower(candidate.email)
        or lower(btrim(coalesce(m."University Email", ''))) = lower(candidate.email)
      )
  ) then
    raise exception 'A member with one of these email addresses already exists'
      using errcode = '23505';
  end if;

  insert into public.members_main (
    "Name",
    "Role",
    "Status",
    "Department",
    "Phone",
    "Uni",
    "Degree",
    "Size Merch",
    "Semester Joined",
    "TBC Email",
    "Private Email",
    "University Email",
    "Linkedin",
    "GitHub",
    "Telegram",
    "Discord",
    "Instagram",
    "Twitter"
  )
  values (
    v_name,
    'Core Member',
    'Active',
    v_department,
    nullif(btrim(coalesce(p_member ->> 'Phone', '')), ''),
    nullif(btrim(coalesce(p_member ->> 'Uni', '')), ''),
    nullif(btrim(coalesce(p_member ->> 'Degree', '')), ''),
    nullif(btrim(coalesce(p_member ->> 'Size Merch', '')), ''),
    nullif(btrim(coalesce(p_member ->> 'Semester Joined', '')), ''),
    v_tbc_email,
    v_private_email,
    v_university_email,
    nullif(btrim(coalesce(p_member ->> 'Linkedin', '')), ''),
    nullif(btrim(coalesce(p_member ->> 'GitHub', '')), ''),
    nullif(btrim(coalesce(p_member ->> 'Telegram', '')), ''),
    nullif(btrim(coalesce(p_member ->> 'Discord', '')), ''),
    nullif(btrim(coalesce(p_member ->> 'Instagram', '')), ''),
    nullif(btrim(coalesce(p_member ->> 'Twitter', '')), '')
  )
  returning id into v_new_member_id;

  insert into public.joiner_log (
    submission_id,
    member_id,
    created_by
  )
  values (
    v_submission_id,
    v_new_member_id,
    v_actor_id
  );

  member_id := v_new_member_id;
  submission_id := v_submission_id;
  created := true;
  return next;
  return;
end;
$$;

revoke all on function public.create_joiner_entry(text, jsonb)
  from public, anon, service_role;
grant execute on function public.create_joiner_entry(text, jsonb)
  to authenticated;

create or replace function public.update_joiner_entry(
  p_submission_id text,
  p_tbc_email text default null,
  p_clear_tbc_email boolean default false,
  p_private_email text default null,
  p_department text default null
)
returns public.joiner_log
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_submission_id text;
  v_log public.joiner_log;
  v_member public.members_main;
  v_clear_tbc_email boolean;
  v_tbc_email text;
  v_private_email text;
  v_department text;
begin
  if auth.uid() is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;

  if not public.can_manage_access_provisioning() then
    raise exception 'Only active Head of IT, President, or Vice President can update joiner entries'
      using errcode = '42501';
  end if;

  v_submission_id := btrim(coalesce(p_submission_id, ''));
  if v_submission_id = '' then
    raise exception 'submission_id must be non-empty' using errcode = '22023';
  end if;

  select jl.*
  into v_log
  from public.joiner_log jl
  where jl.submission_id = v_submission_id
  for update;

  if v_log.submission_id is null then
    raise exception 'Joiner submission "%" not found', v_submission_id using errcode = '22023';
  end if;

  select m.*
  into v_member
  from public.members_main m
  where m.id = v_log.member_id
  for update;

  if v_member.id is null then
    raise exception 'Linked member for submission "%" not found', v_submission_id using errcode = '22023';
  end if;

  v_clear_tbc_email := coalesce(p_clear_tbc_email, false);
  v_tbc_email := nullif(lower(btrim(coalesce(p_tbc_email, ''))), '');
  v_private_email := nullif(btrim(coalesce(p_private_email, '')), '');
  v_department := nullif(btrim(coalesce(p_department, '')), '');

  if p_tbc_email is not null and v_tbc_email is null then
    raise exception 'TBC Email must not be empty; use p_clear_tbc_email to clear it'
      using errcode = '22023';
  end if;

  if v_clear_tbc_email and v_tbc_email is not null then
    raise exception 'Cannot both set and clear TBC Email' using errcode = '22023';
  end if;

  if (v_clear_tbc_email or v_tbc_email is not null)
    and v_log.google_account_created_at is not null then
    raise exception 'TBC Email cannot be changed after Google account creation'
      using errcode = '22023';
  end if;

  if p_private_email is not null and v_private_email is null then
    raise exception 'Private Email must not be empty' using errcode = '22023';
  end if;

  if v_private_email is not null and v_member."UUID" is not null then
    raise exception 'Private Email cannot be changed after first platform sign-in'
      using errcode = '22023';
  end if;

  if p_department is not null then
    if v_department is null or not (v_department = any (array[
      'Industry',
      'Web3 Talents',
      'Legal & Finance',
      'External Relations',
      'Education',
      'Marketing',
      'IT & Development',
      'Research'
    ]::text[])) then
      raise exception 'Invalid department "%"', coalesce(p_department, '') using errcode = '22023';
    end if;

    if v_log.access_granted_at is not null then
      raise exception 'Department cannot be changed after access has been granted'
        using errcode = '22023';
    end if;
  end if;

  if exists (
    select 1
    from public.members_main m
    cross join (
      values (v_tbc_email), (v_private_email)
    ) as candidate(email)
    where m.id <> v_log.member_id
      and candidate.email is not null
      and (
        lower(btrim(coalesce(m."TBC Email", ''))) = lower(candidate.email)
        or lower(btrim(coalesce(m."Private Email", ''))) = lower(candidate.email)
        or lower(btrim(coalesce(m."University Email", ''))) = lower(candidate.email)
      )
  ) then
    raise exception 'A member with one of these email addresses already exists'
      using errcode = '23505';
  end if;

  update public.members_main m
  set
    "TBC Email" = case
      when v_clear_tbc_email then null
      when v_tbc_email is not null then v_tbc_email
      else m."TBC Email"
    end,
    "Private Email" = coalesce(v_private_email, m."Private Email"),
    "Department" = coalesce(v_department, m."Department")
  where m.id = v_log.member_id;

  return v_log;
end;
$$;

revoke all on function public.update_joiner_entry(text, text, boolean, text, text)
  from public, anon, service_role;
grant execute on function public.update_joiner_entry(text, text, boolean, text, text)
  to authenticated;

create or replace function public.mark_joiner_step(
  p_submission_id text,
  p_step text
)
returns public.joiner_log
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor_id bigint;
  v_submission_id text;
  v_step text;
  v_result public.joiner_log;
begin
  if auth.uid() is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;

  if not public.can_manage_access_provisioning() then
    raise exception 'Only active Head of IT, President, or Vice President can mark joiner steps'
      using errcode = '42501';
  end if;

  select m.id
  into v_actor_id
  from public.members_main m
  where lower(m."TBC Email") = lower(auth.jwt() ->> 'email')
  limit 1;

  if v_actor_id is null then
    raise exception 'Actor member profile not found' using errcode = '42501';
  end if;

  v_submission_id := btrim(coalesce(p_submission_id, ''));
  if v_submission_id = '' then
    raise exception 'submission_id must be non-empty' using errcode = '22023';
  end if;

  v_step := btrim(coalesce(p_step, ''));
  if v_step not in ('google_account_created', 'email_sent', 'access_granted') then
    raise exception 'Invalid joiner step "%"', coalesce(p_step, '') using errcode = '22023';
  end if;

  update public.joiner_log jl
  set
    google_account_created_at = case
      when v_step = 'google_account_created' then coalesce(jl.google_account_created_at, now())
      else jl.google_account_created_at
    end,
    last_email_sent_at = case
      when v_step = 'email_sent' then now()
      else jl.last_email_sent_at
    end,
    last_email_sent_by = case
      when v_step = 'email_sent' then v_actor_id
      else jl.last_email_sent_by
    end,
    access_granted_at = case
      when v_step = 'access_granted' then coalesce(jl.access_granted_at, now())
      else jl.access_granted_at
    end
  where jl.submission_id = v_submission_id
  returning jl.* into v_result;

  if v_result.submission_id is null then
    raise exception 'Joiner submission "%" not found', v_submission_id using errcode = '22023';
  end if;

  return v_result;
end;
$$;

revoke all on function public.mark_joiner_step(text, text)
  from public, anon, service_role;
grant execute on function public.mark_joiner_step(text, text)
  to authenticated;

commit;

notify pgrst, 'reload schema';
