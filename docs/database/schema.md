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
  - `supabase/members_github_username.sql`
  - `supabase/members_university_email.sql`
  - `supabase/nft_requests.sql`
  - `supabase/newsletter_projects.sql`
  - `supabase/coffee_chats.sql`
  - `supabase/access_provisioning_rules.sql` (main membership database; stores editable platform rules, per-member grants, and rule/grant audit history)
  - `supabase/access_provisioning_runs.sql` (main membership database; additive run log for planned platform changes, their approval and results; apply after `access_provisioning_rules.sql`)
  - `supabase/access_provisioning_tally_active_members.sql` (main membership database; gives Active members and advisors Tally access)
  - `supabase/access_provisioning_notion_active_members.sql` (main membership database; gives Active members and advisors Notion access)
  - `supabase/access_provisioning_remove_strapi.sql` (main membership database; disables previously seeded Strapi rules and revokes active Strapi grants)
  - `supabase/access_provisioning_secrets.sql` (standalone; applied to the dedicated isolated Access Provisioning Vault Supabase project, not the main membership database)
  - `supabase/public_members.sql`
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
| `University Email` | `text` | yes | none | University email. Members edit their own; used to match Notion accounts; not exposed through `public_members` (`supabase/members_university_email.sql`). |
| `Linkedin` | `text` | yes | none | LinkedIn URL or handle. |
| `GitHub` | `text` | yes | none | GitHub username or profile URL (`supabase/members_github_username.sql`). |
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

### `public.access_provisioning_rules`

Stores declarative, versioned Central Access Provisioning Engine rules in the main membership database (`supabase/access_provisioning_rules.sql`) so platform defaults, leadership roles, department rules, and explicit-grant role templates can be edited without code deploys.

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| `id` | `uuid` | no | `gen_random_uuid()` | Primary key. |
| `platform_id` | `text` | no | none | Lowercase adapter slug (`^[a-z0-9][a-z0-9-]{1,63}$`). |
| `subject_type` | `text` | no | none | Check-constrained to `default`, `governance_role`, `department`, or `explicit_grant`. |
| `subject_value` | `text` | no | none | Non-empty subject key (e.g. `*`, `head_of_it`, `president`, `vice_president`, or a department name). |
| `target_role` | `text` | yes | none | Platform role to assign (`null` means no automatic access / deny). |
| `metadata` | `jsonb` | no | `{}` | Rule metadata JSON object (e.g. `{"teams":["members"]}`, `{"backedBy":"vaultwarden","collection":"vercel"}`). |
| `enabled` | `boolean` | no | `true` | Soft toggle for disabling a rule without deleting history. |
| `version` | `integer` | no | `1` | Monotonically incremented by `upsert_access_provisioning_rule`. |
| `updated_by` | `bigint` | yes | none | References `members_main(id)` (`on delete set null`). |
| `created_at` | `timestamptz` | no | `now()` | Creation timestamp. |
| `updated_at` | `timestamptz` | no | `now()` | Last update timestamp. |

Constraints and indexes:

- Primary key on `id`.
- Unique constraint `access_provisioning_rules_platform_subject_unique` on `(platform_id, subject_type, subject_value)`.
- Index `access_provisioning_rules_platform_enabled_idx` on `(platform_id, enabled)`.

### `public.access_provisioning_grants`

Stores explicit per-member platform access grants in the main membership database (`supabase/access_provisioning_rules.sql`). Active grants are evaluated together with `access_provisioning_rules` by `lib/server/access-provisioning/rulesStore.ts`; non-active members always evaluate to zero entitlements.

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| `id` | `uuid` | no | `gen_random_uuid()` | Primary key. |
| `member_id` | `bigint` | no | none | References `members_main(id)` (`on delete cascade`). |
| `platform_id` | `text` | no | none | Lowercase adapter slug (`^[a-z0-9][a-z0-9-]{1,63}$`). |
| `role` | `text` | yes | none | Optional role override; when `null`, inherits the platform's `explicit_grant` rule `target_role`. |
| `metadata` | `jsonb` | no | `{}` | Grant metadata JSON object (e.g. `repoGrants`, `teams`, `collections`). |
| `active` | `boolean` | no | `true` | Soft active flag toggled via `set_access_provisioning_grant`. |
| `expires_at` | `timestamptz` | yes | none | Optional expiration timestamp; expired grants yield zero entitlements. |
| `granted_by` | `bigint` | yes | none | References `members_main(id)` (`on delete set null`). |
| `created_at` | `timestamptz` | no | `now()` | Creation timestamp. |
| `updated_at` | `timestamptz` | no | `now()` | Last update timestamp. |

Constraints and indexes:

- Primary key on `id`.
- Unique constraint `access_provisioning_grants_member_platform_unique` on `(member_id, platform_id)`.
- Indexes `access_provisioning_grants_platform_active_idx` on `(platform_id, active)` and `access_provisioning_grants_member_active_idx` on `(member_id, active)`.

### `public.access_provisioning_rule_audit`

Append-only audit trail recording every seed, create, update, disable, and revoke across `access_provisioning_rules` and `access_provisioning_grants` (`supabase/access_provisioning_rules.sql`).

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| `id` | `bigint` | no | identity | Primary key (`generated always as identity`). |
| `entity_type` | `text` | no | none | Check-constrained to `rule` or `grant`. |
| `entity_id` | `uuid` | no | none | Target `access_provisioning_rules.id` or `access_provisioning_grants.id`. |
| `platform_id` | `text` | no | none | Target platform slug. |
| `action` | `text` | no | none | Check-constrained to `created`, `updated`, `disabled`, `revoked`, or `seeded`. |
| `before_state` | `jsonb` | yes | none | Row snapshot prior to mutation (`null` on create/seed). |
| `after_state` | `jsonb` | yes | none | Row snapshot after mutation. |
| `actor_member_id` | `bigint` | yes | none | Acting `members_main.id` (`null` on migration seed). |
| `actor_user_id` | `uuid` | yes | none | Acting `auth.uid()` (`null` on migration seed). |
| `created_at` | `timestamptz` | no | `clock_timestamp()` | Database-generated audit timestamp. |

Constraints and indexes:

- Primary key on `id`.
- Indexes on `(created_at desc)`, `(platform_id, created_at desc)`, and `(entity_type, entity_id, created_at desc)`.

### `public.access_provisioning_runs`

One planned batch of platform changes (`supabase/access_provisioning_runs.sql`). Created by `planRun` in `lib/server/access-provisioning/orchestrator.ts`; the server writes it with the service role after the Platform Access check.

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| `id` | `uuid` | no | `gen_random_uuid()` | Primary key. |
| `trigger` | `text` | no | none | Check-constrained to `manual`, `joiner`, or `lifecycle`. |
| `started_by` | `bigint` | yes | none | `members_main.id` of the manager who planned the run. No foreign key, so the log outlives a deleted member. |
| `platform_ids` | `text[]` | no | none | 1–32 platform slugs. |
| `status` | `text` | no | `'planned'` | `planned`, `executing`, `finished`, or `cancelled`. |
| `action_count`, `auto_count`, `approval_count`, `manual_count` | `integer` | no | `0` | Planned actions by classification. |
| `succeeded_count`, `failed_count`, `skipped_count` | `integer` | no | `0` | Execution results so far. |
| `created_at`, `updated_at` | `timestamptz` | no | `now()` | |
| `started_at`, `finished_at`, `cancelled_at` | `timestamptz` | yes | none | `finished_at` and `cancelled_at` are required for those statuses. |
| `cancelled_by` | `bigint` | yes | none | `members_main.id` of the manager who cancelled. |

Indexes: primary key, `(status)`, `(created_at desc)`.

### `public.access_provisioning_actions`

One change of one account on one platform inside a run (`supabase/access_provisioning_runs.sql`). Stores no raw API response, token or secret: a failure keeps only `error_code`.

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| `id` | `uuid` | no | `gen_random_uuid()` | Primary key. |
| `run_id` | `uuid` | no | none | References `access_provisioning_runs(id)` (`on delete cascade`; nothing can delete runs). |
| `member_id` | `bigint` | yes | none | `members_main.id`; null for a platform account that belongs to no member. No foreign key. |
| `platform_id` | `text` | no | none | Platform slug. |
| `action` | `text` | no | none | `grant`, `revoke`, or `update`. |
| `role` | `text` | yes | none | Role to grant or update to; for a revoke, the role being removed. |
| `previous_role` | `text` | yes | none | For an update, the role before the change. |
| `identifier` | `text` | no | none | Platform identifier (club email, university email or GitHub username). |
| `classification` | `text` | no | none | `auto`, `approval`, or `manual`. |
| `classification_reasons` | `text[]` | no | `'{}'` | Snake-case reasons, e.g. `revoke`, `privileged_role`, `member_editable_identifier`, `over_run_limit`. |
| `status` | `text` | no | none | `pending_approval`, `approved`, `rejected`, `executing`, `succeeded`, `failed`, `skipped`, `open`, `done`, or `cancelled`. |
| `reason` | `text` | yes | none | Why the change is needed (max 500 characters). |
| `decided_by`, `decided_at` | `bigint`, `timestamptz` | yes | none | Approval, rejection or manual completion. |
| `executed_by`, `executed_at` | `bigint`, `timestamptz` | yes | none | Who started the execution and when it ended. |
| `error_code` | `text` | yes | none | Short code matching `^[a-z0-9_]{1,64}# Database Schema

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
  - `supabase/members_github_username.sql`
  - `supabase/members_university_email.sql`
  - `supabase/nft_requests.sql`
  - `supabase/newsletter_projects.sql`
  - `supabase/coffee_chats.sql`
  - `supabase/access_provisioning_rules.sql` (main membership database; stores editable platform rules, per-member grants, and rule/grant audit history)
  - `supabase/access_provisioning_runs.sql` (main membership database; additive run log for planned platform changes, their approval and results; apply after `access_provisioning_rules.sql`)
  - `supabase/access_provisioning_tally_active_members.sql` (main membership database; gives Active members and advisors Tally access)
  - `supabase/access_provisioning_notion_active_members.sql` (main membership database; gives Active members and advisors Notion access)
  - `supabase/access_provisioning_remove_strapi.sql` (main membership database; disables previously seeded Strapi rules and revokes active Strapi grants)
  - `supabase/access_provisioning_secrets.sql` (standalone; applied to the dedicated isolated Access Provisioning Vault Supabase project, not the main membership database)
  - `supabase/public_members.sql`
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
| `University Email` | `text` | yes | none | University email. Members edit their own; used to match Notion accounts; not exposed through `public_members` (`supabase/members_university_email.sql`). |
| `Linkedin` | `text` | yes | none | LinkedIn URL or handle. |
| `GitHub` | `text` | yes | none | GitHub username or profile URL (`supabase/members_github_username.sql`). |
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

### `public.access_provisioning_rules`

Stores declarative, versioned Central Access Provisioning Engine rules in the main membership database (`supabase/access_provisioning_rules.sql`) so platform defaults, leadership roles, department rules, and explicit-grant role templates can be edited without code deploys.

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| `id` | `uuid` | no | `gen_random_uuid()` | Primary key. |
| `platform_id` | `text` | no | none | Lowercase adapter slug (`^[a-z0-9][a-z0-9-]{1,63}$`). |
| `subject_type` | `text` | no | none | Check-constrained to `default`, `governance_role`, `department`, or `explicit_grant`. |
| `subject_value` | `text` | no | none | Non-empty subject key (e.g. `*`, `head_of_it`, `president`, `vice_president`, or a department name). |
| `target_role` | `text` | yes | none | Platform role to assign (`null` means no automatic access / deny). |
| `metadata` | `jsonb` | no | `{}` | Rule metadata JSON object (e.g. `{"teams":["members"]}`, `{"backedBy":"vaultwarden","collection":"vercel"}`). |
| `enabled` | `boolean` | no | `true` | Soft toggle for disabling a rule without deleting history. |
| `version` | `integer` | no | `1` | Monotonically incremented by `upsert_access_provisioning_rule`. |
| `updated_by` | `bigint` | yes | none | References `members_main(id)` (`on delete set null`). |
| `created_at` | `timestamptz` | no | `now()` | Creation timestamp. |
| `updated_at` | `timestamptz` | no | `now()` | Last update timestamp. |

Constraints and indexes:

- Primary key on `id`.
- Unique constraint `access_provisioning_rules_platform_subject_unique` on `(platform_id, subject_type, subject_value)`.
- Index `access_provisioning_rules_platform_enabled_idx` on `(platform_id, enabled)`.

### `public.access_provisioning_grants`

Stores explicit per-member platform access grants in the main membership database (`supabase/access_provisioning_rules.sql`). Active grants are evaluated together with `access_provisioning_rules` by `lib/server/access-provisioning/rulesStore.ts`; non-active members always evaluate to zero entitlements.

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| `id` | `uuid` | no | `gen_random_uuid()` | Primary key. |
| `member_id` | `bigint` | no | none | References `members_main(id)` (`on delete cascade`). |
| `platform_id` | `text` | no | none | Lowercase adapter slug (`^[a-z0-9][a-z0-9-]{1,63}$`). |
| `role` | `text` | yes | none | Optional role override; when `null`, inherits the platform's `explicit_grant` rule `target_role`. |
| `metadata` | `jsonb` | no | `{}` | Grant metadata JSON object (e.g. `repoGrants`, `teams`, `collections`). |
| `active` | `boolean` | no | `true` | Soft active flag toggled via `set_access_provisioning_grant`. |
| `expires_at` | `timestamptz` | yes | none | Optional expiration timestamp; expired grants yield zero entitlements. |
| `granted_by` | `bigint` | yes | none | References `members_main(id)` (`on delete set null`). |
| `created_at` | `timestamptz` | no | `now()` | Creation timestamp. |
| `updated_at` | `timestamptz` | no | `now()` | Last update timestamp. |

Constraints and indexes:

- Primary key on `id`.
- Unique constraint `access_provisioning_grants_member_platform_unique` on `(member_id, platform_id)`.
- Indexes `access_provisioning_grants_platform_active_idx` on `(platform_id, active)` and `access_provisioning_grants_member_active_idx` on `(member_id, active)`.

### `public.access_provisioning_rule_audit`

Append-only audit trail recording every seed, create, update, disable, and revoke across `access_provisioning_rules` and `access_provisioning_grants` (`supabase/access_provisioning_rules.sql`).

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| `id` | `bigint` | no | identity | Primary key (`generated always as identity`). |
| `entity_type` | `text` | no | none | Check-constrained to `rule` or `grant`. |
| `entity_id` | `uuid` | no | none | Target `access_provisioning_rules.id` or `access_provisioning_grants.id`. |
| `platform_id` | `text` | no | none | Target platform slug. |
| `action` | `text` | no | none | Check-constrained to `created`, `updated`, `disabled`, `revoked`, or `seeded`. |
| `before_state` | `jsonb` | yes | none | Row snapshot prior to mutation (`null` on create/seed). |
| `after_state` | `jsonb` | yes | none | Row snapshot after mutation. |
| `actor_member_id` | `bigint` | yes | none | Acting `members_main.id` (`null` on migration seed). |
| `actor_user_id` | `uuid` | yes | none | Acting `auth.uid()` (`null` on migration seed). |
| `created_at` | `timestamptz` | no | `clock_timestamp()` | Database-generated audit timestamp. |

Constraints and indexes:

- Primary key on `id`.
- Indexes on `(created_at desc)`, `(platform_id, created_at desc)`, and `(entity_type, entity_id, created_at desc)`.

, never an API response. |
| `created_at`, `updated_at` | `timestamptz` | no | `now()` | |

Indexes: primary key, `(status)`, `(platform_id, member_id)`, `(run_id)`, and the unique partial index `access_provisioning_actions_one_open_idx` on `(platform_id, action, lower(identifier))` while `status` is `pending_approval`, `approved`, `executing` or `open`, so the same change cannot be queued twice.

### `public.access_provisioning_secret_audit` (Isolated Vault DB)

Append-only metadata audit log for Central Access Provisioning Engine credentials stored in the dedicated, isolated Access Provisioning Vault Supabase project (`supabase/access_provisioning_secrets.sql`, configured via `ACCESS_VAULT_SUPABASE_URL` / `ACCESS_VAULT_SUPABASE_SERVICE_ROLE_KEY`). This table lives in the isolated Vault project rather than the main membership database and has no dependency on `admin_access.sql` or `members_main`. Records secret rotations and deletions without ever storing secret values.

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| `id` | `bigint` | no | identity | Primary key (`generated always as identity`). |
| `secret_name` | `text` | no | none | Validated Vault secret identifier (`^[a-z0-9][a-z0-9._-]{1,127}$`). |
| `action` | `text` | no | none | Check-constrained to `upserted` or `deleted`. |
| `created_at` | `timestamptz` | no | `clock_timestamp()` | Database-generated audit timestamp. |

Constraints and indexes:

- Primary key on `id`.
- Check constraint restricting `action` to `upserted` or `deleted`.
- Indexes: `access_provisioning_secret_audit_created_idx` on `(created_at desc)` and `access_provisioning_secret_audit_name_created_idx` on `(secret_name, created_at desc)`.

RLS is enabled with no `anon` or `authenticated` policies or grants. All privileges are revoked from `public`, `anon`, `authenticated`, and `service_role`, with only `SELECT` granted to `service_role`; rows are appended exclusively by `upsert_provisioning_secret` and `delete_provisioning_secret`.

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
| `can_manage_access_provisioning()` | `boolean` | Checks whether the authenticated user is an active Head of IT, President, or Vice President in `members_main`: `Status` Active, `Role` Board Member and `Department` President, Vice President or IT & Development. `SECURITY DEFINER`, `search_path = ''`, executable by `authenticated, service_role`. |
| `upsert_access_provisioning_rule(p_platform_id text, p_subject_type text, p_subject_value text, p_target_role text, p_metadata jsonb, p_enabled boolean)` | `public.access_provisioning_rules` | Enforces `can_manage_access_provisioning()`, validates inputs, creates or updates a rule (bumping `version`), and appends a row to `access_provisioning_rule_audit` atomically. `SECURITY DEFINER`, `search_path = ''`, executable by `authenticated`. |
| `set_access_provisioning_grant(p_member_id bigint, p_platform_id text, p_active boolean, p_role text, p_metadata jsonb, p_expires_at timestamptz)` | `public.access_provisioning_grants` | Enforces `can_manage_access_provisioning()`, blocks granting active access to non-active members, creates or updates a member's platform grant, and appends a row to `access_provisioning_rule_audit` atomically. `SECURITY DEFINER`, `search_path = ''`, executable by `authenticated`. |
| `get_provisioning_secret(p_name text)` | `text` | Validates `p_name` against `^[a-z0-9][a-z0-9._-]{1,127}$` and returns `decrypted_secret` from `vault.decrypted_secrets` (or `null`). `SECURITY DEFINER`, `search_path = ''`, service-role only. |
| `upsert_provisioning_secret(p_name text, p_secret text, p_description text)` | `uuid` | Validates `p_name` and non-empty `p_secret`, updates via `vault.update_secret` or creates via `vault.create_secret`, appends `'upserted'` to `access_provisioning_secret_audit` (never logging `p_secret`), and returns the secret UUID. `SECURITY DEFINER`, `search_path = ''`, service-role only. |
| `list_provisioning_secret_names()` | `table(name text, description text, updated_at timestamptz)` | Lists validly named secret metadata from `vault.secrets` ordered by `name asc`; never returns decrypted values. `SECURITY DEFINER`, `search_path = ''`, service-role only. |
| `delete_provisioning_secret(p_name text)` | `boolean` | Validates `p_name`, deletes matching rows from `vault.secrets`, appends `'deleted'` to `access_provisioning_secret_audit` when removed, and returns whether a row was deleted. `SECURITY DEFINER`, `search_path = ''`, service-role only. |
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

### Access Provisioning Rules And Grants (Main Membership Database)

- `supabase/access_provisioning_rules.sql` targets the main membership database (`public.members_main`), enabling RLS on `access_provisioning_rules`, `access_provisioning_grants`, and `access_provisioning_rule_audit`.
- Direct privileges are revoked from `public`, `anon`, `authenticated`, and `service_role`, with only `SELECT` granted to `authenticated` and `service_role`.
- `access_provisioning_rules` and `access_provisioning_rule_audit` are readable only by authenticated users satisfying `public.can_manage_access_provisioning()` (Active Head of IT, President, or Vice President).
- `access_provisioning_grants` is readable by provisioning managers (`public.can_manage_access_provisioning()`) and by the grant's owning member (`member_id = public.current_member_id()`).
- All rule and grant mutations are routed exclusively through the `SECURITY DEFINER` RPCs `upsert_access_provisioning_rule` and `set_access_provisioning_grant`, which independently enforce `can_manage_access_provisioning()`, block active grants for non-active members, increment rule versions, and write atomic audit entries.
- `supabase/access_provisioning_runs.sql` enables RLS on `access_provisioning_runs` and `access_provisioning_actions`. Both are readable only through `public.can_manage_access_provisioning()`. There are no client write policies: `authenticated` has `SELECT` only, `anon` has nothing, and `service_role` has `SELECT`, `INSERT` and `UPDATE` but no `DELETE`. The server writes after its own Platform Access check, and the orchestrator is the only caller of adapter `grantAccess`/`revokeAccess`.

### Access Provisioning Secrets (Isolated Vault Project)

- `supabase/access_provisioning_secrets.sql` is 100% standalone and targets the **dedicated, isolated Access Provisioning Vault Supabase project** (`ACCESS_VAULT_SUPABASE_URL` / `ACCESS_VAULT_SUPABASE_SERVICE_ROLE_KEY`), separate from the main membership database. It enables `supabase_vault` (`vault` schema) and has no dependency on `supabase/admin_access.sql` or `public.members_main`.
- The isolated Vault database has zero browser or end-user access: `public.access_provisioning_secret_audit` enables RLS, revokes all privileges from `public`, `anon`, `authenticated`, and `service_role`, grants only `SELECT` to `service_role`, and defines no `anon` or `authenticated` policies.
- All four `*_provisioning_secret*` RPCs (`get_provisioning_secret`, `upsert_provisioning_secret`, `list_provisioning_secret_names`, `delete_provisioning_secret`) are `SECURITY DEFINER` with `set search_path = ''`, revoke `EXECUTE` from `public`, `anon`, and `authenticated`, and grant `EXECUTE` exclusively to `service_role`.
- Next.js server routes authenticate callers and verify Board/IT permissions against the main membership database before calling the isolated Vault project via `service_role`. Browser roles never have access to `vault.secrets`, `vault.decrypted_secrets`, or `public.access_provisioning_secret_audit`.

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
