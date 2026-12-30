# Supabase

This directory contains SQL migration/setup scripts for the live Supabase-backed app.

The current app uses the `public` schema. There is no current `mmp` schema setup in this repository, and there is no active `supabase/schema.sql` file.

For the live schema overview, table columns, relationships, RLS summary, storage buckets, and maintenance commands, see:

- `docs/database/schema.md`

## SQL Files

- `events_external_metadata.sql`
  - Adds external-event metadata columns to `public.events`.
  - Adds the `event-images` storage bucket and public read policy.
  - Keeps `events.event_kind` constrained to `internal` or `external`.

- `event_interest.sql`
  - Adds Tally/WhatsApp action-link columns to `public.events`.
  - Creates `public.event_interest` for member-event interest tracking.
  - Adds idempotent indexes and RLS policies for interest reads/inserts/deletes.

- `link_redirect_assets.sql`
  - Adds board-managed display names and image references to `public.link_redirect_definitions`.
  - Adds hardcoded-vs-soft link status metadata.
  - Adds the private `link-redirect-images` storage bucket.

- `members_board_access.sql`
  - Allows every board member to update members across all departments.
  - Replaces the previous matching-department update policy.
  - Lets members choose their own department once when it is empty and keeps later department changes and all role, status and TBC email changes board/admin managed in the database.
  - Covered by `tests/member-managed-fields.test.mjs`, which runs the file in an in-memory Postgres (PGlite) as part of `pnpm test`.

- `members_passive_ex_core.sql`
  - Makes every `Passive` member an `Ex-Core Member` through a trigger on `public.members_main`; board members are exempt.
  - Backfills rows that are already `Passive`.

- `cms_external_relations.sql`
  - Standardizes the website’s CMS department name, short label and description on External Relations.

- `public_members.sql`
  - Creates the read-only `public.public_members` view, which is the public club website's only member source now that Strapi is retired.
  - Exposes only public columns: `id`, `name`, `group`, `title` (`President` or `Vice President` when stored in `"Department"`), `department` (null for board titles), `picture_url` (UTF-8 decoded `"Picture"` only when it is an `https://` URL in the `member-pictures` bucket), `linkedin`, `github`, `twitter`, and `instagram` (trimmed, empty → null). No private member columns are included.
  - Maps visible members by `"Status"` (and `"Role"` for active board members): `Active` + `Board Member` → `board`, `Active` → `core`, `Alumni` → `alumni`, `Advisor` → `advisor`, `Honorary` → `honorary`. All other statuses (`Passive`, `Left`, `Kicked out`, trainees, unknown, null) are omitted.
  - Grants `SELECT` on `public.public_members` to `anon` and `authenticated` (plus `service_role`) and revokes all privileges on `public.members_main` from `anon`.
  - Intentionally runs with its owner's rights (`security_invoker = false`) so it can read past RLS on `public.members_main` as the sole public window onto the table. The Supabase advisor's `security_definer_view` finding on `public.public_members` is expected.
  - Covered by `tests/public-members.test.mjs`, which runs the file in an in-memory Postgres (PGlite) as part of `pnpm test`.

- `members_university_email.sql`
  - Adds the nullable `"University Email"` column to `public.members_main`, used to match Notion accounts.

- `members_github_username.sql`
  - Adds the nullable `"GitHub"` `text` column to `public.members_main` for member profile links and automated GitHub organization provisioning.
  - Apply before deploying UI/API changes that select `"GitHub"`.

- The former `Strapi Webhook` on `members_main` (posted every member change to the
  `hello-world` Edge Function, which no longer answered) was removed on
  2026-11-25, together with its function and Vault secret.

- `nft_requests.sql`
  - Creates/updates the Solana membership request, custody, lifecycle, and receipt schema.
  - Gives every board member NFT administration access and stores optional additional administrators in `nft_admins`.
  - Creates the private source-image and public rendered-asset buckets.

- `coffee_chats.sql`
  - Adds Coffee Chat profile columns to `members_main`.
  - Creates rounds, signups, pairings, board/special-access policies, and the atomic pairing function.
  - Creates the private `coffee-chat-selfies` bucket used by guarded server-side uploads.

- `coffee_chats.sql`
  - Adds Coffee Chat profile columns to `members_main`.
  - Creates rounds, signups, pairings, board/special-access policies, and the atomic pairing function.
  - Creates the private `coffee-chat-selfies` bucket used by guarded server-side uploads.

- `access_provisioning_rules.sql`
  - Main membership database migration (apply after `admin_access.sql` and `members_github_username.sql`).
  - Creates `public.access_provisioning_rules`, `public.access_provisioning_grants`, and the append-only `public.access_provisioning_rule_audit` table.
  - Adds `public.can_manage_access_provisioning()` (Active Head of IT, President, or Vice President) and two `SECURITY DEFINER` mutation RPCs (`upsert_access_provisioning_rule`, `set_access_provisioning_grant`) that enforce authority, version rules, and write atomic audit entries.
  - Idempotently seeds TBC's baseline rules for managed platforms (`github`, `vercel`, `vaultwarden`, `supabase`, `mailgun`, `plausible`, `google-workspace`, `notion`, `tally`, `whatsapp`, `ghost`, and `pitch`).

- `access_provisioning_tally_active_members.sql`
  - Main membership database migration (apply after `access_provisioning_rules.sql`).
  - Gives every Active member and advisor Tally access in the live rule and writes an audit entry. Does nothing if the rule was edited before.

- `access_provisioning_notion_active_members.sql`
  - Same as above for Notion: Active members and advisors get the `teamspace_member` role.

- `access_provisioning_remove_strapi.sql`
  - Main membership database migration (apply after `access_provisioning_rules.sql` on installations where Strapi rules were previously seeded).
  - Idempotently disables any enabled `strapi` rules and revokes any active `strapi` grants while recording audit entries.

- `access_provisioning_rule_hierarchy.sql`
- `access_management_permission.sql` (after the rule hierarchy: Access Management becomes its own rulebook row and `can_manage_access_provisioning()` reads it; at least one person always keeps access)
- `access_provisioning_remove_it_dev.sql` (after the Access Management permission: deletes the stray `IT&Dev` department rule, audit action `deleted`, and the `IT&Dev` alias of the Head of IT seat)
- `access_provisioning_pitch_follows_google.sql` (after the IT&Dev removal: deletes every stored Pitch rule, audited, and refuses new ones; Pitch follows Google Workspace and everyone is admin)
  - Main membership database migration (apply after `access_provisioning_runs.sql`). Idempotent.
  - Adds `status` and `member` rule subjects to `access_provisioning_rules` and `upsert_access_provisioning_rule`.
  - Replaces "Include advisors": a default rule with `allowAdvisors` becomes an Advisor status rule, a department rule with it becomes a member rule per advisor in that department; the flag is then removed. Every change is versioned and audited.
  - Narrows Mailgun rules to `basic`/`admin` and Tally rules to `member`.
  - Creates the resource catalog tables (`access_provisioning_resources`, `_resource_memberships`, `_resource_settings`) and seeds the offered Google groups.

- `access_provisioning_secrets.sql`
  - Standalone migration for the dedicated, isolated Access Provisioning Vault Supabase project (separate from the main membership database; no dependency on `admin_access.sql`).
  - Enables the `supabase_vault` extension (`vault` schema) for central access provisioning credentials.
  - Creates the append-only `public.access_provisioning_secret_audit` table (RLS enabled, `service_role`-only `SELECT`, zero `anon`/`authenticated` policies or grants, never storing secret values).
  - Adds four `service_role`-only `SECURITY DEFINER` Vault RPCs (`get_provisioning_secret`, `upsert_provisioning_secret`, `list_provisioning_secret_names`, `delete_provisioning_secret`).

- `yearbook.sql`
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

Members sign in with Google OAuth only. Keep Google enabled in Supabase Auth providers.

Email/password and magic-link login are not supported: the app has no code for them, and the Email provider must stay disabled in the Supabase dashboard under Authentication providers. An enabled Email provider lets anyone with the public anon key create accounts through the Auth API, and Supabase then sends confirmation mail that can bounce (Dec 2026 bounce warning).

## Migration Workflow

For simple SQL changes:

1. Add or update a SQL file in this directory.
2. Apply it to Supabase through the SQL editor or a direct Postgres migration runner.
3. Update `docs/database/schema.md` if tables, columns, policies, functions, buckets, or operational behavior changed.
4. Run:

```bash
pnpm exec tsc --noEmit
pnpm lint
pnpm test:coffee-chats
pnpm build
```

For external event CSV imports, use:

```bash
pnpm exec node scripts/import-external-events-csv.mjs --file=/absolute/path/events.csv --months-back=1
```

## Attendance QR security

Existing lecture installations must apply `attendance_secure_check_in.sql` before
using the RPC-based check-in routes. This migration preserves records, restricts
secret-column reads and direct inserts, and installs atomic check-in/issuance.
Do not rerun the destructive legacy `lectures.sql` setup on a populated database.
See `docs/architecture/attendance.md` for verification.

## NFT publication consent

After `nft_requests.sql`, apply `nft_publication_consent.sql` before deploying
the consent-enabled NFT routes. It adds private receipts and a service-only atomic
submission/renewal RPC and restricts direct browser writes to NFT requests. Do not
rerun the older request setup alone: apply the consent script afterward to restore
its stricter grants. Existing requests require member consent; nothing is backfilled.

## Central admin access

Apply `admin_access.sql` after the legacy feature setup scripts, before deploying
the central board-only roles UI. It preserves permissions and replaces the old
assignment tables with read-only views. After this migration, do not reapply the
legacy Coffee Chat/NFT/bootstrap role scripts over those views. See
`docs/architecture/admin-access.md` for rollout and regression tests.

Apply `retire_event_grants.sql` once the Yearbook scope is installed. It
deletes all Event Grants applications and disables the retired admin scope.
`event_grants.sql` is a historical migration for databases that previously
offered Event Grants.

## Access provisioning rules (Main membership DB)

Apply `access_provisioning_rules.sql` to the **main membership Supabase database**
after `admin_access.sql` and `members_github_username.sql`. It creates
`public.access_provisioning_rules`, `public.access_provisioning_grants`, and
`public.access_provisioning_rule_audit`, enforces RLS so only active Head of IT,
President, or Vice President (`can_manage_access_provisioning()`) can read rules
and audit history (while members can read their own grants), routes all mutations
through `upsert_access_provisioning_rule` and `set_access_provisioning_grant`,
and idempotently seeds TBC's baseline platform rules without overwriting later
customizations.

## Access provisioning secrets (Isolated Vault project)

Apply `access_provisioning_secrets.sql` to the **dedicated, isolated Access
Provisioning Vault Supabase project** (`ACCESS_VAULT_SUPABASE_URL` /
`ACCESS_VAULT_SUPABASE_SERVICE_ROLE_KEY`), **not** the main membership database.
It is 100% standalone and has no dependency on `admin_access.sql` or
`members_main`. It enables `supabase_vault`, creates the append-only
`public.access_provisioning_secret_audit` table (`service_role`-only `SELECT`,
zero browser-role policies or grants), and installs four `service_role`-only
`SECURITY DEFINER` RPCs for reading, upserting, listing metadata for, and
deleting provisioning secrets. Next.js server routes verify Board/IT authorization
against the main membership DB before calling the isolated Vault project with
`service_role`. See `docs/architecture/it-infrastructure-access-automation.md`
for key ownership and rotation procedures.
