# Database Schema

This document is the canonical repo-level overview of the current Supabase schema for the membership management platform.

Last inspected against the live Supabase project: 2026-05-26.

## Source Of Truth

- Live database: Supabase project configured by `NEXT_PUBLIC_SUPABASE_URL`.
- Application clients:
  - Browser/client Supabase access: `lib/supabase.ts`
  - Server Supabase access: `lib/supabase/server.ts`
  - Service-role admin access: `lib/server/supabaseAdmin.ts`
- SQL files:
  - `supabase/events_external_metadata.sql`
  - `supabase/event_interest.sql`
  - `supabase/nft_requests.sql`
  - `supabase/newsletter_projects.sql`
  - `supabase/coffee_chats.sql`
  - `supabase/public_members.sql`
  - `supabase/cms_external_relations.sql`
  - `supabase/recruiting.sql`
- Import tooling:
  - `scripts/import-external-events-csv.mjs`

There is no active `mmp` schema and no current `supabase/schema.sql` in this repository. The app uses the `public` schema.

## Public Tables

### `public.members_main`

Primary member directory table. App code resolves the signed-in user by matching Supabase Auth `email` to `members_main."TBC Email"`.

Current live count: 139 rows.

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| `id` | `bigint` | no | none | Primary key. |
| `created_at` | `timestamptz` | no | `now()` | Creation timestamp. |
| `Name` | `text` | no | none | Display name. |
| `Role` | `text` | yes | `Core Member` | New auth-provisioned members use the database default. Explicit Board/Ex-Core roles survive account linking. `members_default_role.sql` backfills Guest/empty roles only. |
| `Status` | `text` | yes | none | Examples include `Active`, `Passive`, `Left`, `Kicked out`. Changed only by board members or admins. |
| `Department` | `text` | yes | none | May contain comma-separated departments. `President` and `Vice President` are standalone values since the statute change and are assigned only by board members or admins. |
| `Project/Task` | `text` | yes | none | Current project/task. |
| `Area of Expertise` | `text` | yes | none | Free-form expertise text. |
| `Picture` | `bytea` | yes | none | Legacy binary picture storage; newer flows may use public storage URLs. |
| `Batch` | `text` | yes | none | Batch/cohort metadata. |
| `Uni` | `text` | yes | none | University. |
| `Semester Joined` | `text` | yes | none | Joined semester. |
| `Bachelor/Master` | `text` | yes | none | Degree level. |
| `Phone` | `text` | yes | none | Phone number. |
| `Private Email` | `text` | yes | none | Personal email. |
| `TBC Email` | `text` | yes | none | Unique TBC email used for auth/member matching. Changed only by board members or admins. |
| `University Email` | `text` | yes | none | University email. Members edit their own; not exposed through `public_members`. |
| `Linkedin` | `text` | yes | none | LinkedIn URL or handle. |
| `Telegram` | `text` | yes | none | Telegram handle. |
| `Discord` | `text` | yes | none | Discord handle. |
| `Instagram` | `text` | yes | none | Instagram handle. |
| `Twitter` | `text` | yes | none | X/Twitter handle. |
| `Size Merch` | `text` | yes | none | Merchandise size. |
| `UUID` | `uuid` | yes | none | Optional UUID metadata. |
| `Degree` | `text` | yes | none | Degree program. |
| `degree_at_uni` | `text` | yes | none | Additional degree metadata. |
| `highlight` | `text` | yes | none | Profile highlight. |
| `nft_avatar` | `text` | yes | none | NFT avatar reference. |
| `nft_consent` | `boolean` | yes | `false` | Legacy flag; not proof of NFT publication consent. |
| `nickname` | `text` | yes | none | Preferred nickname. |

Constraints and indexes:

- Primary key: `Members_TUM_pkey` on `id`.
- Unique index: `members_main_tbc_email_unique` on `"TBC Email"`.
- Grants: direct `anon` privileges are revoked by `supabase/public_members.sql`; `anon` reads public member profiles exclusively through `public.public_members`.

### `public.public_members` (view)

Read-only public projection of visible members from `public.members_main` (`supabase/public_members.sql`), serving as the club website's only member source after Strapi retirement.

Columns: `id`, `name`, `group` (`board` | `core` | `alumni` | `advisor` | `honorary`), `title` (`President` | `Vice President` | `null`), `department`, `picture_url` (`https://` URLs in `member-pictures` only), `linkedin`, `github`, `twitter`, `instagram`.

Runs with view-owner rights (`security_invoker = false`) intentionally so `anon` can `SELECT` from the view without any access to `public.members_main` (the Supabase advisor's `security_definer_view` finding is expected).

### `public.cms_departments`

Publishes the club website’s department names, short labels, and descriptions. The `name` and `short_name` for **External Relations** both use the full department name, so member cards and department filters use the same label. Apply `supabase/cms_external_relations.sql` before rebuilding the website.

### `public.events`

Shared table for club-organized internal events and imported external ecosystem events.

Current live count: 29 rows.

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| `id` | `bigint` | no | none | Primary key. |
| `created_at` | `timestamptz` | no | `now()` | Creation timestamp. |
| `title` | `varchar` | yes | none | Event title. |
| `description` | `varchar` | yes | none | Event description. |
| `start_at` | `timestamptz` | yes | none | Event start. Event display uses UTC formatting for hydration stability. |
| `end_at` | `timestamptz` | yes | none | Event end. |
| `location` | `varchar` | yes | none | Location display fallback. |
| `organizer_department` | `varchar` | yes | none | Internal organizer or external event type. |
| `capacity_total` | `integer` | yes | none | Internal event capacity. |
| `check_in_token` | `uuid` | yes | `gen_random_uuid()` | Token for check-in flows. |
| `check_in_enabled` | `boolean` | no | `false` | Enables event check-in. |
| `event_kind` | `text` | no | `internal` | `internal` or `external`. |
| `event_type` | `text` | yes | none | External type, e.g. `Conference`, `Hackathon`, or both. |
| `priority` | `text` | yes | none | External priority, e.g. `P1`, `P2`, `P3`, `P4`, `P5`. |
| `external_status` | `text` | yes | none | External status such as `Registration Open`, `Past`, `Canceled`. |
| `city` | `text` | yes | none | External city. |
| `format` | `text` | yes | none | External format such as `In-Person`, `Virtual`, `Hybrid`. |
| `is_hackathon` | `boolean` | no | `false` | Convenience flag for hackathons. |
| `attending_names` | `text[]` | no | `{}` | Imported free-form attending list. |
| `all_day` | `boolean` | no | `false` | External CSV imports are all-day events. |
| `image_url` | `text` | yes | none | Public image URL for event card display. |
| `event_link_url` | `text` | yes | none | Click-through target for the event image/card link. |
| `tally_url` | `text` | yes | none | Tally application form URL. When set, the event card shows an "Apply" button in addition to the interest controls. |
| `whatsapp_url` | `text` | yes | none | WhatsApp group URL. Shown alongside the "Apply" button when set. |

Constraints and indexes:

- Primary key: `events_pkey` on `id`.
- Check: `events_event_kind_check`, restricts `event_kind` to `internal` or `external`.
- Unique index: `events_check_in_token_idx` on `check_in_token`.

App behavior:

- Internal events use registration, participant count, capacity, organizer, and check-in flows.
- External events use structured metadata from CSV/admin edits.
- Events page defaults to P1/P2/P3 priorities and hides events that ended before the UTC day boundary seven days ago unless `Past Events` is enabled. Home independently loads only the next two P1/P2 events whose end time has not passed, ordered by start time.
- Full external CSV imports use `scripts/import-external-events-csv.mjs`.

### `public.event_interest`

N:M mapping table tracking which members have expressed interest in external events. Used by the "I'm Interested" button on event cards and by CSV interest backfills. This replaces the older idea of storing interested people as a free-form array on `events`.

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| `id` | `bigint` | no | identity | Primary key. |
| `created_at` | `timestamptz` | no | `now()` | Row creation timestamp. |
| `event_id` | `bigint` | no | none | References `events.id`. Cascades delete. |
| `member_id` | `bigint` | no | none | References `members_main.id`. Cascades delete. |

Constraints and indexes:

- Primary key: `event_interest_pkey` on `id`.
- Unique index: `(event_id, member_id)` — one row per member per event.
- Index: `event_interest_event_id_idx` on `event_id`.
- Index: `event_interest_member_id_idx` on `member_id`.

Relationships:

- `event_id` -> `events.id`
- `member_id` -> `members_main.id`

### `public.event_registrations`

Registration table for internal event attendance intent.

Current live count: 5 rows.

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| `id` | `bigint` | no | none | Primary key. |
| `created_at` | `timestamptz` | no | `now()` | Registration timestamp. |
| `event_id` | `bigint` | yes | none | References `events.id`. |
| `member_id` | `bigint` | yes | none | References `members_main.id`. |

Relationships:

- `event_id` -> `events.id`
- `member_id` -> `members_main.id`

### `public.lectures`

Board-managed core lectures and side meetings, separate from events. Includes
`id` (UUID), `title`, `kind`, `scheduled_at`, `location`,
`lecturer_member_id`, `is_active`, `started_at`, timestamps and private
`current_code`/`previous_code` with issuance timestamps. Authenticated calendar
reads have column-level access that excludes codes and their timestamps.

### `public.attendance`

One check-in per member and lecture: UUID `id`, integer `member_id`, UUID
`lecture_id`, and `checked_in_at` (timestamptz). Unique on
`(member_id, lecture_id)`, indexed by member, lecture and check-in time.
Members read their own rows; board members read all. Direct authenticated
inserts are revoked. `attendance_check_in(uuid,text)` derives the member from
the authenticated session, locks the lecture, validates its active window and
current/previous code, then inserts atomically. Duplicate scans are idempotent.

`attendance_lecture_code(uuid,boolean)` verifies board membership and locks
the lecture before starting or rotating. All displays share a code for 15
seconds, with 30 seconds of total validity and a three-hour lecture window.
Only authenticated users may execute these functions; both use an empty search
path and explicit schema references.

Apply `supabase/attendance_secure_check_in.sql` after the initial lecture
schema and before deploying the RPC-based application. It preserves attendance.
Do not rerun the legacy `lectures.sql` on an existing database: its prototype
conversion drops attendance. See `docs/architecture/attendance.md`.

### Scoped administrator access

`admin_assignments` is the canonical delegated-permissions table. Its composite
primary key is `(member_id, scope)` with scopes `coffee_chats`, `nfts`,
`newsletter`, `grants`, `yearbook`; it also records `assigned_by` and `created_at`. Board members have
automatic access without assignments. `admin_access_audit` stores immutable
application-level grant/revoke/import history with target, scope, actor member
and auth IDs, and timestamp.

Only `set_admin_access` can mutate assignments: it checks the authenticated Board
Member in the database and appends audit evidence atomically. Direct mutations
are revoked. Board-only server routes expose the management page; RLS allows
non-board members to read only their own grants and no audit records.

`cc_admins` and `nft_admins` are now read-only compatibility views. See
`docs/architecture/admin-access.md` and `supabase/admin_access.sql`. Legacy setup
files must not be rerun over these views.

### `public.nft_admins` (compatibility view)

Projects the `nfts` scope from `admin_assignments`. Every member whose
`members_main.Role` is `Board Member` receives NFT administration access
automatically and does not need a row here.

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| `member_id` | `bigint` | no | none | Primary key and member reference. |
| `assigned_by` | `bigint` | yes | none | Board member who assigned access. |
| `created_at` | `timestamptz` | no | `now()` | Assignment timestamp. |

### `public.nft_requests`

One row per member combines the reviewable public profile submission with the
current Solana Metaplex Core asset state.

Important column groups:

| Group | Columns | Purpose |
| --- | --- | --- |
| Request | `status`, `display_name`, `fun_facts`, `image_path`, `request_image_bucket` | Member submission and board review. Source portraits are private. |
| Publication consent | `consent_receipt_id` | Reference to server-recorded, versioned consent evidence; null for legacy requests. |
| Public metadata | `rendered_image_path`, `metadata_path`, `metadata_url`, `metadata_version` | Versioned public PNG and JSON files used by wallets and explorers. |
| Solana identity | `chain_network`, `collection_address`, `asset_address` | Network and Metaplex Core addresses. |
| Mint destination | `mint_destination`, `requested_wallet_address` | Member choice between initial club custody and direct minting to their wallet. |
| Ownership | `owner_address`, `custody_status`, `claim_wallet_address`, `claim_requested_at`, `claimed_at` | Current custody, later member claim, and wallet recovery. |
| Lifecycle | `asset_state`, `minted_at`, `updated_on_chain_at`, `burned_at` | `unminted`, `active`, `alumni`, or `burned`. |
| Receipts | `mint_tx_hash`, `update_tx_hash`, `burn_tx_hash`, `last_chain_error`, `reconciled_at` | Solana signatures and reconciliation state. |

`Alumni` keeps the same asset and publishes updated artwork/metadata. `Left`,
`Kicked out`, or a manual board revocation burns the asset and deletes hosted
personal media. Historical transaction records remain on Solana.

### `public.nft_consent_receipts`

Private, append-only application evidence: `request_id`, `member_id`, authenticated
`actor_id`, database-generated `accepted_at`, `legal_version`, full `documents`
and a `submission` snapshot. Request deletion does not cascade to this minimal
evidence. There is no automatic retention cleanup; operators must review legal
retention needs and erase evidence when no longer necessary. Browser roles have
no access. The service role can read/insert but cannot update/delete receipts.

`save_nft_request_with_consent` is service-role-only and saves the request and
receipt in one transaction, or records renewal without changing request status.
The API derives actor/member identity from authentication and supplies the current
legal text. Apply `supabase/nft_publication_consent.sql` after `nft_requests.sql`.

### `public.nft_chain_operations`

Durable operation receipts for `mint`, `update`, `claim`, `burn`, and
`reconcile`. A row is created before the blockchain call and ends as
`confirmed` or `failed`, preserving recovery evidence when a later request-row
update fails.

### `public.link_redirect_definitions`

Canonical QR/link metadata mirrored from the `tbc-link-redirects` repository and editable deployment notes for the dashboard.

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| `id` | `uuid` | no | `gen_random_uuid()` | Primary key. |
| `year` | `text` | no | none | URL year segment, e.g. `26`. |
| `slug` | `text` | no | none | URL slug, e.g. `fly-01`. |
| `label` | `text` | no | none | Human-readable link label. |
| `display_label` | `text` | yes | none | Board-editable display name shown in the analytics dashboard. |
| `target_url` | `text` | no | none | Redirect target URL. |
| `origin` | `text` | no | none | Campaign medium, e.g. `flyer` or `roll-up`. |
| `campaign` | `text` | no | none | Campaign group. |
| `variant` | `text` | no | none | Variant identifier. |
| `active` | `boolean` | no | `true` | Metadata status; hardcoded `/q` redirects do not currently read this field. |
| `redirect_source` | `text` | no | `'soft'` | `hardcoded` when synced from redirect code, otherwise `soft`. |
| `hardcoded_target_url` | `text` | yes | none | Last target URL synced from the hardcoded redirect config. |
| `hardcoded_synced_at` | `timestamptz` | yes | none | Last time hardcoded metadata was synced. |
| `image_path` | `text` | yes | none | Supabase Storage object path for a board-uploaded link image. |
| `image_url` | `text` | yes | none | Protected app proxy URL for the board-uploaded link image. |
| `deployment_region` | `text` | yes | none | Board-editable placement region. |
| `deployment_location` | `text` | yes | none | Board-editable placement location. |
| `deployment_notes` | `text` | yes | none | Board-editable placement notes. |
| `deployed_at` | `date` | yes | none | Board-editable deployment date. |
| `created_at` | `timestamptz` | no | `now()` | Creation timestamp. |
| `updated_at` | `timestamptz` | no | `now()` | Last metadata or sync timestamp. |

Constraints and indexes:

- Unique constraint on `(year, slug)`.
- Indexes on `(campaign, variant)` and `origin`.

### `public.link_redirect_clicks`

Privacy-preserving click events written by the `tbc-link-redirects` app after redirect responses.

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| `id` | `uuid` | no | `gen_random_uuid()` | Primary key. |
| `year` | `text` | no | none | URL year segment. |
| `slug` | `text` | no | none | URL slug. |
| `status` | `text` | no | none | `redirected` or `not_found`. |
| `target_url` | `text` | yes | none | Sanitized target URL without query/hash. |
| `origin` | `text` | yes | none | Campaign medium copied from the redirect definition. |
| `campaign` | `text` | yes | none | Campaign group copied from the redirect definition. |
| `variant` | `text` | yes | none | Variant copied from the redirect definition. |
| `label` | `text` | yes | none | Label copied from the redirect definition. |
| `referrer_domain` | `text` | yes | none | Referrer host only, not the full URL. |
| `device_type` | `text` | yes | none | Derived category such as `mobile`, `tablet`, or `desktop`. |
| `browser_family` | `text` | yes | none | Derived browser family. |
| `country` | `text` | yes | none | Vercel country header. |
| `query` | `jsonb` | no | `{}` | Selected UTM parameters. |
| `request_path` | `text` | no | none | Requested redirect path. |
| `clicked_at_hour` | `timestamptz` | no | none | Timestamp rounded to the hour. |

This table intentionally does not store IP addresses, full user agents, full referrer URLs, city-level geo fields, or exact timestamps.

### `public.newsletter_projects`

Stores GrapesJS newsletter campaigns for the guarded newsletter builder.

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| `id` | `uuid` | no | `gen_random_uuid()` | Primary key. |
| `name` | `text` | no | `Untitled` | Campaign name shown in the dashboard. |
| `subject` | `text` | yes | none | Mail subject draft. |
| `from_name` | `text` | yes | none | Sender display name draft. |
| `from_email` | `text` | yes | none | Sender email draft. |
| `to_address` | `text` | yes | none | Mailing list address draft. |
| `html` | `text` | yes | none | Inlined email HTML snapshot. |
| `gjs_data` | `jsonb` | yes | none | GrapesJS project data. |
| `created_by` | `uuid` | yes | none | References `auth.users(id)` for audit. |
| `created_at` | `timestamptz` | no | `now()` | Creation timestamp. |
| `updated_at` | `timestamptz` | no | `now()` | Maintained by `set_newsletter_projects_updated_at`. |

Constraints and indexes:

- Primary key on `id`.
- Indexes on `created_by` and `updated_at desc`.

### `public.newsletter_deliveries`

Stores Mailgun send records created by the guarded newsletter builder. Test and campaign sends are both tracked so the dashboard can show recent delivery state.

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| `id` | `uuid` | no | `gen_random_uuid()` | Primary key. |
| `project_id` | `uuid` | yes | none | References `newsletter_projects(id)`; set null when a project is deleted. |
| `delivery_type` | `text` | no | `campaign` | Check-constrained to `test` or `campaign`. |
| `status` | `text` | no | `sent` | Check-constrained to `sent`, `delivered`, or `failed`. |
| `subject` | `text` | no | none | Subject sent to Mailgun. |
| `from_name` | `text` | yes | none | Sender display name. |
| `from_email` | `text` | no | none | Sender email. |
| `recipient` | `text` | no | none | Test recipient or mailing list address. |
| `mailgun_message_id` | `text` | yes | none | Mailgun message id without angle brackets. |
| `mailgun_message` | `text` | yes | none | Mailgun API response message. |
| `last_event` | `text` | yes | none | Most recent synced Mailgun event. |
| `last_event_at` | `timestamptz` | yes | none | Timestamp of the most recent synced event. |
| `event_summary` | `jsonb` | no | `{}` | Event counts keyed by Mailgun event name. |
| `created_by` | `uuid` | yes | none | References `auth.users(id)` for audit. |
| `created_at` | `timestamptz` | no | `now()` | Creation timestamp. |
| `updated_at` | `timestamptz` | no | `now()` | Maintained by `set_newsletter_deliveries_updated_at`. |

Constraints and indexes:

- Primary key on `id`.
- Foreign keys on `project_id` and `created_by`.
- Check constraints on `delivery_type` and `status`.
- Unique partial index on `mailgun_message_id where mailgun_message_id is not null`.
- Indexes on `project_id`, `created_by`, and `created_at desc`.

### `public.newsletter_delivery_events`

Stores Mailgun delivery events synced on demand from the delivery tracking panel.

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| `id` | `uuid` | no | `gen_random_uuid()` | Primary key. |
| `delivery_id` | `uuid` | no | none | References `newsletter_deliveries(id)` and cascades delete. |
| `event` | `text` | no | none | Mailgun event name such as `delivered`, `opened`, `clicked`, or `failed`. |
| `recipient` | `text` | no | none | Recipient reported by Mailgun. |
| `event_timestamp` | `timestamptz` | no | none | Mailgun event timestamp. |
| `raw_payload` | `jsonb` | no | `{}` | Raw Mailgun event payload for later debugging. |
| `created_at` | `timestamptz` | no | `now()` | Sync timestamp. |

Constraints and indexes:

- Primary key on `id`.
- Foreign key on `delivery_id`.
- Unique index on `(delivery_id, event, recipient, event_timestamp)`.
- Indexes on `delivery_id` and `event_timestamp desc`.

## Functions

| Function | Returns | Purpose |
| --- | --- | --- |
| `current_member_id()` | `integer` | Resolves current authenticated user to `members_main.id`. |
| `has_special_access()` | `boolean` | Checks whether the current user has special admin access. |
| `check_email_has_special_access(check_email text)` | `boolean` | Checks special access for a supplied email. |
| `check_email_can_manage_newsletter(check_email text)` | `boolean` | Checks Board Member or delegated `newsletter` access. |
| `check_email_can_manage_coffee_chats(check_email text)` | `boolean` | Checks Board Member or delegated `coffee_chats` access. |
| `check_email_can_manage_yearbook(check_email text)` | `boolean` | Checks Board Member or delegated `yearbook` access. |
| `check_email_can_manage_nft_requests(check_email text)` | `boolean` | Internal helper that checks NFT access for board members and explicitly assigned NFT administrators. |
| `commit_coffee_chat_pairing(target_round_id uuid, pair_rows jsonb)` | `integer` | Locks an open round, validates participants, inserts all pairs, and advances the round atomically. Service-role only. |
| `can_manage_nft_requests()` | `boolean` | Checks current-user NFT admin permissions. |
| `allow_only_test_domain()` | `trigger` | Auth-related domain guard. |
| `block_guest_core_updates_email()` | `trigger` | Prevents restricted email updates. |
| `enforce_member_role_and_department_changes()` | `trigger` | Allows one initial self-selected department and keeps later department changes and all role, status and TBC email changes board/admin managed. |
| `set_passive_members_ex_core()` | `trigger` | Sets `Role` to `Ex-Core Member` when a non-board member is `Passive` (`supabase/members_passive_ex_core.sql`). |
| `handle_new_user_members_main()` | `trigger` | Auth/member sync helper. |
| `handle_new_user_test()` | `trigger` | Test/new-user helper. |

## Row Level Security And Policies

This section summarizes the active policies. For exact SQL, inspect Supabase or the live database.

### Members

- Authenticated users can read `members_main`.
- Users can update their own row where `"TBC Email"` matches their auth email.
- Users may select their own department once while it is empty; later changes are rejected by a database trigger. `President` and `Vice President` are not in the self-selectable whitelist.
- The same trigger allows only board members, special-access users and trusted database roles to change `Role`, `Status` and `"TBC Email"`.
- Board members can insert members.
- Board members can update members across all departments.
- A database trigger makes `Passive` members `Ex-Core Member`; `Board Member` is exempt, and leaving `Passive` does not restore the earlier role.
- Special-access emails can insert members and update all members.

Special-access emails are currently encoded in DB policies and app-side admin checks. Keep them synchronized if changing authorization behavior.

### Newsletter

- Newsletter projects, assets, deliveries, and delivery events are managed by newsletter managers.
- Newsletter managers are Board Members or members explicitly assigned the `newsletter` scope; the existing newsletter permission function delegates to this central model.
- API routes verify the same access through `check_email_can_manage_newsletter(check_email text)` before calling Mailgun or mutating newsletter data.

### Events And Registration

- `events` is publicly readable.
- Board members can update `events` through RLS.
- Event admin create/update and image-upload API routes verify board membership or special access server-side and use the service-role client when available.
- `event_registrations` is publicly readable.
- Authenticated users can insert registrations.
- Authenticated users can delete their own registration rows.
- `event_interest` is readable by authenticated users.
- Authenticated users can insert their own interest rows (`member_id = current_member_id()`).
- Authenticated users can delete their own interest rows.
- `attendance` rows are inserted only through the authenticated check-in function, viewed by the owner, and viewed by board members.

### NFT Requests

- Authenticated server routes save member requests and consent atomically; browser roles cannot directly mutate requests.
- Members can view their own request.
- NFT admins can view all requests; authorized server routes handle mutations.
- The platform's guarded NFT administration API accepts board members, special-access users, and explicit `nfts` admin assignments (`nft_admins` view). Dashboard visibility uses the same rule (`lib/member-permissions.ts`, `requireNftRequestAdmin`). These routes use the server-only service-role client; this application authorization does not grant broader direct database access through `can_manage_nft_requests()`.

### Link Redirect Analytics

- `link_redirect_definitions` and `link_redirect_clicks` are protected by RLS for service-role access.
- The membership dashboard reads aggregate analytics server-side for board members and special-access users.
- Board members and special-access users can update deployment metadata through the server-side API route.

### Newsletter Projects

- Authenticated Board Members and delegated Mail administrators can read, insert, update, and delete newsletter projects.
- Inserts require `created_by = auth.uid()` in normal authenticated sessions.
- Updates and deletes are shared across Mail administrators; `created_by` is audit metadata, not ownership enforcement.

### Newsletter Deliveries

- Authenticated special-access users can read, insert, update, and delete newsletter delivery rows.
- Inserts require `created_by = auth.uid()` in normal authenticated sessions.
- Authenticated special-access users can read, insert, and delete synced newsletter delivery events.

### Storage

- `member-pictures`: authenticated users can view; users can upload/update their own object path.
- `event-images`: public read access.
- `event-qr-codes`: public read access; board members can upload/update.
- `newsletter-assets`: public read access; authenticated special-access users can upload, update, and delete objects.
- `nft-request-images`: private member source portraits, accessed through guarded server routes.
- `nft-public-assets`: public versioned NFT images, metadata, and collection metadata.

## Storage Buckets

| Bucket | Public | Purpose |
| --- | --- | --- |
| `member-pictures` | yes | Member profile pictures. JPEG, PNG or WebP under 5 MB once `supabase/member_pictures_limits.sql` is applied. New uploads are replaced by a `<id>-wall-<timestamp>.jpg` version by the picture-wall job; the upload stays. |
| `event-images` | yes | External event card images. |
| `event-qr-codes` | yes | Event check-in QR codes. |
| `link-redirect-images` | no | Private board-uploaded visual references for QR/link placements. |
| `newsletter-assets` | yes | Public reusable images inserted into Mailgun newsletter campaigns. |
| `coffee-chat-selfies` | no | Private Coffee Chat meeting photos served with short-lived signed URLs. |
| `yearbook-photos` | no | Private yearbook portraits and message photos, re-encoded server-side and served with short-lived signed URLs. |
| `nft-request-images` | no | Private source portraits for membership NFT requests. |
| `nft-public-assets` | yes | Public rendered NFT images and JSON metadata. |

## Coffee Chats Tables (`supabase/coffee_chats.sql`)

Applies coffee-chat columns to `members_main` and creates three new tables.

### `public.members_main` coffee-chat columns

| Column | Type | Notes |
| --- | --- | --- |
| `cc_interests` | `text[]` | Selected interest tags. |
| `cc_study_programme` | `text` | Free-form study programme string. |
| `cc_already_know` | `bigint[]` | Member IDs the person already knows well (used for exclusion). |
| `cc_favourite_coffee` | `text` | Favourite coffee drink. |
| `cc_favourite_spots` | `text[]` | Favourite Munich coffee spots / meeting place recommendation. |
| `cc_fun_fact` | `text` | Optional profile note. |
| `cc_active` | `boolean` | Whether the member opted in by saving preferences. Default `false`. |

### `public.cc_admins`

Stores designated Coffee Chat administrators assigned by Board Members.

| Column | Type | Notes |
| --- | --- | --- |
| `member_id` | `bigint` | Primary key. References `members_main(id)`. Cascades delete. |
| `assigned_by` | `bigint` | Member ID of the board member who assigned this admin. |
| `created_at` | `timestamptz` | Assignment timestamp. |

RLS: all authenticated users can read; board members and explicit special-access users can insert/delete.

### `public.cc_rounds`

One row per monthly coffee-chat cycle.

| Column | Type | Notes |
| --- | --- | --- |
| `id` | `uuid` | Primary key. |
| `month` | `text` | Human-readable month string, e.g. `2026-07`. |
| `status` | `text` | `open`, `paired`, or `closed`. |
| `signup_deadline` | `timestamptz` | Optional deadline shown to members. |
| `meet_deadline` | `timestamptz` | Optional meeting deadline. |
| `created_at` | `timestamptz` | Creation timestamp. |

Only one round can be open at a time, month values are unique `YYYY-MM` strings,
and the signup deadline cannot be later than the meeting deadline. RLS allows all
authenticated users to read; board members and explicit special-access users can write.

### `public.cc_signups`

Member opt-ins for a round.

| Column | Type | Notes |
| --- | --- | --- |
| `id` | `uuid` | Primary key. |
| `round_id` | `uuid` | References `cc_rounds(id)`. Cascades delete. |
| `member_id` | `bigint` | References `members_main(id)`. |
| `signed_up_at` | `timestamptz` | Signup timestamp. |

Unique constraint on `(round_id, member_id)`.
RLS: members manage their own rows via `current_member_id()`; admins manage all.

### `public.cc_pairs`

Matched pairs or trios for a round.

| Column | Type | Notes |
| --- | --- | --- |
| `id` | `uuid` | Primary key. |
| `round_id` | `uuid` | References `cc_rounds(id)`. |
| `person1_id` | `bigint` | First member. |
| `person2_id` | `bigint` | Second member. |
| `person3_id` | `bigint` | Optional third member (trio for odd counts). |
| `icebreaker_q1/q2/q3` | `text` | Auto-generated ice-breaker questions. |
| `status` | `text` | `pending`, `met`, or `skipped`. |
| `selfie_path` | `text` | Private Supabase Storage object path (`coffee-chat-selfies`). APIs issue short-lived signed URLs. |
| `date_met` | `date` | Date the pair met. |
| `person1/2/3_signed_off` | `boolean` | Individual sign-off flags. |
| `highlight_note` | `text` | Short highlight note. |
| `created_at` | `timestamptz` | Creation timestamp. |

RLS: each member can see pairs they belong to; board members and explicit
special-access users manage all. Pair rows and the round status are committed
atomically by `commit_coffee_chat_pairing(uuid, jsonb)`.

### Storage Bucket `coffee-chat-selfies`

Private bucket. Uploads go through the authenticated Coffee Chat API, which
verifies pair membership, permits JPEG/PNG/WebP images up to 5 MB, and uses the
service-role client. Reads use one-hour signed URLs.

## Yearbook Tables (`supabase/yearbook.sql`)

Server-only tables: RLS is enabled without policies and `anon`/`authenticated`
have no grants. The guarded `/api/yearbook/*` routes and the `/yearbook` pages
resolve the member, enforce the rules below and use the service role. See
`docs/architecture/yearbook.md`.

### `public.yb_editions`

| Column | Type | Notes |
| --- | --- | --- |
| `id` | `uuid` | Primary key. |
| `title` | `text` | 1–80 characters. |
| `status` | `text` | `open` or `closed`. A partial unique index allows only one open edition. |
| `closes_at` | `timestamptz` | Optional deadline; after it nobody can join, write or edit. |
| `created_by` | `bigint` | `members_main.id`, set null on delete. |
| `created_at`, `updated_at` | `timestamptz` | |

### `public.yb_participants`

The opt-in. Primary key `(edition_id, member_id)`.

| Column | Type | Notes |
| --- | --- | --- |
| `quote` | `text` | Optional, at most 200 characters. |
| `portrait_path` | `text` | Optional object path in `yearbook-photos`; the print falls back to `members_main.Picture`. |
| `joined_at`, `updated_at` | `timestamptz` | |

Leaving deletes the row and its portrait object.

### `public.yb_entries`

One message per author and subject per edition (`unique (edition_id, author_id, subject_id)`); authors edit it in place.

| Column | Type | Notes |
| --- | --- | --- |
| `id` | `uuid` | Primary key. |
| `edition_id` | `uuid` | Cascades with the edition. |
| `author_id`, `subject_id` | `bigint` | `members_main.id`; `author_id <> subject_id`. |
| `body` | `text` | 1–600 characters after trimming. |
| `photo_path` | `text` | Optional object path in `yearbook-photos`. |
| `created_at`, `updated_at` | `timestamptz` | |

Only participants can write. Messages stay when their author leaves but are
exported only when both author and subject are participants.

### Storage Bucket `yearbook-photos`

Private bucket limited to JPEG objects up to 5 MB. The browser downsizes photos
before upload (4 MB request cap); the server re-encodes them with `sharp`
(EXIF rotation applied, metadata including GPS stripped, long edge ≤ 2400 px).
Pages use one-hour signed URLs, the print view two hours, CSV/JSON exports seven days.

## Member Picture Wall (`supabase/member_picture_wall.sql`)

Server-only: RLS is enabled without policies and `anon`/`authenticated` have no grants. `POST /api/member-pictures/wall`
and `lib/server/picture-wall/job.ts` use the service role. See `docs/architecture/member-picture-wall.md`.

### `public.member_picture_jobs`

One row per automatic "same wall for everyone" run on a profile picture. It is the audit trail and the rate limit.

| Column | Type | Notes |
| --- | --- | --- |
| `id` | `uuid` | Primary key. |
| `member_id` | `bigint` | `members_main.id`, cascades on delete. |
| `status` | `text` | `processing`, `done`, `skipped`, `rejected` or `failed`. A partial unique index allows one `processing` job per member. |
| `reason` | `text` | Why it was skipped, rejected or failed (for example `already-on-wall`, `ai-changed-person`, `spend-limit`, `picture-changed`). |
| `source_url`, `source_sha256` | `text` | The picture that was processed. The file stays in storage, so the member's own photo can be restored. |
| `result_url`, `result_sha256` | `text` | The processed picture (`member-pictures/<id>-wall-<timestamp>.jpg`) when `done`. |
| `metrics` | `jsonb` | Numbers behind the quality checks. |
| `cost_usd` | `numeric(8,4)` | OpenAI cost of the run. |
| `created_at`, `finished_at` | `timestamptz` | |

Indexes: `(member_id, created_at desc)`, `(created_at desc)`, `(member_id, result_sha256)`.

## Recruiting (`supabase/recruiting.sql`)

Server-only like the Yearbook: RLS on every table without policies, no `anon`/`authenticated`
privileges, access through guarded `/api/recruiting/*` routes with the service role. The website uses
only the anon RPCs and view below. Contracts: `docs/recruiting/contracts.md`; plan:
`docs/recruiting/plan.md`. Apply after `admin_access.sql`, `event_grants.sql` and `yearbook.sql`;
safe to re-run. Later epochs add `supabase/recruiting_e<N>_*.sql` files and their own subsections.

Also adds:

- `members_main.booking_url text` (https only, ≤ 500 characters): the member's interview booking link.
- Admin scope `recruiting` in `admin_assignments`/`admin_access_audit`, `check_email_has_admin_scope`,
  `set_admin_access` and `check_email_can_manage_recruiting(email)`.

### Tables

| Table | Purpose and key columns |
| --- | --- |
| `recruiting_settings` | Key/value; `website_base_url` builds withdraw links (seeded `https://www.tum-blockchain.com`, set to `https://tum-blockchain.com` by `recruiting_e9_golive.sql`). |
| `recruiting_form_versions` | `version` PK, `definition jsonb` (version 1 = `lib/recruiting/form-v1.json`, 2 = `form-v2.json`; 100 and up are published by the form editor, see below). Rows are immutable; changes get a new version. |
| `recruiting_cycles` | `id` slug PK (`^(wise\|sose)-[0-9]{4}(-[0-9]{2})?$`), `name`, `opens_at < closes_at <= screening_due_at`, `form_version`, `automation_enabled`, `created_by`. Exclusion constraint: no two `[opens_at, closes_at)` ranges overlap. Insert trigger creates and locks down the partition. |
| `recruiting_applications` | `PARTITION BY LIST (cycle_id)`, one partition `recruiting_applications_<slug>` per cycle. PK `(cycle_id, id)`; unique per cycle: `email_normalized`, `reference` (`TBC-S27-7K2QF`), `idempotency_key`. Answers: typed columns (see plan 6.2), `answers jsonb` (essays), `department_ratings jsonb`. `cv_path`, `cv_status` (`pending_check`, `ok`, `invalid`, `missing`). Pipeline: `stage` (`applied`, `invited`, `scheduled`, `interviewed`), `outcome` (`accepted`, `rejected`, `withdrawn`), `outcome_at`, `outcome_by`, `final_department` (member-side spelling, see go-live adjustments below), `rejection_reason`, `owner_member_id`, `co_interviewer_member_ids bigint[]`, `interview_at`, `interviewed_at` (added by E14), `is_test boolean not null default false` (added by E14). Email: `gmail_thread_id`, `last_outbound_at`, `last_inbound_at`, `follow_up_count`, `next_follow_up_at`, `unresponsive_at`. `withdraw_token_hash` (SHA-256). `updated_at` is bumped by trigger except for email/CV bookkeeping columns. Indexes: `(cycle_id, stage, outcome)`, `id`, token hash, idempotency key, `cv_path`, thread, email, `next_follow_up_at`. |
| `recruiting_reviews` | `application_id`, `reviewer_member_id`, `kind` (`board`; `ai` reserved), `state` (`submitted`, `skipped`), `scores jsonb` (5 rubric keys, 1–4), `recommendation` (`strong_no`…`strong_yes`), `comment`. Unique `(application_id, reviewer_member_id, kind)`. |
| `recruiting_potential_marks` | PK `(application_id, member_id)`. |
| `recruiting_notes` | `author_member_id`, `body` (1–5000). |
| `recruiting_messages` | Outbox and inbound headers: `direction` (`out`, `in`), `template_key`, `variables jsonb` snapshot, `to_email`, `from_email`, `subject`, `body_html`, `body_text`, `triggered_by_member_id`, `state` (`queued`, `sending`, `sent`, `failed`; `received` for inbound), `attempts`, `next_attempt_at`, `claimed_at`, `last_error`, `gmail_message_id` (unique), `gmail_thread_id`, `sent_at`, `received_at`. |
| `recruiting_email_templates` | `key` PK (7 keys), `subject`, `body_md`, `updated_by`, `updated_at`. Seeded defaults. |
| `recruiting_events` | Timeline: `cycle_id`, `application_id` (null for cycle events), `actor_member_id` (null for applicant/system), `type`, `payload`. |
| `recruiting_saved_views` | `owner_member_id`, `name`, `shared`, `position`, `config jsonb`. |
| `recruiting_gmail_sync` | Singleton (`id = true`): `history_id`, `synced_at`, `last_error`. |
| `recruiting_submission_attempts` | `fingerprint_hash`, `created_at`; submission throttle (rows older than a day are pruned). |

Child tables carry `cycle_id` + `application_id` with a composite FK to `recruiting_applications`
(cascade on delete).

### View and functions

- `recruiting_public_cycle` (granted to `anon`): the open cycle, else the next upcoming, else the most
  recently closed; `id`, `name`, `opens_at`, `closes_at`, `phase`, `form_version`, `form_definition`.
- Anon (website): `recruiting_submit_application`, `recruiting_withdraw_preview`,
  `recruiting_withdraw_application`.
- Service role only: `recruiting_member_can` (capabilities `access`, `edit_templates`,
  `manage_cycles`; `recruiting_e10_board_manage_cycles.sql` widens `manage_cycles` to every Board
  Member),
  `recruiting_cycle_phase`, `recruiting_create_cycle`,
  `recruiting_update_cycle_dates`, `recruiting_set_booking_url`, `recruiting_transition`,
  `recruiting_add_manual_application`, `recruiting_submit_review`, `recruiting_toggle_potential`,
  `recruiting_add_note`, `recruiting_update_template`, `recruiting_claim_messages`,
  `recruiting_mark_message_sent`, `recruiting_mark_message_failed`, plus internal helpers.
- All security-definer functions use `set search_path = ''`.

### Storage Bucket `recruiting-cvs`

Private, 5 MiB. After `supabase/recruiting_e12_cv_formats.sql`, the
`recruiting cvs anon upload to incoming` policy allows inserts under `incoming/` with PDF
or DOCX extensions only. `recruiting_check_cv(text)` requires the corresponding MIME type,
positive size within the limit and an unused path. Published forms stay immutable. The
CV worker converts DOCX and compresses PDFs before setting `cv_status = 'ok'` and
deleting the temporary source. Only processed PDFs can receive signed reviewer URLs.
Reapply E12 after rerunning the base migration.

Tests: `pnpm test:recruiting:db` (throwaway PostgreSQL cluster, Unix socket only).

### Recruiting email engine (E4, `supabase/recruiting_e4_mail.sql`)

Apply after `supabase/recruiting.sql`; idempotent. Used by `lib/server/recruiting/mail/**` and the
cron jobs `/api/cron/recruiting/{outbox,cv-check,gmail-sync,follow-ups}`.

- Column `recruiting_messages.rfc_message_id text`: RFC Message-ID of a sent or received message
  (threading of follow-ups via In-Reply-To/References). Inbound rows store headers only: Gmail ids,
  addresses, `rfc_message_id`, `received_at`; never a subject or body.
- Functions (security definer, `search_path = ''`, `service_role` only):
  - `recruiting_mail_record_message(p_gmail_message_id, p_gmail_thread_id, p_direction, p_counterpart_email, p_from_email, p_to_email, p_rfc_message_id, p_at)`:
    reply sync. Matches by thread, then by counterpart address among applications without outcome or
    accepted in cycles that are not closed. `in` inserts a `received` row, sets `last_inbound_at`,
    stops follow-ups (`next_follow_up_at`, `unresponsive_at` cleared when the reply is newer than our
    last email) and logs `reply_received`; `out` (board reply written in Gmail) inserts a `sent` row
    without template, sets `last_outbound_at`, logs `message_sent` with `via: 'gmail'`. Idempotent by
    `gmail_message_id`. Returns `{ ok, status: recorded | duplicate | unmatched }`.
  - `recruiting_mail_queue_follow_ups(p_now = now(), p_limit = 50)`: follow-ups (plan 10.4) with
    `FOR UPDATE SKIP LOCKED`; queues `interview_invite_follow_up` / `acceptance_follow_up` with
    `follow_up_number`, bumps `follow_up_count`, next run 4 days later; after two follow-ups and 4 more
    days sets `unresponsive_at` (`marked_unresponsive`). Cycles with `automation_enabled = false` are
    skipped. Logs `follow_up_queued`.
  - `recruiting_mail_cancel_message(p_id, p_reason)`: `sending` → `failed` without retry (permanent
    error, obsolete follow-up); logs `message_failed` with `cancelled: true`.
  - `recruiting_mail_retry_message(p_actor_member_id, p_application_id, p_message_id)`: capability
    `access`; `failed`/`queued` outbound message becomes due now.
  - `recruiting_mail_set_cv_status(p_application_id, p_expected_path, p_status, p_cv_path)`: cv-check
    result (`ok`, `invalid`, `missing`) for an application still `pending_check` at that path; logs
    `cv_checked`.
  - `recruiting_mail_stale_incoming_cvs(p_older_than = 24 hours, p_limit = 100)`: unreferenced
    `recruiting-cvs/incoming/` objects older than the interval (cleanup candidates).
- Direct service-role access: `recruiting_gmail_sync` (cursor), `recruiting_messages.rfc_message_id`,
  reads of templates, applications and messages.

Tests: `pnpm test:recruiting:mail` (isolated local stand-in + fake Google/Gmail server).

### Recruiting go-live adjustments (`supabase/recruiting_e9_golive.sql`)

Applied to production on 2026-12-14 (see `docs/recruiting/go-live-log.md`). Idempotent.

- `final_department` stores the department name used by `members_main."Department"` and
  `cms_departments`. The subsequent department rename standardizes the form and ratings on the
  same names.
- `recruiting_settings.website_base_url` = `https://tum-blockchain.com` (no `www`).
- Re-running `supabase/recruiting.sql` restores the old `recruiting_transition`; always re-apply this
  file afterwards.

### Recruiting: every Board Member manages semesters (`supabase/recruiting_e10_board_manage_cycles.sql`)

**Apply in production before deploying** the platform change that gives every Board Member "New
semester" in the semester selector and the Settings page. Apply after `supabase/recruiting.sql`;
idempotent.

- `recruiting_member_can(p_member_id, p_capability)`: `manage_cycles` is now `Role = 'Board Member'`
  (trimmed), without the President/Vice President check on `Department`. The non-board `recruiting`
  admin scope still does not grant it. Capabilities: `access`, `edit_templates`, `manage_cycles`.
  TS mirror: `getRecruitingCapabilities()` in `lib/recruiting/permissions.ts`.
- Everything that checks `manage_cycles` follows without being redefined: `recruiting_create_cycle`,
  `recruiting_update_cycle_dates`, reopening outcomes in `recruiting_transition`, and the
  `/recruiting/settings` page.
- Only `recruiting_member_can` is recreated, with `create or replace` from its definition in
  `supabase/recruiting.sql`; privileges stay service-role only, `SECURITY DEFINER` with an empty
  `search_path`. Re-running `supabase/recruiting.sql` restores the President/VP-only definition;
  always re-apply this file afterwards.
- Semester names: `POST /api/recruiting/cycles` derives the name from the (canonical) id, e.g.
  `sose-2027` → `SoSe 27`, `wise-2027-28` → `WiSe 27/28`. The database only checks 1–80 characters
  (`recruiting_cycles_name_check`), so existing rows keep their names (the imported `wise-2026-27`
  is called "Winter semester 2026/27").

Tests: `pnpm test:recruiting:db` (applies the file twice and checks capabilities; any Board Member
creates semesters, edits dates and reopens outcomes, the `recruiting` delegate and normal members
cannot; re-applied after re-running `supabase/recruiting.sql`).

### Recruiting form editor (experiment, `supabase/recruiting_e11_form_editor.sql`)

**Apply before deploying** the platform change with `/recruiting/questions/edit` and
`PUT /api/recruiting/cycles/[cycleId]/form`. Idempotent; adds no tables and changes no data. Depends
only on `supabase/recruiting.sql` (and the form versions in `recruiting_e0_form_v2.sql`). Editor,
limits and rollback: `docs/recruiting/form-editor.md`.

- `recruiting_check_form_definition(p_base jsonb, p_definition jsonb) → jsonb | null` (immutable,
  `service_role` only): `null` when the definition is acceptable, else
  `{ ok: false, error: 'invalid_payload', field, reason }`. Mirrors `validateFormDefinition`
  (`lib/recruiting/formSchema.ts`): the five step keys in order; known field types; unique snake_case
  keys; questions listed step by step; numeric `maxLength`/`min`/`max` where
  `recruiting_prepare_application` casts them; valid options; `showIf` only on an earlier yes/no,
  checkbox or single-choice question with a valid answer; `full_name`, `email`, `cv_path` and
  `privacy_consent_at` present; fields mapped to `answers` only of a string type (short text, long
  text, single choice, link, email) with a `maxLength` for text. Every field of `p_base` whose
  `maps_to` is not `answers` (core) must keep its key, type, `maps_to`, `required`, option values,
  limits and condition; only `label`, `help`, `placeholder`, `checkboxLabel`, `suggestions`, option
  labels and its step may change. Reasons: `type`, `key`, `step`, `label`, `help`, `required`,
  `maps_to`, `maxLength`, `range`, `text`, `options`, `showIf`, `fixed`, `title`, `empty`, `count`,
  `missing_core`, `core_removed`, `core_locked`.
- `recruiting_publish_form_version(p_actor_member_id, p_cycle_id, p_base_version, p_definition) → jsonb`
  (security definer, `search_path = ''`, `service_role` only): capability `edit_templates` (Board
  Member). Takes `SHARE` on `recruiting_applications` (holds back concurrent submissions), then the
  cycle row `FOR NO KEY UPDATE`; `conflict` (`field: 'base_version'`, current `form_version`) when the
  cycle moved on, `form_frozen` once the cycle has any application, then the check above against the
  cycle's current definition. Inserts the definition as version `max(version) + 1`, at least 100
  (with `definition.version` set to it), points `recruiting_cycles.form_version` at it and logs a
  `form_version_published` event (`{ from_version, to_version }`). Returns
  `{ ok: true, version, cycle }`.
- `getCycleFormDefinition` serves versions 1 and 2 from code and every other version from the table;
  editor versions start at 100 so a later hand-written seed (form-v3.json, ...) never collides with
  them.

Tests: `pnpm test:recruiting:db` (both functions, against the TS validator),
`tests/recruiting-form-editor.spec.ts`.

## Known Documentation And Type Gaps

- `lib/types/database.types.ts` is a hand-written partial Supabase type map for member, newsletter, and Coffee Chat tables. It is not a full generated schema.
- `events`, `event_registrations`, `attendance`, `nft_requests`, and link redirect analytics tables are modeled locally in feature files where needed.
- If you regenerate Supabase types, include all `public` tables and update imports that currently rely on hand-written interfaces.

## Maintenance Commands

Import recent external events from a CSV:

```bash
pnpm exec node scripts/import-external-events-csv.mjs --file=/absolute/path/events.csv --months-back=1
```

Run checks after schema-sensitive UI/API changes:

```bash
pnpm exec tsc --noEmit
pnpm lint
pnpm build
```

### Event grant applications

`supabase/event_grants.sql` adds optional `events.grant_url` and `event_grant_applications(event_id, member_id, created_at)`. The composite key prevents duplicate applications. RLS permits members to read/withdraw only their own applications and apply only to non-ended external events without an external grant link. Board members and the central `grants` scope can read all applications. No public applicant counts or lists are exposed. External form clicks are not recorded as completed applications.

The central role assignment and audit scope constraints now include `grants`; only Board Members may assign this scope through `set_admin_access`.

### Recruiting form version 2 (`supabase/recruiting_e0_form_v2.sql`)

Adds `recruiting_form_versions` version 2 (`lib/recruiting/form-v2.json`): identical to version 1
except that the onboarding question no longer names the WiSe 26/27 weekend. The migration sets
`recruiting_cycles.form_version` to default to 2, so semesters created after it use version 2.
Existing semesters keep their version, and the Tally importer always pins version 1. Apply it after
`supabase/recruiting.sql`; it is idempotent.

### Recruiting department name (`supabase/recruiting_e13_external_relations.sql`)

External Relations is the department name in the application form, department ratings, accepted assignments, and structured tracker imports. The migration updates existing form definitions and rating keys in place, preserving form version IDs and rating values. Applicant-written answers stay verbatim.

An application form already open during rollout can still send the former rating key. `recruiting_prepare_application` maps that key to External Relations before validating the rating, so cached forms can submit while all stored ratings use the canonical name. Historical Tally and tracker exports are normalized at import.

### Recruiting feedback fixes (`supabase/recruiting_e14_feedback_fixes.sql`)

Apply after `supabase/recruiting.sql`, `recruiting_e4_mail.sql`, `recruiting_e9_golive.sql` and `recruiting_e13_external_relations.sql`; idempotent.

- Columns on `recruiting_applications`:
  - `is_test boolean not null default false`: marks test applications added manually so they can be distinguished from real applicants.
  - `interviewed_at timestamptz`: timestamp recorded when an application is marked `interviewed` (defaults to `now()` or accepts an explicit `interviewed_at` in the `mark_interviewed` payload).
- `recruiting_insert_application`: seeds `is_test = false` in the base record before `jsonb_populate_record`.
- `recruiting_add_manual_application(p_actor_member_id, p_cycle_id, p_payload, p_cv_path = null, p_is_test = false)`: replaces the 4-argument signature (`service_role` only), stores `is_test`, and logs it in `added_manually`.
- `recruiting_submit_review`: raises `reviews_closed` (`P0001`) if `v_app.outcome is not null`.
- `recruiting_withdraw_application` and `recruiting_transition`: mark obsolete `queued` outbound messages on the application as `state = 'failed'`, `last_error = 'superseded_by_transition'` before queueing any new transition message. `recruiting_transition` no longer sets `next_follow_up_at` on `invite`/`accept`, records `interviewed_at` on `mark_interviewed`, and records `override_reason` and `bypassed_screening` (when `stage <> 'interviewed'` or fewer than 2 submitted board reviews) in `recruiting_events.payload` on `accept`.
- `recruiting_mark_message_sent`: sets `next_follow_up_at = now() + interval '4 days'` when `interview_invite` or `acceptance` is confirmed sent and the application is still `invited`/`accepted` with no later reply and cycle automation enabled.
