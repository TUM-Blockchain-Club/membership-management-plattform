-- Adds the optional GitHub username/profile column to public.members_main so
-- members can record their GitHub handle for profile links and automated
-- GitHub organization provisioning.
-- Apply this migration before deploying UI or API changes that select "GitHub".
begin;

alter table public.members_main
  add column if not exists "GitHub" text;

commit;
