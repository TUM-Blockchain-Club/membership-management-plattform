-- Adds the optional university email to public.members_main. Members sign in to
-- Notion with this address, so the Notion access scan matches on it.
-- Values are personal data and are filled outside the repository.
begin;

alter table public.members_main
  add column if not exists "University Email" text;

commit;

notify pgrst, 'reload schema';
