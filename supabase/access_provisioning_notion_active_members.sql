-- Main membership database. Apply after access_provisioning_rules.sql.
-- Notion access policy (2026-12-09): every Active member and advisor is in the
-- workspace, provided they have a "University Email" (enforced in the app code). Board members keep the Board group through their own rules.
-- Only changes the originally seeded rule, so later edits are never overwritten.
begin;

with before_rule as (
  select *
  from public.access_provisioning_rules
  where platform_id = 'notion'
    and subject_type = 'default'
    and subject_value = '*'
    and target_role is null
    and version = 1
  for update
),
updated_rule as (
  update public.access_provisioning_rules r
  set
    target_role = 'teamspace_member',
    metadata = r.metadata || '{"allowAdvisors":true}'::jsonb,
    version = r.version + 1,
    updated_at = now()
  from before_rule b
  where r.id = b.id
  returning r.*
)
insert into public.access_provisioning_rule_audit (
  entity_type, entity_id, platform_id, action, before_state, after_state
)
select 'rule', u.id, u.platform_id, 'updated', to_jsonb(b), to_jsonb(u)
from updated_rule u
join before_rule b on b.id = u.id;

commit;
