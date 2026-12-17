-- Main membership database. Apply after access_provisioning_rules.sql on
-- installations where Strapi rules were previously seeded.
-- Strapi was retired after migrating all Strapi content to Supabase.
-- Idempotently disables any enabled Strapi rules and revokes any active Strapi
-- grants while preserving audit history.
begin;

with before_rules as (
  select *
  from public.access_provisioning_rules
  where platform_id = 'strapi'
    and enabled = true
  for update
),
disabled_rules as (
  update public.access_provisioning_rules r
  set
    enabled = false,
    version = r.version + 1,
    updated_at = now()
  from before_rules b
  where r.id = b.id
  returning r.*
)
insert into public.access_provisioning_rule_audit (
  entity_type, entity_id, platform_id, action, before_state, after_state
)
select 'rule', d.id, d.platform_id, 'disabled', to_jsonb(b), to_jsonb(d)
from disabled_rules d
join before_rules b on b.id = d.id;

with before_grants as (
  select *
  from public.access_provisioning_grants
  where platform_id = 'strapi'
    and active = true
  for update
),
revoked_grants as (
  update public.access_provisioning_grants g
  set
    active = false,
    updated_at = now()
  from before_grants b
  where g.id = b.id
  returning g.*
)
insert into public.access_provisioning_rule_audit (
  entity_type, entity_id, platform_id, action, before_state, after_state
)
select 'grant', r.id, r.platform_id, 'revoked', to_jsonb(b), to_jsonb(r)
from revoked_grants r
join before_grants b on b.id = r.id;

commit;
