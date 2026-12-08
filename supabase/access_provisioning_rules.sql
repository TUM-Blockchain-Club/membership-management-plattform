-- Central Access Provisioning Engine: Supabase-backed rules, explicit per-member
-- grants, and append-only rule/grant audit log.
--
-- Targets the MAIN membership Supabase database (where `public.members_main` and
-- `public.current_member_id()` live). Apply after `supabase/admin_access.sql` and
-- `supabase/members_github_username.sql`.
--
-- Secret values do NOT live in this database; they remain isolated in the dedicated
-- Access Provisioning Vault project (`supabase/access_provisioning_secrets.sql`).

begin;

create table if not exists public.access_provisioning_rules (
  id uuid primary key default gen_random_uuid(),
  platform_id text not null check (platform_id ~ '^[a-z0-9][a-z0-9-]{1,63}$'),
  subject_type text not null check (subject_type in ('default', 'governance_role', 'department', 'explicit_grant')),
  subject_value text not null check (btrim(subject_value) <> ''),
  target_role text,
  metadata jsonb not null default '{}'::jsonb check (jsonb_typeof(metadata) = 'object'),
  enabled boolean not null default true,
  version integer not null default 1 check (version >= 1),
  updated_by bigint references public.members_main(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint access_provisioning_rules_platform_subject_unique unique (platform_id, subject_type, subject_value)
);

create index if not exists access_provisioning_rules_platform_enabled_idx
  on public.access_provisioning_rules (platform_id, enabled);

create table if not exists public.access_provisioning_grants (
  id uuid primary key default gen_random_uuid(),
  member_id bigint not null references public.members_main(id) on delete cascade,
  platform_id text not null check (platform_id ~ '^[a-z0-9][a-z0-9-]{1,63}$'),
  role text,
  metadata jsonb not null default '{}'::jsonb check (jsonb_typeof(metadata) = 'object'),
  active boolean not null default true,
  expires_at timestamptz,
  granted_by bigint references public.members_main(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint access_provisioning_grants_member_platform_unique unique (member_id, platform_id)
);

create index if not exists access_provisioning_grants_platform_active_idx
  on public.access_provisioning_grants (platform_id, active);

create index if not exists access_provisioning_grants_member_active_idx
  on public.access_provisioning_grants (member_id, active);

create table if not exists public.access_provisioning_rule_audit (
  id bigint generated always as identity primary key,
  entity_type text not null check (entity_type in ('rule', 'grant')),
  entity_id uuid not null,
  platform_id text not null,
  action text not null check (action in ('created', 'updated', 'disabled', 'revoked', 'seeded')),
  before_state jsonb,
  after_state jsonb,
  actor_member_id bigint,
  actor_user_id uuid,
  created_at timestamptz not null default clock_timestamp()
);

create index if not exists access_provisioning_rule_audit_created_idx
  on public.access_provisioning_rule_audit (created_at desc);

create index if not exists access_provisioning_rule_audit_platform_created_idx
  on public.access_provisioning_rule_audit (platform_id, created_at desc);

create index if not exists access_provisioning_rule_audit_entity_idx
  on public.access_provisioning_rule_audit (entity_type, entity_id, created_at desc);

-- Active Head of IT, President, or Vice President in public.members_main.
create or replace function public.can_manage_access_provisioning()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select auth.uid() is not null and exists (
    select 1
    from public.members_main m
    where lower(m."TBC Email") = lower(auth.jwt() ->> 'email')
      and lower(btrim(coalesce(m."Status", ''))) like 'active%'
      and (
        lower(
          btrim(coalesce(m."Role", '')) || ' ' || btrim(coalesce(m."Project/Task", ''))
        ) ~ '\m(vice[[:space:]-]*president|president|vp|head[[:space:]]+of[[:space:]]+it([[:space:]]*(&|and)[[:space:]]*dev(elopment)?)?)\M'
        or (
          lower(btrim(coalesce(m."Role", ''))) = 'board member'
          and lower(btrim(coalesce(m."Department", ''))) in (
            'it',
            'it&dev',
            'it & dev',
            'it & development',
            'it and development'
          )
        )
        or (
          lower(btrim(coalesce(m."Project/Task", ''))) ~ '\mhead\M'
          and lower(btrim(coalesce(m."Department", ''))) in (
            'it',
            'it&dev',
            'it & dev',
            'it & development',
            'it and development'
          )
        )
      )
  )
$$;

revoke all on function public.can_manage_access_provisioning() from public, anon;
grant execute on function public.can_manage_access_provisioning() to authenticated, service_role;

alter table public.access_provisioning_rules enable row level security;
alter table public.access_provisioning_grants enable row level security;
alter table public.access_provisioning_rule_audit enable row level security;

drop policy if exists "provisioning managers read rules" on public.access_provisioning_rules;
create policy "provisioning managers read rules"
  on public.access_provisioning_rules
  for select
  to authenticated
  using (public.can_manage_access_provisioning());

drop policy if exists "provisioning managers or own grants" on public.access_provisioning_grants;
create policy "provisioning managers or own grants"
  on public.access_provisioning_grants
  for select
  to authenticated
  using (
    public.can_manage_access_provisioning()
    or member_id = public.current_member_id()
  );

drop policy if exists "provisioning managers read rule audit" on public.access_provisioning_rule_audit;
create policy "provisioning managers read rule audit"
  on public.access_provisioning_rule_audit
  for select
  to authenticated
  using (public.can_manage_access_provisioning());

revoke all on
  public.access_provisioning_rules,
  public.access_provisioning_grants,
  public.access_provisioning_rule_audit
from public, anon, authenticated, service_role;

grant select on
  public.access_provisioning_rules,
  public.access_provisioning_grants,
  public.access_provisioning_rule_audit
to authenticated, service_role;

create or replace function public.upsert_access_provisioning_rule(
  p_platform_id text,
  p_subject_type text,
  p_subject_value text,
  p_target_role text default null,
  p_metadata jsonb default '{}'::jsonb,
  p_enabled boolean default true
)
returns public.access_provisioning_rules
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor_id bigint;
  normalized_platform text;
  normalized_subject_value text;
  normalized_target_role text;
  normalized_metadata jsonb;
  existing_row public.access_provisioning_rules;
  result_row public.access_provisioning_rules;
  audit_action text;
begin
  if auth.uid() is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;

  if not public.can_manage_access_provisioning() then
    raise exception 'Only active Head of IT, President, or Vice President can manage access provisioning rules'
      using errcode = '42501';
  end if;

  select m.id
  into actor_id
  from public.members_main m
  where lower(m."TBC Email") = lower(auth.jwt() ->> 'email')
  limit 1;

  normalized_platform := lower(btrim(coalesce(p_platform_id, '')));
  if normalized_platform !~ '^[a-z0-9][a-z0-9-]{1,63}$' then
    raise exception 'Invalid platform_id "%"', coalesce(p_platform_id, '')
      using errcode = '22023';
  end if;

  if p_subject_type is null or p_subject_type not in ('default', 'governance_role', 'department', 'explicit_grant') then
    raise exception 'Invalid subject_type "%"', coalesce(p_subject_type, '')
      using errcode = '22023';
  end if;

  normalized_subject_value := btrim(coalesce(p_subject_value, ''));
  if normalized_subject_value = '' then
    raise exception 'subject_value must be non-empty' using errcode = '22023';
  end if;

  if p_enabled is null then
    raise exception 'enabled must not be null' using errcode = '22023';
  end if;

  normalized_metadata := coalesce(p_metadata, '{}'::jsonb);
  if jsonb_typeof(normalized_metadata) <> 'object' then
    raise exception 'metadata must be a JSON object' using errcode = '22023';
  end if;

  normalized_target_role := nullif(btrim(coalesce(p_target_role, '')), '');

  select *
  into existing_row
  from public.access_provisioning_rules r
  where r.platform_id = normalized_platform
    and r.subject_type = p_subject_type
    and r.subject_value = normalized_subject_value
  for update;

  if existing_row.id is null then
    insert into public.access_provisioning_rules (
      platform_id,
      subject_type,
      subject_value,
      target_role,
      metadata,
      enabled,
      version,
      updated_by
    )
    values (
      normalized_platform,
      p_subject_type,
      normalized_subject_value,
      normalized_target_role,
      normalized_metadata,
      p_enabled,
      1,
      actor_id
    )
    returning * into result_row;

    audit_action := case when p_enabled then 'created' else 'disabled' end;

    insert into public.access_provisioning_rule_audit (
      entity_type,
      entity_id,
      platform_id,
      action,
      before_state,
      after_state,
      actor_member_id,
      actor_user_id
    )
    values (
      'rule',
      result_row.id,
      result_row.platform_id,
      audit_action,
      null,
      to_jsonb(result_row),
      actor_id,
      auth.uid()
    );
  else
    update public.access_provisioning_rules r
    set
      target_role = normalized_target_role,
      metadata = normalized_metadata,
      enabled = p_enabled,
      version = existing_row.version + 1,
      updated_by = actor_id,
      updated_at = now()
    where r.id = existing_row.id
    returning * into result_row;

    audit_action := case
      when existing_row.enabled and not p_enabled then 'disabled'
      else 'updated'
    end;

    insert into public.access_provisioning_rule_audit (
      entity_type,
      entity_id,
      platform_id,
      action,
      before_state,
      after_state,
      actor_member_id,
      actor_user_id
    )
    values (
      'rule',
      result_row.id,
      result_row.platform_id,
      audit_action,
      to_jsonb(existing_row),
      to_jsonb(result_row),
      actor_id,
      auth.uid()
    );
  end if;

  return result_row;
end;
$$;

revoke all on function public.upsert_access_provisioning_rule(text, text, text, text, jsonb, boolean)
  from public, anon, service_role;
grant execute on function public.upsert_access_provisioning_rule(text, text, text, text, jsonb, boolean)
  to authenticated;

create or replace function public.set_access_provisioning_grant(
  p_member_id bigint,
  p_platform_id text,
  p_active boolean default true,
  p_role text default null,
  p_metadata jsonb default '{}'::jsonb,
  p_expires_at timestamptz default null
)
returns public.access_provisioning_grants
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor_id bigint;
  target_member public.members_main;
  normalized_platform text;
  normalized_role text;
  normalized_metadata jsonb;
  existing_row public.access_provisioning_grants;
  result_row public.access_provisioning_grants;
  audit_action text;
begin
  if auth.uid() is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;

  if not public.can_manage_access_provisioning() then
    raise exception 'Only active Head of IT, President, or Vice President can manage access provisioning grants'
      using errcode = '42501';
  end if;

  select m.id
  into actor_id
  from public.members_main m
  where lower(m."TBC Email") = lower(auth.jwt() ->> 'email')
  limit 1;

  if p_member_id is null or p_active is null then
    raise exception 'member_id and active are required' using errcode = '22023';
  end if;

  normalized_platform := lower(btrim(coalesce(p_platform_id, '')));
  if normalized_platform !~ '^[a-z0-9][a-z0-9-]{1,63}$' then
    raise exception 'Invalid platform_id "%"', coalesce(p_platform_id, '')
      using errcode = '22023';
  end if;

  normalized_metadata := coalesce(p_metadata, '{}'::jsonb);
  if jsonb_typeof(normalized_metadata) <> 'object' then
    raise exception 'metadata must be a JSON object' using errcode = '22023';
  end if;

  select *
  into target_member
  from public.members_main m
  where m.id = p_member_id
  for share;

  if target_member.id is null then
    raise exception 'Member % not found', p_member_id using errcode = '22023';
  end if;

  if p_active and lower(btrim(coalesce(target_member."Status", ''))) not like 'active%' then
    raise exception 'Only active members can receive active access provisioning grants'
      using errcode = '22023';
  end if;

  normalized_role := nullif(btrim(coalesce(p_role, '')), '');

  select *
  into existing_row
  from public.access_provisioning_grants g
  where g.member_id = p_member_id
    and g.platform_id = normalized_platform
  for update;

  if existing_row.id is null then
    insert into public.access_provisioning_grants (
      member_id,
      platform_id,
      role,
      metadata,
      active,
      expires_at,
      granted_by
    )
    values (
      p_member_id,
      normalized_platform,
      normalized_role,
      normalized_metadata,
      p_active,
      p_expires_at,
      actor_id
    )
    returning * into result_row;

    audit_action := case when p_active then 'created' else 'revoked' end;

    insert into public.access_provisioning_rule_audit (
      entity_type,
      entity_id,
      platform_id,
      action,
      before_state,
      after_state,
      actor_member_id,
      actor_user_id
    )
    values (
      'grant',
      result_row.id,
      result_row.platform_id,
      audit_action,
      null,
      to_jsonb(result_row),
      actor_id,
      auth.uid()
    );
  else
    update public.access_provisioning_grants g
    set
      role = normalized_role,
      metadata = normalized_metadata,
      active = p_active,
      expires_at = p_expires_at,
      granted_by = actor_id,
      updated_at = now()
    where g.id = existing_row.id
    returning * into result_row;

    audit_action := case
      when existing_row.active and not p_active then 'revoked'
      else 'updated'
    end;

    insert into public.access_provisioning_rule_audit (
      entity_type,
      entity_id,
      platform_id,
      action,
      before_state,
      after_state,
      actor_member_id,
      actor_user_id
    )
    values (
      'grant',
      result_row.id,
      result_row.platform_id,
      audit_action,
      to_jsonb(existing_row),
      to_jsonb(result_row),
      actor_id,
      auth.uid()
    );
  end if;

  return result_row;
end;
$$;

revoke all on function public.set_access_provisioning_grant(bigint, text, boolean, text, jsonb, timestamptz)
  from public, anon, service_role;
grant execute on function public.set_access_provisioning_grant(bigint, text, boolean, text, jsonb, timestamptz)
  to authenticated;

-- Idempotent seed of TBC's baseline access rules across all 7 managed platforms.
-- Reapplying this migration never overwrites rules customized after initial seeding.
with seeded as (
  insert into public.access_provisioning_rules (
    platform_id,
    subject_type,
    subject_value,
    target_role,
    metadata
  )
  values
    -- GitHub Organization (TUM-Blockchain-Club): default none, leadership admin,
    -- explicit grants receive member + `members` team (no automatic Central Brain repos).
    ('github', 'default', '*', null, '{"basePermission":"none"}'::jsonb),
    ('github', 'governance_role', 'head_of_it', 'admin', '{}'::jsonb),
    ('github', 'governance_role', 'president', 'admin', '{}'::jsonb),
    ('github', 'governance_role', 'vice_president', 'admin', '{}'::jsonb),
    ('github', 'explicit_grant', '*', 'member', '{"teams":["members"]}'::jsonb),

    -- Vercel (1 Pro seat `it@tum-blockchain.com`, backed by Vaultwarden Vercel collection).
    ('vercel', 'default', '*', null, '{"backedBy":"vaultwarden","collection":"vercel"}'::jsonb),
    ('vercel', 'governance_role', 'head_of_it', 'vaultwarden_collection_member', '{"backedBy":"vaultwarden","collection":"vercel"}'::jsonb),
    ('vercel', 'governance_role', 'president', 'vaultwarden_collection_member', '{"backedBy":"vaultwarden","collection":"vercel"}'::jsonb),
    ('vercel', 'governance_role', 'vice_president', 'vaultwarden_collection_member', '{"backedBy":"vaultwarden","collection":"vercel"}'::jsonb),
    ('vercel', 'explicit_grant', '*', 'vaultwarden_collection_member', '{"backedBy":"vaultwarden","collection":"vercel"}'::jsonb),

    -- Vaultwarden (Role-Scoped Collections).
    ('vaultwarden', 'default', '*', null, '{}'::jsonb),
    ('vaultwarden', 'governance_role', 'head_of_it', 'admin', '{}'::jsonb),
    ('vaultwarden', 'governance_role', 'president', 'admin', '{}'::jsonb),
    ('vaultwarden', 'governance_role', 'vice_president', 'admin', '{}'::jsonb),
    ('vaultwarden', 'explicit_grant', '*', 'user', '{"collections":[]}'::jsonb),

    -- Supabase Organization (`it@tum-blockchain.com` Owner, unlimited members).
    ('supabase', 'default', '*', null, '{}'::jsonb),
    ('supabase', 'governance_role', 'head_of_it', 'Administrator', '{}'::jsonb),
    ('supabase', 'governance_role', 'president', 'Administrator', '{}'::jsonb),
    ('supabase', 'governance_role', 'vice_president', 'Administrator', '{}'::jsonb),
    ('supabase', 'explicit_grant', '*', 'Developer', '{}'::jsonb),

    -- Strapi Admin Panel (flat full-content access, no per-collection segmentation).
    ('strapi', 'default', '*', null, '{"accessScope":"all_content"}'::jsonb),
    ('strapi', 'governance_role', 'head_of_it', 'Super Admin', '{"accessScope":"all_content"}'::jsonb),
    ('strapi', 'governance_role', 'president', 'Super Admin', '{"accessScope":"all_content"}'::jsonb),
    ('strapi', 'governance_role', 'vice_president', 'Super Admin', '{"accessScope":"all_content"}'::jsonb),
    ('strapi', 'explicit_grant', '*', 'Editor', '{"accessScope":"all_content"}'::jsonb),

    -- Mailgun (EU Account Users): ONLY Head of IT receives automatic default access;
    -- President & VP can grant access to others and receive access only if explicitly granted.
    ('mailgun', 'default', '*', null, '{}'::jsonb),
    ('mailgun', 'governance_role', 'head_of_it', 'admin', '{}'::jsonb),
    ('mailgun', 'governance_role', 'president', null, '{"canGrantOthers":true}'::jsonb),
    ('mailgun', 'governance_role', 'vice_president', null, '{"canGrantOthers":true}'::jsonb),
    ('mailgun', 'explicit_grant', '*', 'developer', '{}'::jsonb),

    -- Plausible Analytics (Self-Hosted CE).
    ('plausible', 'default', '*', null, '{}'::jsonb),
    ('plausible', 'governance_role', 'head_of_it', 'admin', '{}'::jsonb),
    ('plausible', 'governance_role', 'president', 'admin', '{}'::jsonb),
    ('plausible', 'governance_role', 'vice_president', 'admin', '{}'::jsonb),
    ('plausible', 'explicit_grant', '*', 'viewer', '{}'::jsonb),

    -- Google Workspace (Groups, Shared Drives & Calendars):
    -- Everyone keeps their email account for now (preserveUserAccounts: true).
    -- Every active member belongs to members@tum-blockchain.com (Shared Drives & Calendars);
    -- only active department members & department advisors belong to department groups;
    -- Board/Leadership also belong to board@tum-blockchain.com.
    ('google-workspace', 'default', '*', 'MEMBER', '{"groups":["members@tum-blockchain.com"],"preserveUserAccounts":true}'::jsonb),
    ('google-workspace', 'governance_role', 'head_of_it', 'MEMBER', '{"groups":["members@tum-blockchain.com","board@tum-blockchain.com"],"preserveUserAccounts":true}'::jsonb),
    ('google-workspace', 'governance_role', 'president', 'MEMBER', '{"groups":["members@tum-blockchain.com","board@tum-blockchain.com"],"preserveUserAccounts":true}'::jsonb),
    ('google-workspace', 'governance_role', 'vice_president', 'MEMBER', '{"groups":["members@tum-blockchain.com","board@tum-blockchain.com"],"preserveUserAccounts":true}'::jsonb),
    ('google-workspace', 'governance_role', 'board_member', 'MEMBER', '{"groups":["members@tum-blockchain.com","board@tum-blockchain.com"],"preserveUserAccounts":true}'::jsonb),
    ('google-workspace', 'department', 'IT & Development', 'MEMBER', '{"groups":["it@tum-blockchain.com"],"allowAdvisors":true,"preserveUserAccounts":true}'::jsonb),
    ('google-workspace', 'department', 'IT&Dev', 'MEMBER', '{"groups":["it@tum-blockchain.com"],"allowAdvisors":true,"preserveUserAccounts":true}'::jsonb),
    ('google-workspace', 'department', 'Marketing', 'MEMBER', '{"groups":["marketing@tum-blockchain.com"],"allowAdvisors":true,"preserveUserAccounts":true}'::jsonb),
    ('google-workspace', 'department', 'Industry', 'MEMBER', '{"groups":["industry@tum-blockchain.com"],"allowAdvisors":true,"preserveUserAccounts":true}'::jsonb),
    ('google-workspace', 'department', 'Legal & Finance', 'MEMBER', '{"groups":["legalfinance@tum-blockchain.com"],"allowAdvisors":true,"preserveUserAccounts":true}'::jsonb),
    ('google-workspace', 'department', 'External Relations', 'MEMBER', '{"groups":["relations@tum-blockchain.com"],"allowAdvisors":true,"preserveUserAccounts":true}'::jsonb),
    ('google-workspace', 'department', 'Research', 'MEMBER', '{"groups":["research@tum-blockchain.com"],"allowAdvisors":true,"preserveUserAccounts":true}'::jsonb),
    ('google-workspace', 'department', 'Web3 Talents', 'MEMBER', '{"groups":["web3talents@tum-blockchain.com"],"allowAdvisors":true,"preserveUserAccounts":true}'::jsonb),
    ('google-workspace', 'explicit_grant', '*', 'MEMBER', '{"preserveUserAccounts":true}'::jsonb),

    -- Notion Workspaces: Board members get the Board group (all access);
    -- every other active member and advisor gets individual teamspaces.
    ('notion', 'default', '*', 'teamspace_member', '{"allowAdvisors":true}'::jsonb),
    ('notion', 'governance_role', 'head_of_it', 'board_group', '{}'::jsonb),
    ('notion', 'governance_role', 'president', 'board_group', '{}'::jsonb),
    ('notion', 'governance_role', 'vice_president', 'board_group', '{}'::jsonb),
    ('notion', 'governance_role', 'board_member', 'board_group', '{}'::jsonb),
    ('notion', 'explicit_grant', '*', 'teamspace_member', '{"teamspaces":[]}'::jsonb),

    -- Tally (Forms & Workspaces): every active member and advisor.
    ('tally', 'default', '*', 'member', '{"allowAdvisors":true}'::jsonb),
    ('tally', 'governance_role', 'head_of_it', 'admin', '{}'::jsonb),
    ('tally', 'governance_role', 'president', 'admin', '{}'::jsonb),
    ('tally', 'governance_role', 'vice_president', 'admin', '{}'::jsonb),
    ('tally', 'explicit_grant', '*', 'member', '{}'::jsonb),

    -- WhatsApp Community & Groups: default none (editable in DB if auto-including active members later).
    ('whatsapp', 'default', '*', null, '{}'::jsonb),
    ('whatsapp', 'governance_role', 'head_of_it', 'admin', '{}'::jsonb),
    ('whatsapp', 'governance_role', 'president', 'admin', '{}'::jsonb),
    ('whatsapp', 'governance_role', 'vice_president', 'admin', '{}'::jsonb),
    ('whatsapp', 'explicit_grant', '*', 'community_member', '{}'::jsonb),

    -- Ghost Blog (blog.tum-blockchain.com): opt-in only.
    ('ghost', 'default', '*', null, '{}'::jsonb),
    ('ghost', 'governance_role', 'head_of_it', 'admin', '{}'::jsonb),
    ('ghost', 'governance_role', 'president', 'admin', '{}'::jsonb),
    ('ghost', 'governance_role', 'vice_president', 'admin', '{}'::jsonb),
    ('ghost', 'explicit_grant', '*', 'author', '{}'::jsonb)
  on conflict (platform_id, subject_type, subject_value) do nothing
  returning *
)
insert into public.access_provisioning_rule_audit (
  entity_type,
  entity_id,
  platform_id,
  action,
  before_state,
  after_state,
  actor_member_id,
  actor_user_id
)
select
  'rule',
  s.id,
  s.platform_id,
  'seeded',
  null,
  to_jsonb(s),
  null,
  null
from seeded s;

commit;
