-- Run against a configured test database with:
-- psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -f supabase/tests/members_department_assignment.test.sql
--
-- Role, Status, Department, Semester Joined and TBC Email are admin-managed.
-- Neither the member themself nor a board member may change them.

begin;

insert into public.members_main ("Name", "TBC Email", "Role", "Department")
values
  ('Department Test Member', 'member-department-once@example.invalid', 'Core Member', null),
  ('Department Test Board', 'board-department-once@example.invalid', 'Board Member', 'Research');

set local role authenticated;
select set_config(
  'request.jwt.claims',
  '{"email":"member-department-once@example.invalid","role":"authenticated"}',
  true
);

do $$
begin
  update public.members_main
  set "Department" = 'Research'
  where "TBC Email" = 'member-department-once@example.invalid';

  raise exception 'A member chose their own department.';
exception
  when insufficient_privilege then null;
end;
$$;

do $$
begin
  update public.members_main
  set "Semester Joined" = 'WS2026'
  where "TBC Email" = 'member-department-once@example.invalid';

  raise exception 'A member changed their own semester joined.';
exception
  when insufficient_privilege then null;
end;
$$;

do $$
begin
  update public.members_main
  set "Role" = 'Board Member'
  where "TBC Email" = 'member-department-once@example.invalid';

  raise exception 'A member changed their own role.';
exception
  when insufficient_privilege then null;
end;
$$;

do $$
begin
  update public.members_main
  set "Status" = 'Active'
  where "TBC Email" = 'member-department-once@example.invalid';

  raise exception 'A member changed their own status.';
exception
  when insufficient_privilege then null;
end;
$$;

do $$
begin
  update public.members_main
  set "TBC Email" = 'renamed-department-once@example.invalid'
  where "TBC Email" = 'member-department-once@example.invalid';

  raise exception 'A member changed their own TBC email.';
exception
  when insufficient_privilege then null;
end;
$$;

select set_config(
  'request.jwt.claims',
  '{"email":"board-department-once@example.invalid","role":"authenticated"}',
  true
);

do $$
begin
  update public.members_main
  set "Department" = 'Marketing', "Status" = 'Active'
  where "TBC Email" = 'member-department-once@example.invalid';

  raise exception 'A board member changed a member''s department and status.';
exception
  when insufficient_privilege then null;
end;
$$;

do $$
begin
  update public.members_main
  set "Semester Joined" = 'WS2026'
  where "TBC Email" = 'member-department-once@example.invalid';

  raise exception 'A board member changed a member''s semester joined.';
exception
  when insufficient_privilege then null;
end;
$$;

reset role;
rollback;
