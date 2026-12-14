-- Recruiting: every Board Member manages semesters (capability `manage_cycles`).
--
-- APPLY THIS FILE IN PRODUCTION BEFORE DEPLOYING the platform change that gives every Board Member
-- "New semester" in the semester selector and the Settings page. Without it the database still
-- limits `manage_cycles` to the President and Vice President, so other Board Members would see the
-- controls and get `forbidden`.
--
-- `recruiting_member_can` answers `manage_cycles` for Role = 'Board Member' (no Department check
-- any more). The non-board `recruiting` admin scope still does not get it. TS mirror:
-- getRecruitingCapabilities() in lib/recruiting/permissions.ts.
--
-- Everything that checks `manage_cycles` follows without being redefined here: creating semesters
-- (`recruiting_create_cycle`), editing dates (`recruiting_update_cycle_dates`), reopening outcomes
-- (`recruiting_transition`, latest definition in recruiting_e9_golive.sql) and the Settings page.
--
-- The function is copied from supabase/recruiting.sql (its only definition) with only the
-- `manage_cycles` line changed. `create or replace` keeps its privileges; the revoke/grant
-- statements below repeat the ones in supabase/recruiting.sql (service_role only). SECURITY DEFINER
-- and the empty search_path are unchanged.
--
-- Apply after supabase/recruiting.sql. Re-running supabase/recruiting.sql restores the old
-- definition; always re-apply this file afterwards. Idempotent (safe to re-run).

begin;

-- Capabilities: access (Board Member or `recruiting` scope), edit_templates (Board Member),
-- manage_cycles (Board Member).
-- Like check_email_has_admin_scope, member Status is not checked here; inactive members only
-- lose access when their scope is revoked or their Role changes.
create or replace function public.recruiting_member_can(p_member_id bigint, p_capability text)
returns boolean language sql stable security definer set search_path='' as $$
  select coalesce((
    select case p_capability
      when 'access' then btrim(coalesce(m."Role",''))='Board Member' or exists (
        select 1 from public.admin_assignments a where a.member_id=m.id and a.scope='recruiting')
      when 'edit_templates' then btrim(coalesce(m."Role",''))='Board Member'
      when 'manage_cycles' then btrim(coalesce(m."Role",''))='Board Member'
      else false end
    from public.members_main m where m.id=p_member_id
  ), false)
$$;
revoke all on function public.recruiting_member_can(bigint,text) from public,anon,authenticated;
grant execute on function public.recruiting_member_can(bigint,text) to service_role;

commit;
