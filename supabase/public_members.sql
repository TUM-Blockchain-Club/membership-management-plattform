-- Public read-only member directory view for the website (replacing retired Strapi).
--
-- This view intentionally runs with its owner's rights (security_invoker = false)
-- so it can read past RLS on public.members_main while exposing only public
-- columns for visible members. It is the sole public window onto members_main;
-- direct anon privileges on public.members_main are revoked below.
-- Note: Supabase's database linter will flag `security_definer_view` on this
-- view; that warning is expected and documented in supabase/README.md.

begin;

create or replace view public.public_members
with (security_invoker = false)
as
with classified as (
  select
    m.id,
    btrim(m."Name") as name,
    -- Group mapping based on live members_main Status/Role combinations:
    --   - ("Active", "Board Member")   -> 'board'
    --   - ("Active", *)                -> 'core'     (live rows are Core Member)
    --   - ("Alumni", *)                -> 'alumni'   (live rows are Ex-Core Member and 1 Core Member)
    --   - ("Advisor", *)               -> 'advisor'  (live rows are Core Member)
    --   - ("Honorary", *)              -> 'honorary' (live rows are Ex-Core Member)
    --   - Everything else ("Passive", "Left", "Kicked out", trainees, unknown, null)
    --     -> null (excluded from the view).
    -- Status is checked as an explicit allowlist rather than matching Role alone
    -- because Passive, Left, and Kicked out rows also carry 'Ex-Core Member' or
    -- 'Core Member' in "Role". Checking Status = 'Active' alongside Role = 'Board Member'
    -- also ensures a former board member who becomes Passive/Left/Alumni is never
    -- left exposed in the 'board' group.
    case
      when btrim(coalesce(m."Status", '')) = 'Active'
        and btrim(coalesce(m."Role", '')) = 'Board Member' then 'board'
      when btrim(coalesce(m."Status", '')) = 'Active' then 'core'
      when btrim(coalesce(m."Status", '')) = 'Alumni' then 'alumni'
      when btrim(coalesce(m."Status", '')) = 'Advisor' then 'advisor'
      when btrim(coalesce(m."Status", '')) = 'Honorary' then 'honorary'
      else null
    end as "group",
    -- Board titles ('President', 'Vice President') are stored in "Department";
    -- split them into `title` and keep `department` null for those rows.
    case
      when btrim(m."Department") in ('President', 'Vice President') then btrim(m."Department")
      else null
    end as title,
    case
      when btrim(m."Department") in ('President', 'Vice President') then null
      else nullif(btrim(m."Department"), '')
    end as department,
    -- "Picture" is a legacy bytea column storing UTF-8 public storage URLs.
    -- Guard the UTF-8 prefix bytes ('https://') before calling convert_from() so
    -- any non-UTF-8 binary payload safely resolves to null instead of raising a
    -- decoding error, and restrict output to the public member-pictures bucket.
    case
      when m."Picture" is not null
        and substring(m."Picture" from 1 for 8) = '\x68747470733a2f2f'::bytea
      then
        case
          when btrim(convert_from(m."Picture", 'UTF8')) ~ '^https://[^/[:space:]]+/storage/v1/object/public/member-pictures/.+'
          then btrim(convert_from(m."Picture", 'UTF8'))
          else null
        end
      else null
    end as picture_url,
    nullif(btrim(m."Linkedin"), '') as linkedin,
    nullif(btrim(m."GitHub"), '') as github,
    nullif(btrim(m."Twitter"), '') as twitter,
    nullif(btrim(m."Instagram"), '') as instagram
  from public.members_main m
)
select
  id,
  name,
  "group",
  title,
  department,
  picture_url,
  linkedin,
  github,
  twitter,
  instagram
from classified
where "group" is not null;

comment on view public.public_members is
  'Public read-only projection of visible members from public.members_main for the club website. Runs with view-owner rights (security_invoker = false) intentionally so anon can read only these public columns without any access to members_main.';

revoke all on public.public_members from public, anon, authenticated;
grant select on public.public_members to anon, authenticated, service_role;

revoke all on public.members_main from anon;

commit;
