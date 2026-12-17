-- Member picture wall: one row per automatic "same wall for everyone" run on a profile picture.
--
-- When a picture is saved, `/api/member-pictures/wall` claims a job here, runs the image pipeline in the
-- background, and swaps `members_main."Picture"` to the processed file only if the picture is unchanged.
-- The table is the audit trail (what was changed, what it cost) and the rate limit (per member and per day).
--
-- Server-only: RLS is enabled without policies and anon/authenticated have no grants. Safe to re-run.

begin;

create extension if not exists pgcrypto;

create table if not exists public.member_picture_jobs (
  id uuid primary key default gen_random_uuid(),
  member_id bigint not null references public.members_main(id) on delete cascade,
  status text not null check (status in ('processing', 'done', 'skipped', 'rejected', 'failed')),
  reason text,
  source_url text,
  source_sha256 text,
  result_url text,
  result_sha256 text,
  metrics jsonb,
  cost_usd numeric(8, 4) not null default 0,
  created_at timestamptz not null default now(),
  finished_at timestamptz
);

-- At most one running job per member.
create unique index if not exists member_picture_jobs_one_running
  on public.member_picture_jobs (member_id) where status = 'processing';
create index if not exists member_picture_jobs_member_created_idx
  on public.member_picture_jobs (member_id, created_at desc);
create index if not exists member_picture_jobs_created_idx
  on public.member_picture_jobs (created_at desc);
create index if not exists member_picture_jobs_result_sha_idx
  on public.member_picture_jobs (member_id, result_sha256) where result_sha256 is not null;

alter table public.member_picture_jobs enable row level security;
revoke all on public.member_picture_jobs from public, anon, authenticated;
grant select, insert, update, delete on public.member_picture_jobs to service_role;

commit;
