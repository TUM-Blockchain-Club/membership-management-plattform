-- Recruiting: every Board Member can create the next semester (capability `create_cycles`).
--
-- APPLY THIS FILE IN PRODUCTION BEFORE DEPLOYING the platform change that adds "New semester" to
-- the semester selector. The new API route asks the database for `create_cycles`; without this
-- file `recruiting_member_can` answers false for it and `recruiting_create_cycle` still requires
-- `manage_cycles`, so Board Members who are not President/VP would get `forbidden`.
--
-- 1. `recruiting_member_can` learns `create_cycles`: Role = 'Board Member'. The non-board
--    `recruiting` admin scope is not enough. TS mirror: getRecruitingCapabilities() in
--    lib/recruiting/permissions.ts.
-- 2. `recruiting_create_cycle` checks `create_cycles` instead of `manage_cycles`.
--
-- Unchanged: editing dates (`recruiting_update_cycle_dates`), reopening outcomes
-- (`recruiting_transition`, see recruiting_e9_golive.sql) and the Settings page stay `manage_cycles`
-- (Board Member who is President or Vice President).
--
-- Both functions are copied from supabase/recruiting.sql (their latest definition) with only the
-- lines above changed. `create or replace` keeps their privileges; the revoke/grant statements
-- below repeat the ones in supabase/recruiting.sql (service_role only). SECURITY DEFINER and the
-- empty search_path are unchanged.
--
-- Apply after supabase/recruiting.sql. Re-running supabase/recruiting.sql restores the old
-- definitions; always re-apply this file afterwards. Idempotent (safe to re-run).

begin;

-- Capabilities: access (Board Member or `recruiting` scope), edit_templates (Board Member),
-- create_cycles (Board Member), manage_cycles (Board Member whose Department lists President or
-- Vice President).
-- Like check_email_has_admin_scope, member Status is not checked here; inactive members only
-- lose access when their scope is revoked or their Role changes.
create or replace function public.recruiting_member_can(p_member_id bigint, p_capability text)
returns boolean language sql stable security definer set search_path='' as $$
  select coalesce((
    select case p_capability
      when 'access' then btrim(coalesce(m."Role",''))='Board Member' or exists (
        select 1 from public.admin_assignments a where a.member_id=m.id and a.scope='recruiting')
      when 'edit_templates' then btrim(coalesce(m."Role",''))='Board Member'
      when 'create_cycles' then btrim(coalesce(m."Role",''))='Board Member'
      when 'manage_cycles' then btrim(coalesce(m."Role",''))='Board Member' and exists (
        select 1 from unnest(string_to_array(coalesce(m."Department",''),',')) d
        where btrim(d) in ('President','Vice President'))
      else false end
    from public.members_main m where m.id=p_member_id
  ), false)
$$;
revoke all on function public.recruiting_member_can(bigint,text) from public,anon,authenticated;
grant execute on function public.recruiting_member_can(bigint,text) to service_role;

create or replace function public.recruiting_create_cycle(
  p_actor_member_id bigint, p_id text, p_name text, p_opens_at timestamptz, p_closes_at timestamptz,
  p_screening_due_at timestamptz, p_automation_enabled boolean default true)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare v_cycle public.recruiting_cycles;
begin
  if not public.recruiting_member_can(p_actor_member_id, 'create_cycles') then return public.recruiting_error('forbidden'); end if;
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
revoke all on function public.recruiting_create_cycle(bigint,text,text,timestamptz,timestamptz,timestamptz,boolean) from public, anon, authenticated;
grant execute on function public.recruiting_create_cycle(bigint,text,text,timestamptz,timestamptz,timestamptz,boolean) to service_role;

commit;
