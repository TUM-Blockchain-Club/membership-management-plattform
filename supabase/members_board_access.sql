-- Allow every board member to update every member, independent of department.
-- The client still applies its existing per-field restrictions.

begin;

drop policy if exists "Board members can update department members" on public.members_main;
drop policy if exists "Board members can update all members" on public.members_main;

create policy "Board members can update all members"
on public.members_main
for update
to authenticated
using (
  exists (
    select 1
    from public.members_main board_member
    where lower(btrim(board_member."TBC Email")) = lower(btrim((select auth.jwt()) ->> 'email'))
      and btrim(board_member."Role") = 'Board Member'
  )
)
with check (
  exists (
    select 1
    from public.members_main board_member
    where lower(btrim(board_member."TBC Email")) = lower(btrim((select auth.jwt()) ->> 'email'))
      and btrim(board_member."Role") = 'Board Member'
  )
);

-- Enforce the managed-field rules below RLS as well. Role, status, department,
-- semester joined and the TBC email are admin-managed: only accounts with
-- special (admin) access may change them. Board members and the member
-- themself cannot. New managed fields need a check in this function and an
-- entry in the trigger's column list below.
create or replace function public.enforce_member_role_and_department_changes()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  actor_email text := lower(btrim(coalesce((select auth.jwt()) ->> 'email', '')));
begin
  if current_user in ('postgres', 'service_role', 'supabase_admin') then
    return new;
  end if;

  if coalesce(public.check_email_has_special_access(actor_email), false) then
    return new;
  end if;

  if new."Role" is distinct from old."Role" then
    raise exception 'Only administrators can change member roles.'
      using errcode = '42501';
  end if;

  if new."Status" is distinct from old."Status" then
    raise exception 'Only administrators can change member status.'
      using errcode = '42501';
  end if;

  if new."Department" is distinct from old."Department" then
    raise exception 'Only administrators can change the department.'
      using errcode = '42501';
  end if;

  if new."Semester Joined" is distinct from old."Semester Joined" then
    raise exception 'Only administrators can change the semester joined.'
      using errcode = '42501';
  end if;

  if new."TBC Email" is distinct from old."TBC Email" then
    raise exception 'Only administrators can change the TBC email.'
      using errcode = '42501';
  end if;

  return new;
end;
$$;

drop trigger if exists trg_enforce_member_role_and_department_changes
on public.members_main;

create trigger trg_enforce_member_role_and_department_changes
before update of "Role", "Department", "Status", "Semester Joined", "TBC Email" on public.members_main
for each row
execute function public.enforce_member_role_and_department_changes();

commit;
