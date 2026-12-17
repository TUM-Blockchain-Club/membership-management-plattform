-- Main membership database. Apply after access_provisioning_rules.sql and
-- access_provisioning_runs.sql. Idempotent.
--
-- Rule hierarchy for the Rules tab (see docs/architecture/access-rulebook-editor.md):
--   member → personal grant → board seat → Board → department → status.
-- 1. Adds two rule subjects: `status` (one row per non-Active "Status" value; Active
--    members keep the `default` `*` rule) and `member` (one member, by members_main.id).
-- 2. Replaces "Include advisors" (`metadata.allowAdvisors`) with explicit rules, so no
--    advisor's planned access changes:
--    - a default rule that included advisors becomes an Advisor status rule;
--    - a department rule that included advisors becomes a member rule for each advisor
--      in that department, which adds the department's lists on top of the Advisor rule.
--    The flag is then removed from every rule. Every change is versioned and audited.
-- 3. Mailgun rules may assign only `basic` or `admin`; any other role becomes `basic`.
--    Tally has no admin level the club can give (the workspace is not the club's), so a
--    Tally `admin` rule becomes `member`.
-- 4. Lists the Google groups, GitHub teams and other resources rules can pick from
--    (access_provisioning_resources), and who was in each when it was last read
--    (access_provisioning_resource_memberships). Only the server writes them.

begin;

alter table public.access_provisioning_rules
  drop constraint if exists access_provisioning_rules_subject_type_check;
alter table public.access_provisioning_rules
  add constraint access_provisioning_rules_subject_type_check
  check (subject_type in ('default', 'governance_role', 'department', 'explicit_grant', 'status', 'member'));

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

  if p_subject_type is null
    or p_subject_type not in ('default', 'governance_role', 'department', 'explicit_grant', 'status', 'member') then
    raise exception 'Invalid subject_type "%"', coalesce(p_subject_type, '')
      using errcode = '22023';
  end if;

  normalized_subject_value := btrim(coalesce(p_subject_value, ''));
  if normalized_subject_value = '' then
    raise exception 'subject_value must be non-empty' using errcode = '22023';
  end if;

  -- Status rules name one of the members_main "Status" values, spelled as the rulebook spells them.
  if p_subject_type = 'status'
    and normalized_subject_value not in ('Passive', 'Honorary', 'Alumni', 'Advisor', 'Left', 'Kicked out') then
    raise exception 'Invalid status "%"', normalized_subject_value using errcode = '22023';
  end if;

  -- Member rules name an existing members_main.id.
  if p_subject_type = 'member' and (
    normalized_subject_value !~ '^[0-9]{1,18}$'
    or not exists (select 1 from public.members_main m where m.id = normalized_subject_value::bigint)
  ) then
    raise exception 'Unknown member "%"', normalized_subject_value using errcode = '22023';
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

-- 2a. Advisor status rules from default rules that included advisors.
with seeded as (
  insert into public.access_provisioning_rules (platform_id, subject_type, subject_value, target_role, metadata)
  select r.platform_id, 'status', 'Advisor', r.target_role, r.metadata - 'allowAdvisors'
  from public.access_provisioning_rules r
  where r.subject_type = 'default'
    and r.subject_value = '*'
    and r.enabled
    and nullif(btrim(coalesce(r.target_role, '')), '') is not null
    and r.metadata ->> 'allowAdvisors' = 'true'
  on conflict (platform_id, subject_type, subject_value) do nothing
  returning *
)
insert into public.access_provisioning_rule_audit (entity_type, entity_id, platform_id, action, before_state, after_state)
select 'rule', s.id, s.platform_id, 'seeded', null, to_jsonb(s) from seeded s;

-- 2b. Member rules for advisors covered by a department rule that included advisors.
-- They give the department rule's role and lists, as "Include advisors" did.
with advisor_departments as (
  select m.id as member_id, lower(btrim(d.part)) as department
  from public.members_main m
  cross join lateral regexp_split_to_table(coalesce(m."Department", ''), '[,;/]') as d(part)
  where lower(btrim(coalesce(m."Status", ''))) like '%advisor%'
     or lower(btrim(coalesce(m."Status", ''))) like '%advisory%'
),
matches as (
  select a.member_id, r.platform_id, r.target_role, r.metadata
  from advisor_departments a
  join public.access_provisioning_rules r
    on r.subject_type = 'department'
   and lower(btrim(r.subject_value)) = a.department
   and r.enabled
   and nullif(btrim(coalesce(r.target_role, '')), '') is not null
   and r.metadata ->> 'allowAdvisors' = 'true'
),
lists as (
  select
    member_id,
    platform_id,
    (select min(btrim(x.target_role)) from matches x
     where x.member_id = g.member_id and x.platform_id = g.platform_id) as target_role,
    jsonb_strip_nulls(jsonb_build_object(
      'groups', (select jsonb_agg(distinct v) from matches x, jsonb_array_elements_text(coalesce(x.metadata -> 'groups', '[]')) v
                 where x.member_id = g.member_id and x.platform_id = g.platform_id),
      'teams', (select jsonb_agg(distinct v) from matches x, jsonb_array_elements_text(coalesce(x.metadata -> 'teams', '[]')) v
                where x.member_id = g.member_id and x.platform_id = g.platform_id),
      'collections', (select jsonb_agg(distinct v) from matches x, jsonb_array_elements_text(coalesce(x.metadata -> 'collections', '[]')) v
                      where x.member_id = g.member_id and x.platform_id = g.platform_id),
      'teamspaces', (select jsonb_agg(distinct v) from matches x, jsonb_array_elements_text(coalesce(x.metadata -> 'teamspaces', '[]')) v
                     where x.member_id = g.member_id and x.platform_id = g.platform_id)
    )) as metadata
  from (select distinct member_id, platform_id from matches) g
),
seeded as (
  insert into public.access_provisioning_rules (platform_id, subject_type, subject_value, target_role, metadata)
  select l.platform_id, 'member', l.member_id::text, l.target_role, l.metadata
  from lists l
  on conflict (platform_id, subject_type, subject_value) do nothing
  returning *
)
insert into public.access_provisioning_rule_audit (entity_type, entity_id, platform_id, action, before_state, after_state)
select 'rule', s.id, s.platform_id, 'seeded', null, to_jsonb(s) from seeded s;

-- 2c and 3. Drop the advisors flag, keep Mailgun to basic or admin, and Tally to member.
with before_rules as (
  select *
  from public.access_provisioning_rules r
  where r.metadata ? 'allowAdvisors'
     or (r.platform_id = 'mailgun' and r.target_role is not null and r.target_role not in ('basic', 'admin'))
     or (r.platform_id = 'tally' and r.target_role = 'admin')
  for update
),
updated as (
  update public.access_provisioning_rules r
  set
    metadata = r.metadata - 'allowAdvisors',
    target_role = case
      when r.platform_id = 'mailgun' and r.target_role is not null and r.target_role not in ('basic', 'admin') then 'basic'
      when r.platform_id = 'tally' and r.target_role = 'admin' then 'member'
      else r.target_role
    end,
    version = r.version + 1,
    updated_at = now()
  from before_rules b
  where r.id = b.id
  returning r.*
)
insert into public.access_provisioning_rule_audit (entity_type, entity_id, platform_id, action, before_state, after_state)
select 'rule', u.id, u.platform_id, 'updated', to_jsonb(b), to_jsonb(u)
from updated u
join before_rules b on b.id = u.id;

-- 4. Resources rules can pick from, and their last-read memberships.
create table if not exists public.access_provisioning_resources (
  platform_id text not null check (platform_id ~ '^[a-z0-9][a-z0-9-]{1,63}$'),
  kind text not null check (kind in ('group', 'team', 'collection', 'teamspace')),
  resource_key text not null check (btrim(resource_key) <> ''),
  name text,
  description text,
  member_count integer,
  -- Hidden resources stay listed here but are not offered in the Rules tab.
  hidden boolean not null default false,
  -- Set when a read no longer finds the resource on the platform.
  missing_since timestamptz,
  first_seen_at timestamptz not null default now(),
  last_seen_at timestamptz,
  members_synced_at timestamptz,
  primary key (platform_id, kind, resource_key)
);

create table if not exists public.access_provisioning_resource_memberships (
  platform_id text not null,
  kind text not null,
  resource_key text not null,
  -- Email for Google groups, login for GitHub teams.
  identifier text not null check (btrim(identifier) <> ''),
  member_id bigint references public.members_main(id) on delete set null,
  role text,
  observed_at timestamptz not null default now(),
  primary key (platform_id, kind, resource_key, identifier),
  foreign key (platform_id, kind, resource_key)
    references public.access_provisioning_resources (platform_id, kind, resource_key) on delete cascade
);

create index if not exists access_provisioning_resource_memberships_member_idx
  on public.access_provisioning_resource_memberships (member_id);

-- Which resources exist decides nothing by itself, so a fixed baseline is enough:
-- these Google groups are offered, any other group that exists when the list is first
-- read is hidden, and groups created after that are offered automatically.
create table if not exists public.access_provisioning_resource_settings (
  platform_id text not null,
  kind text not null,
  baseline_read_at timestamptz,
  primary key (platform_id, kind)
);

insert into public.access_provisioning_resources (platform_id, kind, resource_key, hidden)
select 'google-workspace', 'group', g || '@tum-blockchain.com', false
from unnest(array[
  'advisors', 'alumni', 'board', 'speakers', 'sponsors', 'grants', 'relations', 'gcp-admin',
  'hackathon', 'industry', 'it', 'legalfinance', 'info', 'marketing', 'members', 'recruiting',
  'trading', 'conference', 'web3munich', 'web3talents'
]) as g
on conflict (platform_id, kind, resource_key) do nothing;

insert into public.access_provisioning_resource_settings (platform_id, kind)
values ('google-workspace', 'group'), ('github', 'team')
on conflict do nothing;

alter table public.access_provisioning_resources enable row level security;
alter table public.access_provisioning_resource_memberships enable row level security;
alter table public.access_provisioning_resource_settings enable row level security;

drop policy if exists "provisioning managers read resources" on public.access_provisioning_resources;
create policy "provisioning managers read resources"
  on public.access_provisioning_resources for select to authenticated
  using (public.can_manage_access_provisioning());

drop policy if exists "provisioning managers read resource memberships" on public.access_provisioning_resource_memberships;
create policy "provisioning managers read resource memberships"
  on public.access_provisioning_resource_memberships for select to authenticated
  using (public.can_manage_access_provisioning());

drop policy if exists "provisioning managers read resource settings" on public.access_provisioning_resource_settings;
create policy "provisioning managers read resource settings"
  on public.access_provisioning_resource_settings for select to authenticated
  using (public.can_manage_access_provisioning());

revoke all on
  public.access_provisioning_resources,
  public.access_provisioning_resource_memberships,
  public.access_provisioning_resource_settings
from public, anon, authenticated, service_role;

grant select on
  public.access_provisioning_resources,
  public.access_provisioning_resource_memberships,
  public.access_provisioning_resource_settings
to authenticated;

-- Only the server, after its own permission check, records what it read.
grant select, insert, update, delete on
  public.access_provisioning_resources,
  public.access_provisioning_resource_memberships,
  public.access_provisioning_resource_settings
to service_role;

commit;
