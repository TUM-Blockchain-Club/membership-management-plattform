-- Main membership database. Apply after access_provisioning_rule_hierarchy.sql. Idempotent.
--
-- Access Management (the /access-overview page) is its own row in the Rules tab, platform
-- `access-management`, role `manager`. Its rules decide who can open the page and manage
-- every platform's rules: public.can_manage_access_provisioning() now reads them.
-- 1. Rules on it may only name the President, Vice President or Head of IT seat, or one
--    member. Seat rules cover Active members only; a member rule decides for that member
--    whatever their status ("No access" or Not set included), as in the rest of the rulebook.
-- 2. The three seats get `manager` by default, so nothing changes until someone edits them.
-- 3. At least one person with a TBC Email must keep access. A rule change, or a change to a
--    member's Status, Role, Department or TBC Email, that would leave nobody able to open the
--    page is refused at commit (SQLSTATE 23514). Add someone first, then remove the others.

begin;

-- Which of the three seats a member holds, spelled as the rulebook spells it. Same
-- derivation as before: Role + Department, never the self-editable Project/Task.
create or replace function public.access_management_seat(p_role text, p_department text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
    when lower(btrim(coalesce(p_role, ''))) <> 'board member' then null
    when lower(btrim(coalesce(p_department, ''))) = 'president' then 'president'
    when lower(btrim(coalesce(p_department, ''))) = 'vice president' then 'vice_president'
    when lower(btrim(coalesce(p_department, ''))) in ('it', 'it&dev', 'it & dev', 'it & development', 'it and development')
      then 'head_of_it'
  end
$$;

-- Whether the Access Management rules give this member access: the member's own rule
-- decides if it sets a role or "No access"; otherwise the seat rule, for Active members.
create or replace function public.access_management_allows(p_member_id bigint)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  with m as (
    select
      mm.id,
      lower(btrim(coalesce(mm."Status", ''))) = 'active' as active,
      public.access_management_seat(mm."Role", mm."Department") as seat
    from public.members_main mm
    where mm.id = p_member_id
  ),
  own as (
    select r.target_role
    from public.access_provisioning_rules r, m
    where r.platform_id = 'access-management'
      and r.subject_type = 'member'
      and r.subject_value = m.id::text
      and r.enabled
      and (nullif(btrim(coalesce(r.target_role, '')), '') is not null or r.metadata ->> 'noAccess' = 'true')
  ),
  seat as (
    select r.target_role
    from public.access_provisioning_rules r, m
    where m.active
      and m.seat is not null
      and r.platform_id = 'access-management'
      and r.subject_type = 'governance_role'
      and r.subject_value = m.seat
      and r.enabled
  )
  select coalesce(
    (select btrim(coalesce(own.target_role, '')) = 'manager' from own limit 1),
    (select btrim(coalesce(seat.target_role, '')) = 'manager' from seat limit 1),
    false
  )
$$;

revoke all on function public.access_management_allows(bigint) from public, anon, authenticated;
grant execute on function public.access_management_allows(bigint) to service_role;
revoke all on function public.access_management_seat(text, text) from public, anon;

create or replace function public.can_manage_access_provisioning()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select auth.uid() is not null and exists (
    select 1
    from public.members_main m
    where lower(m."TBC Email") = lower(auth.jwt() ->> 'email')
      and public.access_management_allows(m.id)
  )
$$;

revoke all on function public.can_manage_access_provisioning() from public, anon;
grant execute on function public.can_manage_access_provisioning() to authenticated, service_role;

-- How many people could open the page now. Only those with a TBC Email can sign in.
create or replace function public.access_management_manager_count()
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select count(*)::integer
  from public.members_main m
  where nullif(btrim(coalesce(m."TBC Email", '')), '') is not null
    and public.access_management_allows(m.id)
$$;

revoke all on function public.access_management_manager_count() from public, anon, authenticated;
grant execute on function public.access_management_manager_count() to service_role;

-- 1. Only the three seats or one member, and only the `manager` role.
create or replace function public.access_management_check_rule()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.platform_id <> 'access-management' then
    return new;
  end if;
  if not (
    new.subject_type = 'member'
    or (new.subject_type = 'governance_role' and new.subject_value in ('president', 'vice_president', 'head_of_it'))
  ) then
    raise exception 'Access Management can only be set for the President, Vice President or Head of IT seat, or a single member'
      using errcode = '22023';
  end if;
  if nullif(btrim(coalesce(new.target_role, '')), '') is not null and btrim(new.target_role) <> 'manager' then
    raise exception 'Access Management has only the manager role' using errcode = '22023';
  end if;
  return new;
end;
$$;

drop trigger if exists access_management_check_rule on public.access_provisioning_rules;
create trigger access_management_check_rule
  before insert or update on public.access_provisioning_rules
  for each row execute function public.access_management_check_rule();

-- 2. Default rules for the three seats.
with seeded as (
  insert into public.access_provisioning_rules (platform_id, subject_type, subject_value, target_role, metadata)
  select 'access-management', 'governance_role', seat, 'manager', '{}'::jsonb
  from unnest(array['president', 'vice_president', 'head_of_it']) as seat
  on conflict (platform_id, subject_type, subject_value) do nothing
  returning *
)
insert into public.access_provisioning_rule_audit (entity_type, entity_id, platform_id, action, before_state, after_state)
select 'rule', s.id, s.platform_id, 'seeded', null, to_jsonb(s) from seeded s;

-- 3. Someone must always be able to open the page. Checked at commit, so a change that
-- adds one person and removes another in the same transaction passes.
create or replace function public.access_management_require_manager()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- Rule changes on other platforms cannot change who opens the page.
  if tg_table_name = 'access_provisioning_rules' then
    if (case when tg_op = 'DELETE' then old.platform_id else new.platform_id end) <> 'access-management' then
      return null;
    end if;
  end if;
  if public.access_management_manager_count() = 0 then
    raise exception 'Nobody would be able to open Access Management. Give someone else access first.'
      using errcode = '23514';
  end if;
  return null;
end;
$$;

revoke all on function public.access_management_require_manager() from public, anon, authenticated;

drop trigger if exists access_management_keeps_a_manager on public.access_provisioning_rules;
create constraint trigger access_management_keeps_a_manager
  after insert or update or delete on public.access_provisioning_rules
  deferrable initially deferred
  for each row execute function public.access_management_require_manager();

drop trigger if exists access_management_keeps_a_manager on public.members_main;
create constraint trigger access_management_keeps_a_manager
  after update of "Status", "Role", "Department", "TBC Email" or delete on public.members_main
  deferrable initially deferred
  for each row execute function public.access_management_require_manager();

commit;
