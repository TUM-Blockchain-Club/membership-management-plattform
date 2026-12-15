-- Main membership database. Apply after access_provisioning_remove_it_dev.sql. Idempotent.
--
-- Pitch has no rules of its own: people sign in to Pitch with their Google Workspace
-- account and the club's Pitch is free, so everyone with Google Workspace access is a Pitch
-- admin (lib/server/access-provisioning/desired.ts, DERIVED_ACCESS).
-- 1. Deletes every stored Pitch rule, with an audit row.
-- 2. Refuses new Pitch rules, so the database agrees with the Rules tab and its API.

begin;

with removed as (
  delete from public.access_provisioning_rules r
  where r.platform_id = 'pitch'
  returning r.*
)
insert into public.access_provisioning_rule_audit (entity_type, entity_id, platform_id, action, before_state, after_state)
select 'rule', d.id, d.platform_id, 'deleted', to_jsonb(d), null from removed d;

create or replace function public.access_provisioning_refuse_derived_rules()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.platform_id = 'pitch' then
    raise exception 'Pitch follows Google Workspace and has no rules of its own' using errcode = '22023';
  end if;
  return new;
end;
$$;

drop trigger if exists access_provisioning_refuse_derived_rules on public.access_provisioning_rules;
create trigger access_provisioning_refuse_derived_rules
  before insert or update on public.access_provisioning_rules
  for each row execute function public.access_provisioning_refuse_derived_rules();

commit;
