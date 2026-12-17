-- Passive members are always Ex-Core Members. Board Members are left alone so a
-- status edit can never silently remove board access. Returning to another
-- status does not restore the previous role.

begin;

create or replace function public.set_passive_members_ex_core()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  new."Role" := 'Ex-Core Member';
  return new;
end $$;

create or replace trigger trg_passive_members_are_ex_core
before insert or update on public.members_main
for each row
when (
  new."Status" = 'Passive'
  and btrim(coalesce(new."Role", '')) not in ('Board Member', 'Ex-Core Member')
)
execute function public.set_passive_members_ex_core();

-- Backfill rows that were already Passive.
update public.members_main set "Role" = 'Ex-Core Member'
where "Status" = 'Passive'
  and btrim(coalesce("Role", '')) not in ('Board Member', 'Ex-Core Member');

commit;
