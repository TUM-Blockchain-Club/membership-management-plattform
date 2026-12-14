# Recruiting contracts (E0)

> **Email setup** uses single-account Gmail OAuth for recruiting-user@ and the verified recruiting@ Google Group alias.
> See `docs/maintenance/recruiting-email-setup.md` for the current instructions.

The binding interfaces between the database (`supabase/recruiting.sql`), the shared TypeScript
modules (`lib/recruiting/*`, `lib/server/recruiting/*`) and every epoch. Types named here live in
`lib/recruiting/types.ts`. Change this file and `types.ts` first, then the code (plan §14 rule 4).

## 1. Conventions

- **Application id** is a `uuid`, globally unique. Every RPC and route takes `application_id` alone;
  the cycle is resolved internally. The physical table is `recruiting_applications_<slug>` (one per
  cycle, created by a trigger when a `recruiting_cycles` row is inserted).
- **Member ids** are `members_main.id` (`bigint`, JSON number).
- **Timestamps** are ISO 8601 strings with offset, as Postgres/PostgREST emit them
  (`2027-01-11T08:30:00.123456+00:00`). Send them back unchanged (e.g. `expected_updated_at`).
- **RPC results** are `jsonb`: `{ ok: true, ... }` or `{ ok: false, error, field?, reason?, cycle_id? }`.
  RPCs never raise for business errors; an exception means a bug or a missing migration.
- **Platform RPCs** are executable by `service_role` only and take `p_actor_member_id`. Routes check
  the capability first with `requireRecruitingApi()` (`lib/server/recruiting/access.ts`); the RPC
  checks it again with `recruiting_member_can`.
- **Tables** are server-only (RLS on, no policies, no `anon`/`authenticated` privileges). The service
  role may read and write them directly where no RPC exists (listed per epoch below).
- **`updated_at`** on applications is the optimistic-concurrency token. It changes on pipeline and
  answer changes only. Email bookkeeping (`last_outbound_at`, `last_inbound_at`, `gmail_thread_id`,
  `follow_up_count`, `next_follow_up_at`, `unresponsive_at`) and CV bookkeeping (`cv_path`,
  `cv_status`) do **not** bump it, so background jobs never cause "conflict".

### Error codes

| Code | Meaning | HTTP (`statusForRecruitingError`) |
| --- | --- | --- |
| `not_open` | No cycle is open and the next one has not started | 400 |
| `deadline_passed` | The open window ended | 400 |
| `duplicate_email` | Same normalized email already applied in this cycle | 409 |
| `invalid_field` | `field` failed; `reason` is `required`, `type`, `too_long`, `option`, `range`, `format`, `consent`, or for `cv`: `format`, `too_large` | 400 |
| `cv_missing` | CV not found in storage, missing, or already used (`reason`: `missing`, `not_found`, `already_used`) | 400 |
| `rate_limited` | More than 5 submissions per fingerprint in 10 minutes | 429 |
| `forbidden` | Actor lacks the capability | 403 |
| `not_found` | Application/cycle/template/message does not exist | 404 |
| `conflict` | `expected_updated_at` is stale (body also has the current `application`), or a cycle id exists | 409 |
| `invalid_transition` | Action not allowed from the current stage/outcome | 409 |
| `missing_booking_link` | Invite/accept without the actor's booking link | 400 |
| `invalid_payload` | Bad argument; `field` names it | 400 |
| `missing_variable` | Template lacks a required `{{variable}}` (`field`) | 400 |
| `overlap` | Cycle window overlaps another cycle | 409 |
| `invalid_state` | Outbox message not in the expected state | 409 |

### Capabilities

`recruiting_member_can(member_id, capability)` / `getRecruitingCapabilities()`:

| Capability | Who |
| --- | --- |
| `access` | `Role = 'Board Member'` or an `admin_assignments` row with scope `recruiting` |
| `edit_templates` | Board Member |
| `manage_cycles` (create cycles, edit dates, reopen, Settings page) | Board Member (the non-board `recruiting` scope is not enough). `supabase/recruiting.sql` alone limits it to Board Members whose `Department` contains `President` or `Vice President`; `supabase/recruiting_e10_board_manage_cycles.sql` widens it to every Board Member |

Status is not checked (same as `check_email_has_admin_scope`); inactive members keep access until the
scope is revoked or the role changes. UI visibility additionally applies Normal Member View:
`canShowRecruitingWorkspace({ isBoardMember, hasRecruitingScope, forceMemberView })`.
`check_email_can_manage_recruiting(email)` exists for parity with other features.

## 2. Website (anon key, server-side only)

### 2.1 Read the cycle: view `recruiting_public_cycle`

`select * from recruiting_public_cycle` returns 0 or 1 row (`RecruitingPublicCycle`): the open cycle,
else the next upcoming one, else the most recently closed one.

```json
{ "id": "sose-2027", "name": "SoSe 27", "opens_at": "...", "closes_at": "...",
  "phase": "upcoming | open | screening | closed", "form_version": 1, "form_definition": { ... } }
```

Compute the open/closed switch and countdown in the browser from `opens_at`/`closes_at`.

On platform Preview, an authenticated reviewer can request a single pending file check
with `POST /api/recruiting/applications/<id>/cv` and `x-recruiting-intent: prepare-cv`.
This endpoint never processes other applications, cleans the bucket or sends mail.
Production uses its scheduled CV worker.

### 2.2 Upload the CV (signed upload URL under `incoming/`)

The storage policy lets `anon` create objects only in bucket `recruiting-cvs` with names matching
`^incoming/[A-Za-z0-9][A-Za-z0-9._-]{0,127}\.(pdf|docx)$`. The private bucket accepts PDF and DOCX up to 5 MiB.

```ts
// website server route POST /api/apply/cv-upload-url (anon key)
const path = `incoming/${crypto.randomUUID()}.pdf`
const { data, error } = await supabase.storage.from('recruiting-cvs').createSignedUploadUrl(path)
// → { signedUrl, token, path }; return { path, token } to the browser
// browser: await supabase.storage.from('recruiting-cvs').uploadToSignedUrl(path, token, file, { contentType: 'application/pdf' })
```

The browser uploads directly to Supabase (5 MB does not fit through a Vercel function). The CV is
checked again by `recruiting_submit_application` (exists, ≤ 5 MiB, matching PDF or DOCX MIME type, not used by another
application) and later by E4's `cv-check` job, which converts DOCX, compresses the PDF and saves it to `<cycle_id>/<application_id>.pdf`.

### 2.3 `recruiting_submit_application(p_payload jsonb, p_cv_path text, p_client_fingerprint text, p_idempotency_key uuid default null)`

- `p_payload`: answers keyed by form field `key` (section 5); no `cv` key.
- `p_client_fingerprint`: any stable per-client string, e.g. the client IP; it is SHA-256 hashed.
  Always send one; missing fingerprints share one bucket.
- `p_idempotency_key`: a UUID the browser generates once per form attempt; a retry returns the
  original `{ ok: true, reference }`.

Order: idempotency → throttle (5 attempts per fingerprint per 10 minutes, failed attempts count) →
open window → field validation → CV → duplicate email → insert.

```json
{ "ok": true, "reference": "TBC-S27-7K2QF", "cycle_id": "sose-2027" }
{ "ok": false, "error": "deadline_passed", "cycle_id": "sose-2027" }
{ "ok": false, "error": "invalid_field", "field": "hours_per_week", "reason": "range" }
```

On success: application (`source = 'website'`, `stage = 'applied'`, `cv_status = 'pending_check'`), a
`submitted` event and, if the cycle's `automation_enabled`, a queued `application_received` message
with variables `first_name`, `full_name`, `cycle_name`, `withdraw_link`
(`recruiting_settings.website_base_url` + `/membership/withdraw?token=<64 hex>`). Only the token's
SHA-256 is stored.

### 2.4 `recruiting_withdraw_preview(p_token text)` → `RecruitingWithdrawPreviewResult`

`{ ok, status: 'active' | 'withdrawn' | 'decided' | 'invalid', cycle_name, first_name }` (names are
null when invalid). Read-only: safe for link scanners.

### 2.5 `recruiting_withdraw_application(p_token text)` → `RecruitingWithdrawResult`

`{ ok: true, status: 'withdrawn' }` (also when already withdrawn), `{ ok: false, status: 'decided' | 'invalid' }`.
Sets outcome `withdrawn` (`outcome_by = null`), logs `withdrawn` with `{ by: 'applicant' }`, queues
`withdrawal_confirmed` when automation is enabled. Call only on the button POST.

## 3. Platform RPCs (service role; typed wrappers in `lib/server/recruiting/db.ts`)

| RPC | Capability | Returns |
| --- | --- | --- |
| `recruiting_create_cycle(p_actor_member_id, p_id, p_name, p_opens_at, p_closes_at, p_screening_due_at, p_automation_enabled = true)` | manage_cycles | `{ ok, cycle }` · `forbidden`, `invalid_payload` (`id`, `name`, `dates`), `conflict` (`id`), `overlap` |
| `recruiting_update_cycle_dates(p_actor_member_id, p_id, p_opens_at, p_closes_at, p_screening_due_at, p_name = null, p_automation_enabled = null)` | manage_cycles | `{ ok, cycle }` · `forbidden`, `invalid_payload`, `overlap`, `not_found` |
| `recruiting_set_booking_url(p_actor_member_id, p_url)` | access | `{ ok, booking_url }` · `forbidden`, `invalid_payload` (https only, ≤ 500 chars; null/empty clears). Sets the actor's own link. |
| `recruiting_transition(p_actor_member_id, p_application_id, p_action, p_payload = {}, p_expected_updated_at = null)` | access (reopen: manage_cycles) | `{ ok, application, message_id }` · see 3.1 |
| `recruiting_add_manual_application(p_actor_member_id, p_cycle_id, p_payload, p_cv_path = null)` | access | `{ ok, application_id, reference, cycle_id }` · `forbidden`, `not_found`, `invalid_field`, `cv_missing`, `duplicate_email`. Ignores the cycle dates, `source = 'manual'`, `added_by_member_id`, CV optional (if given: same `incoming/` checks), no email, no withdraw token. |
| `recruiting_submit_review(p_actor_member_id, p_application_id, p_state, p_scores = {}, p_recommendation = null, p_comment = null)` | access | `{ ok, review }` · `forbidden`, `not_found`, `invalid_payload` (`state`, `scores`, `recommendation`, `comment`). Upserts the actor's `board` review. `submitted` needs exactly the 5 rubric keys with integers 1–4 and a recommendation; `skipped` stores `{}`/null. |
| `recruiting_toggle_potential(p_actor_member_id, p_application_id)` | access | `{ ok, marked }` |
| `recruiting_add_note(p_actor_member_id, p_application_id, p_body)` | access | `{ ok, note }` · body 1–5000 chars after trimming |
| `recruiting_update_template(p_actor_member_id, p_key, p_subject, p_body_md)` | edit_templates | `{ ok, template }` · `forbidden`, `not_found`, `invalid_payload` (`subject` 1–200, `body_md` 1–20000), `missing_variable` |
| `recruiting_member_can(p_member_id, p_capability)` | – | boolean |
| `recruiting_cycle_phase(p_cycle_id text)` / `recruiting_cycle_phase(recruiting_cycles)` | – | `upcoming`, `open`, `screening`, `closed` |

`application` in results is the full row minus `withdraw_token_hash` (`RecruitingApplicationRecord`).

### 3.1 `recruiting_transition`

Locks the row (`FOR UPDATE`). If `p_expected_updated_at` is given and differs →
`{ ok: false, error: 'conflict', application }`. Then (rules = `lib/recruiting/pipeline.ts`):

| Action | From | Effect | Payload | Queued template (automation on) |
| --- | --- | --- | --- | --- |
| `invite` | `applied`, active | stage `invited`, owner = actor; needs actor booking link | – | `interview_invite` |
| `schedule` | `invited` or `scheduled` (reschedule), active | stage `scheduled`, `interview_at`; `co_interviewer_member_ids` replaced when the key is sent (≤ 5 existing members, deduplicated) | `{ interview_at: ISO string, co_interviewer_member_ids?: number[] }` | – |
| `mark_interviewed` | `scheduled`, active | stage `interviewed` | – | – |
| `accept` | any stage, active | outcome `accepted`, owner = actor, `final_department`; needs actor booking link | `{ final_department?: Department \| null }` | `acceptance` |
| `reject` | any stage, active | outcome `rejected`, `rejection_reason` | `{ reason?: string ≤ 2000 }` | `rejection` |
| `withdraw` | any stage, active | outcome `withdrawn` (board-recorded) | – | – |
| `reopen` | any outcome | clears outcome, `final_department`, `rejection_reason`, `unresponsive_at` | – | – |

Every action writes a `recruiting_events` row (`invited`, `scheduled`/`rescheduled`, `interviewed`,
`accepted`, `rejected`, `withdrawn`, `reopened`) with the payload plus `from_stage`, `to_stage`,
`from_outcome`, `to_outcome`. Invite/accept with automation on set `next_follow_up_at = now() + 4 days`,
`follow_up_count = 0`; any other action clears `next_follow_up_at`. With `automation_enabled = false`
actions work but nothing is queued (`message_id: null`).

Message `variables`: `first_name`, `full_name`, `cycle_name`, `sender_name` (actor `Name`),
`sender_role` (actor `Department`, else `Role`), `booking_link` (actor's link). `last_outbound_at` is
set only when E4 marks the message sent.

After a successful transition with a `message_id`, the route calls
`dispatchMessage(messageId)` (`lib/server/recruiting/mail/dispatch.ts`, stub until E4).

### 3.2 Outbox (E4)

| RPC | Behaviour |
| --- | --- |
| `recruiting_claim_messages(p_limit = 10, p_message_id = null)` → `RecruitingMessageRow[]` | `FOR UPDATE SKIP LOCKED`; outbound rows with `state = 'queued' and next_attempt_at <= now()` (or stuck in `sending` for 15 minutes: at-least-once after a crash) become `sending`, `attempts + 1`, `claimed_at = now()`. Limit 1–100. |
| `recruiting_mark_message_sent(p_id, p_gmail_message_id, p_gmail_thread_id, p_subject, p_html, p_text, p_from_email = null)` | Only from `sending`. Stores the rendered email, sets application `last_outbound_at = now()` and `gmail_thread_id` if empty, logs `message_sent`. `{ ok, message }` · `not_found`, `invalid_state`. |
| `recruiting_mark_message_failed(p_id, p_error)` | Only from `sending`. Back to `queued` with `next_attempt_at = now() + 2^(attempts-1) minutes`; at 8 attempts → `failed` and a `message_failed` event. `{ ok, state, next_attempt_at, attempts }`. |

E4 writes directly (service role) for: inbound rows in `recruiting_messages` (`direction 'in'`,
`state 'received'`, headers only), application `last_inbound_at`, `follow_up_count`,
`next_follow_up_at`, `unresponsive_at`, `cv_path`, `cv_status`, `recruiting_gmail_sync`, and queueing
follow-ups (insert `queued` rows with template `*_follow_up` and `variables` incl. `follow_up_number`;
log `follow_up_queued`/`marked_unresponsive`/`reply_received`/`cv_checked` events). Prefer adding an
RPC in `supabase/recruiting_e4_*.sql` where a step must be atomic.

## 4. Tables (summary; full list in `docs/database/schema.md`)

`recruiting_settings`, `recruiting_form_versions`, `recruiting_cycles`, `recruiting_applications`
(partitioned), `recruiting_reviews`, `recruiting_potential_marks`, `recruiting_notes`,
`recruiting_messages`, `recruiting_email_templates`, `recruiting_events`, `recruiting_saved_views`,
`recruiting_gmail_sync`, `recruiting_submission_attempts`, plus `members_main.booking_url`.

**Saved views** have no RPC: E2 reads/writes `recruiting_saved_views` with the service role, scoped by
`owner_member_id = actor` for personal views; shared views (`shared = true`) are visible to everyone
with `access` and editable by their owner. `config` is `RecruitingSavedViewConfig`.

## 5. Form definition JSON

`recruiting_form_versions.definition` and `lib/recruiting/form-v1.json` (single source; the SQL seed
is checked against it). Type `RecruitingFormDefinition`:

```ts
{ version: 1, title: string,
  steps: [{ key: 'about_you' | 'studies' | 'your_story' | 'departments' | 'cv_consent', title }],
  fields: [{
    key: string,                // stable snake_case answer key
    step: StepKey, label: string, help: string | null,
    type: 'short_text' | 'long_text' | 'email' | 'url' | 'select' | 'yes_no' | 'checkbox'
        | 'number' | 'rating_group' | 'file' | 'consent',
    required: boolean,
    maps_to: string,            // column | 'answers' | 'department_ratings' | 'cv_path' | 'privacy_consent_at'
    options?: { value, label }[],      // select; rating_group items
    suggestions?: string[],            // datalist for short_text
    min?, max?, maxLength?,            // number / rating_group range; text length in characters
    showIf?: { field, equals },        // shown only when that answer equals the value
    placeholder?, checkboxLabel?, accept?, maxBytes?
  }] }
```

Answer value per type: text/email/url/select → string; `yes_no`/`checkbox`/`consent` → boolean
(`consent` must be `true`); `number` → integer; `rating_group` → `{ [option.value]: integer }` with
every option; `file` → not in the payload (`p_cv_path`). Hidden `showIf` fields are ignored. Strings
are trimmed; bare links (`linkedin.com/in/x`) get `https://`. `validateApplicationAnswers` /
`validateFormStep` (`lib/recruiting/validate.ts`) mirror the SQL rules exactly.

Version 1 keys: `full_name`, `email`, `linkedin_url`, `github_url`, `in_munich`, `motivation_remote`
(if not in Munich), `university` (TUM/LMU/Other), `university_other`, `subject`, `degree`
(Bachelor/Master/PhD/Other), `degree_other`, `semester` (`1`–`10`, `11+`, `not_enrolled`),
`blockchain_connection`, `proud_projects`, `stand_out`, `hackathon_before`, `hackathon_experience`
(if yes), `own_initiative`, `department_ratings` (7 departments, 0–5), `hours_per_week` (1–40),
`onboarding_available`, `cv`, `privacy_consent`.

Versions 100 and up are published by the form editor (experiment, `docs/recruiting/form-editor.md`):
same schema and field types, the same core keys as the version they were edited from, plus optional
string-valued questions stored in `answers` under keys like `q_1a2b3c4d`. Renderers must not assume a
fixed key list beyond the core keys.

## 6. Projections

- `RecruitingApplicationListItem`: the light row for tables, boards and the dashboard (typed columns,
  pipeline fields, email timestamps, `review_count`, `my_review_state`, `average_score` and
  `recommendation_tally` (null until the viewer reviewed or skipped), `potential_mark_member_ids`,
  `pending_message_state`, `duplicate_name`). Status, warnings and waiting indicators are computed with
  `getRecruitingIndicators` and `getRecruitingWarnings`.
- `RecruitingApplicationDetail`: list item + long answers, notes, events, messages (no bodies), marks,
  `my_review`, `reviews` (null while hidden), `members` map.

Built by E2 in `lib/server/recruiting/queries.ts`.

## 7. REST endpoints per epoch

All under `/api/recruiting`, JSON, guarded by `requireRecruitingApi(capability)`. Errors:
`RecruitingApiError` `{ ok: false, error, message, field? }` with the HTTP status from
`statusForRecruitingError` (401 `unauthorized`, 503 `setup_required`).

| Epoch | Method and path | Capability | Request | Response |
| --- | --- | --- | --- | --- |
| E2 | `GET /applications?cycle=<id>` | access | – | `RecruitingApplicationsResponse` |
| E2 | `GET /applications/[applicationId]` | access | – | `RecruitingApplicationDetailResponse` |
| E2 | `POST /applications/manual` | access | `{ cycle_id, answers, cv_path? }` | `{ ok, application_id, reference }` |
| E2 | `POST /applications/[applicationId]/notes` | access | `{ body }` | `{ ok, note }` |
| E2 | `POST /applications/[applicationId]/marks` | access | – (toggle) | `{ ok, marked }` |
| E2 | `GET /applications/[applicationId]/cv` | access | – | `{ ok, url }` (signed, ≤ 10 min) |
| E2 | `GET/POST /views`, `PATCH/DELETE /views/[viewId]` | access | `{ name, shared, position, config }` | `{ ok, views }` / `{ ok, view }` |
| E2 | `PUT /booking-link` | access | `{ url: string \| null }` | `{ ok, booking_url }` |
| E3 | `GET /review-queue?cycle=<id>` | access | – | `{ ok, items: RecruitingApplicationListItem[] }` (not yet reviewed by viewer, fewest reviews first, then oldest) |
| E3 | `PUT /reviews/[applicationId]` | access | `{ state, scores?, recommendation?, comment? }` | `{ ok, review, reviews }` (others' reviews now visible) |
| E4 | `GET /applications/[applicationId]/messages` | access | – | `{ ok, messages }` |
| E4 | `POST /applications/[applicationId]/messages/[messageId]/retry` | access | – | `{ ok, state }` |
| E4 | `GET/POST /api/cron/recruiting/[job]` (`outbox`, `cv-check`, `gmail-sync`, `follow-ups`) | `Authorization: Bearer CRON_SECRET` | – | `{ ok, processed }` |
| E5 | `GET /templates` | access | – | `{ ok, templates: RecruitingEmailTemplateRow[], can_edit }` |
| E5 | `PUT /templates/[key]` | edit_templates | `{ subject, body_md }` | `{ ok, template }` |
| E5 | `GET /cycles` | access | – | `{ ok, cycles: RecruitingCycle[] }` |
| E5 | `POST /cycles` | manage_cycles | `{ id, opens_at, closes_at, screening_due_at, automation_enabled? }`; `id` must be canonical (`sose-2027`, `wise-2027-28`), the name is derived from it (`SoSe 27`, `WiSe 27/28`) and a `name` in the body is ignored | `{ ok, cycle }` |
| E5 | `PATCH /cycles/[cycleId]` | manage_cycles | `{ opens_at, closes_at, screening_due_at, name? }` | `{ ok, cycle }` |
| E6 | `POST /applications/[applicationId]/actions` | per action | `{ action, payload?, expected_updated_at }` | `RecruitingActionResponse` (`message` = dispatch result) |
| E6 | `POST /applications/[applicationId]/actions/preview` | access | `{ action }` | `{ ok, to, subject, html, text }` (rendered email for the approval pop-up) |
| E6 | `POST /applications/bulk` | access | `{ action: 'reject' \| 'mark_potential', items: { id, expected_updated_at }[], payload? }` | `{ ok, results: { id, ok, error? }[] }` |
| E7 | `GET /dashboard?cycle=<id>` | access | – | `{ ok, cycle, metrics }` (shape owned by E7) |

## 8. Templates

Keys, labels, required and available variables: `lib/recruiting/templateDefinitions.ts`. Required:
`application_received` → `withdraw_link`; `interview_invite` and `interview_invite_follow_up` →
`booking_link`. Variables are `{{name}}` (spaces inside braces allowed). The seeded defaults use single
newlines as line breaks (render Markdown with `breaks: true`). Renderer contract (E4):
`renderEmail({ subject, body_md }, variables) → { subject, html, text }` in `lib/recruiting/templates.ts`.

## 9. Test data

`tests/fixtures/recruiting.mjs`: `buildRecruitingFixture({ seed, count, cycleId, opensAt?, closesAt?, screeningDueAt? })`
and `fixtureToSql(fixture, { includeMembers })`. Deterministic, fake (`@example.invalid`), fake members
with ids 990001–990005 (four board incl. President/VP, one delegate without the scope row), all stages
and outcomes, reviews, marks, notes, outbound and inbound messages, one failed send; automation is off
and nothing is left `queued`.
