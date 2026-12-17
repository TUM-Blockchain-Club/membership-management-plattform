-- Main membership database. Apply after access_management_permission.sql. Idempotent.
--
-- "IT&Dev" was never a department: the old Department type listed it next to
-- "IT & Development", and the first rules seed copied every value of that type, so Google
-- Workspace got a second IT rule (and the Rules tab a second IT row) that matched nobody.
-- 1. Rule audit rows may record a deleted rule.
-- 2. Deletes every rule for the "IT&Dev" or "IT & Dev" department, with an audit row.
-- 3. The Head of IT seat is read only from "IT" or "IT & Development" (and "IT and Development").

begin;

alter table public.access_provisioning_rule_audit
  drop constraint if exists access_provisioning_rule_audit_action_check;
alter table public.access_provisioning_rule_audit
  add constraint access_provisioning_rule_audit_action_check
  check (action in ('created', 'updated', 'disabled', 'revoked', 'seeded', 'deleted'));

with removed as (
  delete from public.access_provisioning_rules r
  where r.subject_type = 'department'
    and lower(btrim(r.subject_value)) in ('it&dev', 'it & dev')
  returning r.*
)
insert into public.access_provisioning_rule_audit (entity_type, entity_id, platform_id, action, before_state, after_state)
select 'rule', d.id, d.platform_id, 'deleted', to_jsonb(d), null from removed d;

create or replace function public.access_management_seat(p_role text, p_department text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
    when lower(btrim(coalesce(p_role, ''))) <> 'board member' then null
    when lower(btrim(coalesce(p_department, ''))) = 'president' then 'president'
    when lower(btrim(coalesce(p_department, ''))) = 'vice president' then 'vice_president'
    when lower(btrim(coalesce(p_department, ''))) in ('it', 'it & development', 'it and development')
      then 'head_of_it'
  end
$$;

commit;
