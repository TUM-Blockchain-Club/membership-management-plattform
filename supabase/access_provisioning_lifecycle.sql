-- Access Provisioning lifecycle queue (Step 5): every change of a member that can
-- change their platform access is queued, and the server plans it later
-- (`processLifecycleQueue` in lib/server/access-provisioning/lifecycle.ts). Targets
-- the MAIN membership database. Apply after `supabase/access_provisioning_rules.sql`,
-- which defines `public.can_manage_access_provisioning()`.
--
-- The only change to an existing object is ONE trigger on `public.members_main`.
-- Everything else is new: one table, its indexes and read policy, and the trigger
-- function. It is safe to apply again.
--
-- FAIL-SAFE: the trigger function catches every error and only raises a warning, so
-- a queue failure can never block or roll back a member save.
--
-- Old identifiers: when "TBC Email", "University Email" or "GitHub" changes, the event
-- keeps the value the member had before the first pending change, so processing can
-- remove the old account and add the new one. Processing clears them.
--
-- Upgrading the first version (constraint snapshot_delete_only) replaces that one
-- check constraint and the trigger function; the trigger itself is unchanged.
--
-- Rollback (stops queueing; keeps the queue table and its rows):
--   drop trigger if exists access_provisioning_member_events_queue on public.members_main;
--
-- Members never write here. Platform Access managers may read. The trigger function
-- inserts as its owner; the server's service role may only read and update (mark
-- events processed). Nothing is deleted.
--
-- Member ids are plain bigints without a foreign key to `members_main`, so a deleted
-- member's event survives the delete. Run ids are plain uuids, so this file adds
-- nothing to the run log tables either.

begin;

do $$
declare
  missing text;
begin
  if to_regprocedure('public.can_manage_access_provisioning()') is null then
    raise exception 'Apply supabase/access_provisioning_rules.sql first: public.can_manage_access_provisioning() is missing.';
  end if;
  if to_regclass('public.members_main') is null then
    raise exception 'public.members_main is missing.';
  end if;
  select string_agg(wanted, ', ') into missing
  from unnest(array['id', 'Status', 'Role', 'Department', 'TBC Email', 'University Email', 'GitHub']) as wanted
  where not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'members_main' and column_name = wanted
  );
  if missing is not null then
    raise exception 'public.members_main lacks the columns the queue reads: %', missing;
  end if;
end
$$;

create table if not exists public.access_provisioning_member_events (
  id uuid primary key default gen_random_uuid(),
  -- members_main.id. No foreign key, so a delete can be recorded.
  member_id bigint not null,
  -- The net change since the last processing: insert, then update, stays insert;
  -- anything, then delete, becomes delete.
  kind text not null check (kind in ('insert', 'update', 'delete')),
  -- Tracked columns changed since the last processing, merged.
  changed_columns text[] not null default '{}' check (
    changed_columns <@ array['Status', 'Role', 'Department', 'TBC Email', 'University Email', 'GitHub']::text[]
  ),
  -- Values before the first pending change and after the latest one.
  old_status text,
  new_status text,
  old_role text,
  new_role text,
  old_department text,
  new_department text,
  -- Identifiers the member had before the first pending change, needed to remove
  -- their old accounts: all three for a delete, the changed ones for an update, none
  -- for a new member. Processing sets them to NULL.
  snapshot_tbc_email text,
  snapshot_university_email text,
  snapshot_github text,
  created_at timestamptz not null default now(),
  -- When the latest change was merged in. Processing waits until it has settled.
  changed_at timestamptz not null default now(),
  -- Counts merged changes. Processing marks an event processed only if no change
  -- arrived since it was claimed (compare-and-set on this number).
  change_count integer not null default 1 check (change_count >= 1),
  -- A processor is working on it. A claim older than 15 minutes has expired.
  claimed_at timestamptz,
  processed_at timestamptz,
  -- The run planned for it (access_provisioning_runs.id); null when nothing changed.
  run_id uuid,
  -- The later run that cancelled this event's still-pending actions.
  superseded_by uuid,
  constraint access_provisioning_member_events_snapshot_not_insert check (
    kind <> 'insert'
    or (snapshot_tbc_email is null and snapshot_university_email is null and snapshot_github is null)
  ),
  constraint access_provisioning_member_events_processed_unclaimed check (
    processed_at is null or claimed_at is null
  )
);

-- Upgrade from the first version, which allowed the identifier snapshot on deletes
-- only. Rows written by it are deletes or have no snapshot, so they stay valid.
do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.access_provisioning_member_events'::regclass
      and conname = 'access_provisioning_member_events_snapshot_not_insert'
  ) then
    alter table public.access_provisioning_member_events
      add constraint access_provisioning_member_events_snapshot_not_insert check (
        kind <> 'insert'
        or (snapshot_tbc_email is null and snapshot_university_email is null and snapshot_github is null)
      );
  end if;
  if exists (
    select 1 from pg_constraint
    where conrelid = 'public.access_provisioning_member_events'::regclass
      and conname = 'access_provisioning_member_events_snapshot_delete_only'
  ) then
    alter table public.access_provisioning_member_events
      drop constraint access_provisioning_member_events_snapshot_delete_only;
  end if;
end
$$;

-- At most ONE unprocessed event per member: a new change updates it instead.
create unique index if not exists access_provisioning_member_events_one_pending_idx
  on public.access_provisioning_member_events (member_id)
  where processed_at is null;

create index if not exists access_provisioning_member_events_pending_idx
  on public.access_provisioning_member_events (changed_at)
  where processed_at is null;

create index if not exists access_provisioning_member_events_run_idx
  on public.access_provisioning_member_events (run_id);

alter table public.access_provisioning_member_events enable row level security;

do $$
begin
  if not exists (
    select 1 from pg_policies
    where schemaname = 'public'
      and tablename = 'access_provisioning_member_events'
      and policyname = 'provisioning managers read member events'
  ) then
    create policy "provisioning managers read member events"
      on public.access_provisioning_member_events
      for select
      to authenticated
      using (public.can_manage_access_provisioning());
  end if;
end
$$;

revoke all on public.access_provisioning_member_events from public, anon, authenticated, service_role;
grant select on public.access_provisioning_member_events to authenticated;
grant select, update on public.access_provisioning_member_events to service_role;

create or replace function public.queue_access_provisioning_member_event()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  member bigint;
  change_kind text;
  changed text[];
  former_tbc_email text;
  former_university_email text;
  former_github text;
begin
  -- FAIL-SAFE: any error below is caught here and only logged, so the member's
  -- insert, update or delete always goes through.
  begin
    if tg_op = 'INSERT' then
      member := new.id;
      change_kind := 'insert';
      changed := array_remove(array[
        case when new."Status" is not null then 'Status' end,
        case when new."Role" is not null then 'Role' end,
        case when new."Department" is not null then 'Department' end,
        case when new."TBC Email" is not null then 'TBC Email' end,
        case when new."University Email" is not null then 'University Email' end,
        case when new."GitHub" is not null then 'GitHub' end
      ], null);
    elsif tg_op = 'UPDATE' then
      member := new.id;
      change_kind := 'update';
      changed := array_remove(array[
        case when old."Status" is distinct from new."Status" then 'Status' end,
        case when old."Role" is distinct from new."Role" then 'Role' end,
        case when old."Department" is distinct from new."Department" then 'Department' end,
        case when old."TBC Email" is distinct from new."TBC Email" then 'TBC Email' end,
        case when old."University Email" is distinct from new."University Email" then 'University Email' end,
        case when old."GitHub" is distinct from new."GitHub" then 'GitHub' end
      ], null);
      -- UPDATE OF fires when a column is set, even to the same value.
      if cardinality(changed) = 0 then
        return null;
      end if;
      -- The old value of each changed identifier, to remove the old account.
      if 'TBC Email' = any(changed) then former_tbc_email := left(old."TBC Email"::text, 320); end if;
      if 'University Email' = any(changed) then former_university_email := left(old."University Email"::text, 320); end if;
      if 'GitHub' = any(changed) then former_github := left(old."GitHub"::text, 320); end if;
    elsif tg_op = 'DELETE' then
      member := old.id;
      change_kind := 'delete';
      changed := '{}';
      former_tbc_email := left(old."TBC Email"::text, 320);
      former_university_email := left(old."University Email"::text, 320);
      former_github := left(old."GitHub"::text, 320);
    else
      return null;
    end if;

    insert into public.access_provisioning_member_events as pending (
      member_id, kind, changed_columns,
      old_status, new_status, old_role, new_role, old_department, new_department,
      snapshot_tbc_email, snapshot_university_email, snapshot_github
    ) values (
      member, change_kind, changed,
      case when tg_op <> 'INSERT' then left(old."Status"::text, 200) end,
      case when tg_op <> 'DELETE' then left(new."Status"::text, 200) end,
      case when tg_op <> 'INSERT' then left(old."Role"::text, 200) end,
      case when tg_op <> 'DELETE' then left(new."Role"::text, 200) end,
      case when tg_op <> 'INSERT' then left(old."Department"::text, 200) end,
      case when tg_op <> 'DELETE' then left(new."Department"::text, 200) end,
      former_tbc_email,
      former_university_email,
      former_github
    )
    on conflict (member_id) where processed_at is null do update set
      kind = case
        when excluded.kind = 'delete' then 'delete'
        when pending.kind in ('insert', 'delete') then 'insert'
        else 'update'
      end,
      changed_columns = array(
        select distinct merged from unnest(pending.changed_columns || excluded.changed_columns) as merged order by merged
      ),
      -- old_* keep the values from before the first pending change.
      new_status = excluded.new_status,
      new_role = excluded.new_role,
      new_department = excluded.new_department,
      -- The identifier before the FIRST pending change: kept once the column has changed.
      -- A new member had none; if they are deleted, their last identifiers are used.
      snapshot_tbc_email = case
        when pending.kind = 'insert' then case when excluded.kind = 'delete' then excluded.snapshot_tbc_email end
        when 'TBC Email' = any(pending.changed_columns) then pending.snapshot_tbc_email
        else excluded.snapshot_tbc_email
      end,
      snapshot_university_email = case
        when pending.kind = 'insert' then case when excluded.kind = 'delete' then excluded.snapshot_university_email end
        when 'University Email' = any(pending.changed_columns) then pending.snapshot_university_email
        else excluded.snapshot_university_email
      end,
      snapshot_github = case
        when pending.kind = 'insert' then case when excluded.kind = 'delete' then excluded.snapshot_github end
        when 'GitHub' = any(pending.changed_columns) then pending.snapshot_github
        else excluded.snapshot_github
      end,
      changed_at = excluded.changed_at,
      change_count = pending.change_count + 1;
  exception when others then
    raise warning 'access provisioning queue: member change not queued (%): %', sqlstate, sqlerrm;
  end;
  return null;
end;
$$;

revoke all on function public.queue_access_provisioning_member_event() from public, anon, authenticated, service_role;

-- The one change to an existing object.
create or replace trigger access_provisioning_member_events_queue
  after insert or delete or update of "Status", "Role", "Department", "TBC Email", "University Email", "GitHub"
  on public.members_main
  for each row
  execute function public.queue_access_provisioning_member_event();

commit;
