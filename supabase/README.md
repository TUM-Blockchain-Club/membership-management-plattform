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

The app sign-in screen only exposes Google OAuth. Keep Google enabled in Supabase Auth providers.

If email/password or magic-link login should be unavailable outside the UI too, disable the Email provider in the Supabase dashboard under Authentication providers. UI removal alone does not prevent direct API calls to enabled auth providers.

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

For event grants, apply `event_grants.sql` after central `admin_access.sql` and before deploying the grant UI. This extends central roles with `grants`, adds `events.grant_url`, and creates the private application table/RLS. Do not reapply the older central bootstrap afterward; it predates the additional scope.
