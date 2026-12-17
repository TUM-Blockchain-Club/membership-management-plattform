-- Access Provisioning run log (Step 4): planned platform changes, their approval
-- and their result. Targets the MAIN membership database. Apply after
-- `supabase/access_provisioning_rules.sql`, which defines
-- `public.can_manage_access_provisioning()`.
--
-- Additive only: it creates two tables, their indexes and their read policies, and
-- changes nothing that already exists. It is safe to apply again.
--
-- Members never write here. The server writes with the service role after its own
-- Platform Access check, the same pattern as the event-approval routes. Platform
-- Access managers may read. The service role gets no DELETE: runs and actions are
-- cancelled, never removed.
--
-- No raw API responses, tokens or secrets are stored: a failed action keeps only a
-- short `error_code`.
--
-- Member ids are plain bigints without a foreign key to `members_main`, so this file
-- takes no lock on that table and adds no trigger to it. A run log must also outlive
-- a deleted member.

begin;

do $$
begin
  if to_regprocedure('public.can_manage_access_provisioning()') is null then
    raise exception 'Apply supabase/access_provisioning_rules.sql first: public.can_manage_access_provisioning() is missing.';
  end if;
end
$$;

create table if not exists public.access_provisioning_runs (
  id uuid primary key default gen_random_uuid(),
  trigger text not null check (trigger in ('manual', 'joiner', 'lifecycle')),
  started_by bigint,
  platform_ids text[] not null check (
    cardinality(platform_ids) between 1 and 32
    and array_to_string(platform_ids, ',') ~ '^[a-z0-9][a-z0-9-]{1,63}(,[a-z0-9][a-z0-9-]{1,63})*$'
  ),
  status text not null default 'planned'
    check (status in ('planned', 'executing', 'finished', 'cancelled')),
  action_count integer not null default 0 check (action_count >= 0),
  auto_count integer not null default 0 check (auto_count >= 0),
  approval_count integer not null default 0 check (approval_count >= 0),
  manual_count integer not null default 0 check (manual_count >= 0),
  succeeded_count integer not null default 0 check (succeeded_count >= 0),
  failed_count integer not null default 0 check (failed_count >= 0),
  skipped_count integer not null default 0 check (skipped_count >= 0),
  created_at timestamptz not null default now(),
  started_at timestamptz,
  finished_at timestamptz,
  cancelled_at timestamptz,
  cancelled_by bigint,
  updated_at timestamptz not null default now(),
  constraint access_provisioning_runs_finished_time check (status <> 'finished' or finished_at is not null),
  constraint access_provisioning_runs_cancelled_time check (status <> 'cancelled' or cancelled_at is not null)
);

create table if not exists public.access_provisioning_actions (
  id uuid primary key default gen_random_uuid(),
  run_id uuid not null references public.access_provisioning_runs(id) on delete cascade,
  -- Null for a platform account that belongs to no member.
  member_id bigint,
  platform_id text not null check (platform_id ~ '^[a-z0-9][a-z0-9-]{1,63}$'),
  action text not null check (action in ('grant', 'revoke', 'update')),
  -- The role to grant or update to; for a revoke, the role being removed.
  role text check (char_length(role) <= 64),
  -- For an update, the role before the change.
  previous_role text check (char_length(previous_role) <= 64),
  -- The platform identifier the change applies to (club email, university email or GitHub username).
  identifier text not null check (btrim(identifier) <> '' and char_length(identifier) <= 320),
  classification text not null check (classification in ('auto', 'approval', 'manual')),
  -- Why an action needs approval or is manual, e.g. {revoke,privileged_role}.
  classification_reasons text[] not null default '{}' check (
    array_to_string(classification_reasons, ',') ~ '^([a-z_]{1,40}(,[a-z_]{1,40})*)?$'
  ),
  status text not null check (status in (
    'pending_approval', 'approved', 'rejected', 'executing', 'succeeded',
    'failed', 'skipped', 'open', 'done', 'cancelled'
  )),
  reason text check (char_length(reason) <= 500),
  decided_by bigint,
  decided_at timestamptz,
  executed_by bigint,
  executed_at timestamptz,
  -- A short code only, never an API response.
  error_code text check (error_code ~ '^[a-z0-9_]{1,64}$'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists access_provisioning_runs_status_idx
  on public.access_provisioning_runs (status);

create index if not exists access_provisioning_runs_created_idx
  on public.access_provisioning_runs (created_at desc);

create index if not exists access_provisioning_actions_status_idx
  on public.access_provisioning_actions (status);

create index if not exists access_provisioning_actions_platform_member_idx
  on public.access_provisioning_actions (platform_id, member_id);

create index if not exists access_provisioning_actions_run_idx
  on public.access_provisioning_actions (run_id);

-- One unfinished action per change: planning again while an earlier plan still
-- waits cannot queue the same change twice.
create unique index if not exists access_provisioning_actions_one_open_idx
  on public.access_provisioning_actions (platform_id, action, lower(identifier))
  where status in ('pending_approval', 'approved', 'executing', 'open');

alter table public.access_provisioning_runs enable row level security;
alter table public.access_provisioning_actions enable row level security;

do $$
begin
  if not exists (
    select 1 from pg_policies
    where schemaname = 'public'
      and tablename = 'access_provisioning_runs'
      and policyname = 'provisioning managers read runs'
  ) then
    create policy "provisioning managers read runs"
      on public.access_provisioning_runs
      for select
      to authenticated
      using (public.can_manage_access_provisioning());
  end if;

  if not exists (
    select 1 from pg_policies
    where schemaname = 'public'
      and tablename = 'access_provisioning_actions'
      and policyname = 'provisioning managers read actions'
  ) then
    create policy "provisioning managers read actions"
      on public.access_provisioning_actions
      for select
      to authenticated
      using (public.can_manage_access_provisioning());
  end if;
end
$$;

-- No write policy for members. The service role bypasses RLS but still needs
-- table privileges, and it gets no DELETE.
revoke all on
  public.access_provisioning_runs,
  public.access_provisioning_actions
from public, anon, authenticated, service_role;

grant select on
  public.access_provisioning_runs,
  public.access_provisioning_actions
to authenticated;

grant select, insert, update on
  public.access_provisioning_runs,
  public.access_provisioning_actions
to service_role;

commit;
