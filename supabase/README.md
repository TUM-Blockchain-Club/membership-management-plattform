# Supabase

This directory contains the SQL migration/setup scripts for the live Supabase-backed app
(`migrations/`), the Edge Functions (`functions/`) and SQL tests (`tests/`).

The current app uses the `public` schema. There is no current `mmp` schema setup in this repository, and there is no active `supabase/schema.sql` file.

For the live schema overview, table columns, relationships, RLS summary, storage buckets, and maintenance commands, see:

- `docs/database/schema.md`

## Migrations

The scripts in `migrations/` are named `YYYY-MM-DD_NN_name.sql`: the date the script was added and
its position that day, so sorting by name gives the order they were applied in production.
They are applied by hand through the SQL editor, not by `supabase db push`; the Supabase CLI skips
these names on purpose, because some scripts are historical or target another project:

- `2026-06-08_01_lectures.sql` is the destructive legacy lecture setup; never rerun it on a populated database.
- `2026-09-13_04_event_grants.sql` is historical; `2026-12-14_02_retire_event_grants.sql` retires it.
- `2026-12-16_13_access_provisioning_secrets.sql` targets the isolated Access Provisioning Vault project, not the main database.

The files were renamed from `supabase/<name>.sql` in December 2026 without changing their content, so
comments inside them still use the old names. Apply order:

1. `2026-04-21_01_nft_requests.sql`
2. `2026-05-27_01_events_external_metadata.sql`
3. `2026-05-27_02_event_interest.sql`
4. `2026-05-27_03_link_redirect_assets.sql`
5. `2026-06-08_01_lectures.sql`
6. `2026-07-03_01_newsletter_projects.sql`
7. `2026-09-05_01_coffee_chats.sql`
8. `2026-09-09_01_members_board_access.sql`
9. `2026-09-13_01_attendance_secure_check_in.sql`
10. `2026-09-13_02_nft_publication_consent.sql`
11. `2026-09-13_03_admin_access.sql`
12. `2026-09-13_04_event_grants.sql`
13. `2026-09-13_05_members_default_role.sql`
14. `2026-11-26_01_yearbook.sql`
15. `2026-12-09_01_members_passive_ex_core.sql`
16. `2026-12-09_02_public_members.sql`
17. `2026-12-10_01_member_pictures_limits.sql`
18. `2026-12-11_01_member_picture_wall.sql`
19. `2026-12-14_01_cms_external_relations.sql`
20. `2026-12-14_02_retire_event_grants.sql`
21. `2026-12-15_01_nft_approval_permissions.sql`
22. `2026-12-15_02_nft_single_step_publication.sql`
23. `2026-12-16_01_members_github_username.sql`
24. `2026-12-16_02_members_university_email.sql`
25. `2026-12-16_03_access_provisioning_rules.sql`
26. `2026-12-16_04_access_provisioning_tally_active_members.sql`
27. `2026-12-16_05_access_provisioning_notion_active_members.sql`
28. `2026-12-16_06_access_provisioning_remove_strapi.sql`
29. `2026-12-16_07_access_provisioning_runs.sql`
30. `2026-12-16_08_access_provisioning_rule_hierarchy.sql`
31. `2026-12-16_09_access_management_permission.sql`
32. `2026-12-16_10_access_provisioning_remove_it_dev.sql`
33. `2026-12-16_11_access_provisioning_pitch_follows_google.sql`
34. `2026-12-16_12_access_provisioning_lifecycle.sql`
35. `2026-12-16_13_access_provisioning_secrets.sql`

## SQL Files

- `2026-05-27_01_events_external_metadata.sql`
  - Adds external-event metadata columns to `public.events`.
  - Adds the `event-images` storage bucket and public read policy.
  - Keeps `events.event_kind` constrained to `internal` or `external`.

- `2026-05-27_02_event_interest.sql`
  - Adds Tally/WhatsApp action-link columns to `public.events`.
  - Creates `public.event_interest` for member-event interest tracking.
  - Adds idempotent indexes and RLS policies for interest reads/inserts/deletes.

- `2026-05-27_03_link_redirect_assets.sql`
  - Adds board-managed display names and image references to `public.link_redirect_definitions`.
  - Adds hardcoded-vs-soft link status metadata.
  - Adds the private `link-redirect-images` storage bucket.

- `2026-09-09_01_members_board_access.sql`
  - Allows every board member to update members across all departments.
  - Replaces the previous matching-department update policy.
  - Lets members choose their own department once when it is empty and keeps later department changes and all role, status and TBC email changes board/admin managed in the database.
  - Covered by `tests/member-managed-fields.test.mjs`, which runs the file in an in-memory Postgres (PGlite) as part of `pnpm test`.

- `2026-12-09_01_members_passive_ex_core.sql`
  - Makes every `Passive` member an `Ex-Core Member` through a trigger on `public.members_main`; board members are exempt.
  - Backfills rows that are already `Passive`.

- `2026-12-14_01_cms_external_relations.sql`
  - Standardizes the website’s CMS department name, short label and description on External Relations.

- `2026-12-09_02_public_members.sql`
  - Creates the read-only `public.public_members` view, which is the public club website's only member source now that Strapi is retired.
  - Exposes only public columns: `id`, `name`, `group`, `title` (`President` or `Vice President` when stored in `"Department"`), `department` (null for board titles), `picture_url` (UTF-8 decoded `"Picture"` only when it is an `https://` URL in the `member-pictures` bucket), `linkedin`, `github`, `twitter`, and `instagram` (trimmed, empty → null). No private member columns are included.
  - Maps visible members by `"Status"` (and `"Role"` for active board members): `Active` + `Board Member` → `board`, `Active` → `core`, `Alumni` → `alumni`, `Advisor` → `advisor`, `Honorary` → `honorary`. All other statuses (`Passive`, `Left`, `Kicked out`, trainees, unknown, null) are omitted.
  - Grants `SELECT` on `public.public_members` to `anon` and `authenticated` (plus `service_role`) and revokes all privileges on `public.members_main` from `anon`.
  - Intentionally runs with its owner's rights (`security_invoker = false`) so it can read past RLS on `public.members_main` as the sole public window onto the table. The Supabase advisor's `security_definer_view` finding on `public.public_members` is expected.
  - Covered by `tests/public-members.test.mjs`, which runs the file in an in-memory Postgres (PGlite) as part of `pnpm test`.

- `2026-12-16_02_members_university_email.sql`
  - Adds the nullable `"University Email"` column to `public.members_main`, used to match Notion accounts.

- `2026-12-16_01_members_github_username.sql`
  - Adds the nullable `"GitHub"` `text` column to `public.members_main` for member profile links and automated GitHub organization provisioning.
  - Apply before deploying UI/API changes that select `"GitHub"`.

- The former `Strapi Webhook` on `members_main` (posted every member change to the
  `hello-world` Edge Function, which no longer answered) was removed on
  2026-11-25, together with its function and Vault secret.

- `2026-04-21_01_nft_requests.sql`
  - Creates/updates the Solana membership request, custody, lifecycle, and receipt schema.
  - Gives every board member NFT administration access and stores optional additional administrators in `nft_admins`.
  - Creates the private source-image and public rendered-asset buckets.

- `2026-09-05_01_coffee_chats.sql`
  - Adds Coffee Chat profile columns to `members_main`.
  - Creates rounds, signups, pairings, board/special-access policies, and the atomic pairing function.
  - Creates the private `coffee-chat-selfies` bucket used by guarded server-side uploads.

- `2026-09-05_01_coffee_chats.sql`
  - Adds Coffee Chat profile columns to `members_main`.
  - Creates rounds, signups, pairings, board/special-access policies, and the atomic pairing function.
  - Creates the private `coffee-chat-selfies` bucket used by guarded server-side uploads.

- `2026-12-16_03_access_provisioning_rules.sql`
  - Main membership database migration (apply after `2026-09-13_03_admin_access.sql` and `2026-12-16_01_members_github_username.sql`).
  - Creates `public.access_provisioning_rules`, `public.access_provisioning_grants`, and the append-only `public.access_provisioning_rule_audit` table.
  - Adds `public.can_manage_access_provisioning()` (Active Head of IT, President, or Vice President) and two `SECURITY DEFINER` mutation RPCs (`upsert_access_provisioning_rule`, `set_access_provisioning_grant`) that enforce authority, version rules, and write atomic audit entries.
  - Idempotently seeds TBC's baseline rules for managed platforms (`github`, `vercel`, `vaultwarden`, `supabase`, `mailgun`, `plausible`, `google-workspace`, `notion`, `tally`, `whatsapp`, `ghost`, and `pitch`).

- `2026-12-16_04_access_provisioning_tally_active_members.sql`
  - Main membership database migration (apply after `2026-12-16_03_access_provisioning_rules.sql`).
  - Gives every Active member and advisor Tally access in the live rule and writes an audit entry. Does nothing if the rule was edited before.

- `2026-12-16_05_access_provisioning_notion_active_members.sql`
  - Same as above for Notion: Active members and advisors get the `teamspace_member` role.

- `2026-12-16_06_access_provisioning_remove_strapi.sql`
  - Main membership database migration (apply after `2026-12-16_03_access_provisioning_rules.sql` on installations where Strapi rules were previously seeded).
  - Idempotently disables any enabled `strapi` rules and revokes any active `strapi` grants while recording audit entries.

- `2026-12-16_08_access_provisioning_rule_hierarchy.sql`
- `2026-12-16_09_access_management_permission.sql` (after the rule hierarchy: Access Management becomes its own rulebook row and `can_manage_access_provisioning()` reads it; at least one person always keeps access)
- `2026-12-16_10_access_provisioning_remove_it_dev.sql` (after the Access Management permission: deletes the stray `IT&Dev` department rule, audit action `deleted`, and the `IT&Dev` alias of the Head of IT seat)
- `2026-12-16_11_access_provisioning_pitch_follows_google.sql` (after the IT&Dev removal: deletes every stored Pitch rule, audited, and refuses new ones; Pitch follows Google Workspace and everyone is admin)
  - Main membership database migration (apply after `2026-12-16_07_access_provisioning_runs.sql`). Idempotent.
  - Adds `status` and `member` rule subjects to `access_provisioning_rules` and `upsert_access_provisioning_rule`.
  - Replaces "Include advisors": a default rule with `allowAdvisors` becomes an Advisor status rule, a department rule with it becomes a member rule per advisor in that department; the flag is then removed. Every change is versioned and audited.
  - Narrows Mailgun rules to `basic`/`admin` and Tally rules to `member`.
  - Creates the resource catalog tables (`access_provisioning_resources`, `_resource_memberships`, `_resource_settings`) and seeds the offered Google groups.

- `2026-12-16_13_access_provisioning_secrets.sql`
  - Standalone migration for the dedicated, isolated Access Provisioning Vault Supabase project (separate from the main membership database; no dependency on `2026-09-13_03_admin_access.sql`).
  - Enables the `supabase_vault` extension (`vault` schema) for central access provisioning credentials.
  - Creates the append-only `public.access_provisioning_secret_audit` table (RLS enabled, `service_role`-only `SELECT`, zero `anon`/`authenticated` policies or grants, never storing secret values).
  - Adds four `service_role`-only `SECURITY DEFINER` Vault RPCs (`get_provisioning_secret`, `upsert_provisioning_secret`, `list_provisioning_secret_names`, `delete_provisioning_secret`).

- `2026-11-26_01_yearbook.sql`
  - Adds the `yearbook` admin scope (board members inherit it) and `check_email_can_manage_yearbook`.
  - Creates server-only `yb_editions`, `yb_participants` and `yb_entries` tables.
  - Creates the private `yearbook-photos` bucket used by guarded server-side uploads.

## Environment Variables

Required for normal app operation:

```env
NEXT_PUBLIC_SUPABASE_URL=
NEXT_PUBLIC_SUPABASE_ANON_KEY=
```

Required for server-side admin operations and maintenance scripts:

```env
SUPABASE_SERVICE_ROLE_KEY=
DATABASE_URL=
```

`SUPABASE_SERVICE_ROLE_KEY` is the canonical server key name. Some older code paths
also accept `SUPABASE_SERVICE_KEY` or `SERVICE_ROLE_KEY`, but new local and
deployment configuration should use `SUPABASE_SERVICE_ROLE_KEY`.

Do not commit `.env.local` or secret values.

## Auth Providers

The app sign-in screen only exposes Google OAuth. Keep Google enabled in Supabase Auth providers.

If email/password or magic-link login should be unavailable outside the UI too, disable the Email provider in the Supabase dashboard under Authentication providers. UI removal alone does not prevent direct API calls to enabled auth providers.

## Migration Workflow

For simple SQL changes:

1. Add a new `migrations/YYYY-MM-DD_NN_name.sql` file (dated today), or update an existing idempotent script in `migrations/`.
2. Apply it to Supabase through the SQL editor or a direct Postgres migration runner.
3. Update `docs/database/schema.md` if tables, columns, policies, functions, buckets, or operational behavior changed.
4. Run:

```bash
pnpm exec tsc --noEmit
pnpm lint
pnpm test:coffee-chats
pnpm build
```

## Attendance QR security

Existing lecture installations must apply `2026-09-13_01_attendance_secure_check_in.sql` before
using the RPC-based check-in routes. This migration preserves records, restricts
secret-column reads and direct inserts, and installs atomic check-in/issuance.
Do not rerun the destructive legacy `2026-06-08_01_lectures.sql` setup on a populated database.
See `docs/architecture/attendance.md` for verification.

## NFT publication consent

After `2026-04-21_01_nft_requests.sql`, apply `2026-09-13_02_nft_publication_consent.sql` before deploying
the consent-enabled NFT routes. It adds private receipts and a service-only atomic
submission/renewal RPC and restricts direct browser writes to NFT requests. Do not
rerun the older request setup alone: apply the consent script afterward to restore
its stricter grants. Existing requests require member consent; nothing is backfilled.

## Central admin access

Apply `2026-09-13_03_admin_access.sql` after the legacy feature setup scripts, before deploying
the central board-only roles UI. It preserves permissions and replaces the old
assignment tables with read-only views. After this migration, do not reapply the
legacy Coffee Chat/NFT/bootstrap role scripts over those views. See
`docs/architecture/admin-access.md` for rollout and regression tests.

Apply `2026-12-14_02_retire_event_grants.sql` once the Yearbook scope is installed. It
deletes all Event Grants applications and disables the retired admin scope.
`2026-09-13_04_event_grants.sql` is a historical migration for databases that previously
offered Event Grants.

## Access provisioning rules (Main membership DB)

Apply `2026-12-16_03_access_provisioning_rules.sql` to the **main membership Supabase database**
after `2026-09-13_03_admin_access.sql` and `2026-12-16_01_members_github_username.sql`. It creates
`public.access_provisioning_rules`, `public.access_provisioning_grants`, and
`public.access_provisioning_rule_audit`, enforces RLS so only active Head of IT,
President, or Vice President (`can_manage_access_provisioning()`) can read rules
and audit history (while members can read their own grants), routes all mutations
through `upsert_access_provisioning_rule` and `set_access_provisioning_grant`,
and idempotently seeds TBC's baseline platform rules without overwriting later
customizations.

## Access provisioning secrets (Isolated Vault project)

Apply `2026-12-16_13_access_provisioning_secrets.sql` to the **dedicated, isolated Access
Provisioning Vault Supabase project** (`ACCESS_VAULT_SUPABASE_URL` /
`ACCESS_VAULT_SUPABASE_SERVICE_ROLE_KEY`), **not** the main membership database.
It is 100% standalone and has no dependency on `2026-09-13_03_admin_access.sql` or
`members_main`. It enables `supabase_vault`, creates the append-only
`public.access_provisioning_secret_audit` table (`service_role`-only `SELECT`,
zero browser-role policies or grants), and installs four `service_role`-only
`SECURITY DEFINER` RPCs for reading, upserting, listing metadata for, and
deleting provisioning secrets. Next.js server routes verify Board/IT authorization
against the main membership DB before calling the isolated Vault project with
`service_role`. See `docs/architecture/it-infrastructure-access-automation.md`
for key ownership and rotation procedures.
