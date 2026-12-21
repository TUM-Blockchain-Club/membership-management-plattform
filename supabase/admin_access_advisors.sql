-- Let advisors receive scoped admin access, like active members.
-- Apply after admin_access.sql and any later file that redefines set_admin_access.
-- Patches the installed function so scopes added elsewhere (such as Recruiting)
-- survive. Existing assignments do not change. Safe to re-run.
do $$
declare
  old_check constant text := 'target."Status" is distinct from ''Active''';
  new_check constant text := 'coalesce(target."Status",'''') not in (''Active'',''Advisor'')';
  function_definition text := pg_get_functiondef('public.set_admin_access(bigint,text,boolean)'::regprocedure);
begin
  if strpos(function_definition, new_check) > 0 then
    return;
  end if;
  if strpos(function_definition, old_check) = 0 then
    raise exception 'Unexpected status check in set_admin_access';
  end if;
  execute replace(
    replace(function_definition, old_check, new_check),
    'Only active members can receive new access',
    'Only active members and advisors can receive new access'
  );
end
$$;
