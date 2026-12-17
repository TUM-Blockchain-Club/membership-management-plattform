-- Retire Event Grants after the Yearbook scope is installed.
-- Keep the scope functions from this database so newer scopes such as Recruiting
-- survive the migration. Only remove the legacy token from their allowlists.
do $$
declare
  scope_function regprocedure;
  function_definition text;
  updated_definition text;
begin
  if to_regclass('public.event_grant_applications') is not null then
    revoke all on public.event_grant_applications from public, anon, authenticated;
    drop policy if exists grant_read on public.event_grant_applications;
    drop policy if exists grant_apply on public.event_grant_applications;
    drop policy if exists grant_withdraw on public.event_grant_applications;
    delete from public.event_grant_applications;
  end if;

  drop function if exists public.can_manage_event_grants();

  foreach scope_function in array array[
    'public.check_email_has_admin_scope(text,text)'::regprocedure,
    'public.set_admin_access(bigint,text,boolean)'::regprocedure
  ] loop
    function_definition := pg_get_functiondef(scope_function);
    updated_definition := replace(function_definition, ',''grants''', '');
    if strpos(updated_definition, '''grants''') > 0 then
      raise exception 'Unexpected Event Grants allowlist in %', scope_function;
    elsif updated_definition <> function_definition then
      execute updated_definition;
    end if;
  end loop;
end
$$;
