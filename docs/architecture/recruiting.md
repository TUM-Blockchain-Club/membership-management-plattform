# Recruiting

Status: first version (E8). The coordinator extends it after integration. Design rationale and the
full delivery plan live in `docs/recruiting/plan.md`; binding interfaces in
`docs/recruiting/contracts.md`; tables in `docs/database/schema.md`.

Recruiting replaces the Tally form + Google Sheet + personal inboxes of earlier semesters with one
pipeline: the club website writes applications straight into Supabase, the board works them in the
`/recruiting` workspace of this platform, and every applicant email goes out from
`recruiting@tum-blockchain.com` through the Gmail API.

## Components

| Component | Where | Responsibility |
| --- | --- | --- |
| Website form and withdraw page | website repo: `/membership/apply`, `/membership/withdraw` | Reads the live cycle from `recruiting_public_cycle`, uploads the CV to `recruiting-cvs/incoming/` with a signed upload URL, calls `recruiting_submit_application` / `recruiting_withdraw_*` with the server-only anon key. Never reads applications. |
| Database | `supabase/recruiting.sql` (+ later `supabase/recruiting_e*.sql`) | Tables, one partition per semester, RLS lock-down, all business rules in security-definer RPCs (submission validation, transitions, permissions, outbox claims). |
| Shared domain code | `lib/recruiting/*` | Pure, I/O-free: form definition (`form-v1.json`), validation mirror, pipeline transition table, rubric, knockout warnings, indicators, template definitions and rendering. |
| Server helpers | `lib/server/recruiting/*` | Access checks (`access.ts`), typed RPC wrappers (`db.ts`), list/detail queries (`queries.ts`), mail dispatch (`mail/**`). |
| Workspace UI | `app/(dashboard)/recruiting/**`, `app/dashboard/tabs/recruiting/**` | Table/board views, side panel, review queue, dashboard, questions, templates, semester settings. |
| API routes | `app/api/recruiting/**` | Guarded by `requireRecruitingApi(capability)`; call the service-role RPCs with an explicit actor. |
| Background jobs | `app/api/cron/recruiting/[job]` (scheduled in `vercel.json`) | Outbox, CV check, Gmail reply sync, follow-ups. |
| Importer | `scripts/import-recruiting-tally.mjs`, `scripts/lib/recruiting-import/**` | One-off import of a Tally export + board tracker (WiSe 2026/27). |

## Data flow

```mermaid
sequenceDiagram
  participant A as Applicant (browser)
  participant W as Website server (anon key)
  participant DB as Supabase (Postgres + Storage)
  participant P as Platform (/api/recruiting, service role)
  participant C as Cron (/api/cron/recruiting)
  participant G as Gmail API (recruiting@)

  A->>W: open /membership/apply
  W->>DB: select recruiting_public_cycle
  A->>DB: upload CV to recruiting-cvs/incoming/<uuid>.pdf (signed URL)
  A->>W: submit answers
  W->>DB: recruiting_submit_application(payload, cv_path, fingerprint)
  DB-->>DB: insert application + "submitted" event + queued application_received
  C->>DB: cv-check: verify PDF, move to <cycle>/<application_id>.pdf
  C->>DB: recruiting_claim_messages
  C->>G: send confirmation (withdraw link)
  P->>DB: recruiting_transition(actor, id, invite|schedule|...|accept|reject)
  DB-->>DB: state + event + queued email in one transaction
  P->>G: dispatchMessage(messageId) right away
  C->>G: gmail-sync (headers only) → last_inbound_at
  C->>DB: follow-ups after 4 and 8 days, then unresponsive
```

Key rules:

- **Transactional outbox.** A state change and its email row are written together; the route then
  sends immediately and the per-minute `outbox` job retries (`FOR UPDATE SKIP LOCKED`, exponential
  backoff, `failed` after 8 attempts).
- **`automation_enabled = false`** on a cycle (imported semesters) means nothing is ever queued: no
  confirmations, no transition emails, no follow-ups. Transitions still work.
- **`updated_at`** is the optimistic-concurrency token for pipeline actions; email and CV
  bookkeeping do not bump it.

## One table per semester

`recruiting_applications` is `PARTITION BY LIST (cycle_id)`; each cycle has its own physical table
`recruiting_applications_<slug>` (e.g. `recruiting_applications_wise_2026_27`). Inserting a row into
`recruiting_cycles` fires a trigger that calls `recruiting_ensure_partition`, which creates the
partition, enables RLS and revokes all `anon`/`authenticated` privileges (partitions do not inherit
them). Application ids are UUIDs and treated as globally unique; code queries the parent with
`cycle_id = ...`. Supporting tables (reviews, marks, notes, messages, events) carry `cycle_id` and
are not partitioned. Only one cycle can be open at a time (exclusion constraint on the open window).

## Permissions

| Capability | Who | Used for |
| --- | --- | --- |
| `access` | Board Members, plus anyone with the `recruiting` scope in Admin Access | Everything in the workspace: views, reviews, marks, notes, manual add, all pipeline actions |
| `edit_templates` | Board Members | Templates page |
| `manage_cycles` | Board Members whose Department contains President or Vice President | Create semesters, edit dates, reopen outcomes |

Checked twice: in the route (`requireRecruitingApi`) and in every RPC
(`recruiting_member_can(p_actor_member_id, capability)`). Recruiting tables have RLS on and no
policies; only the service role (platform server) and the website's two anon RPCs reach them. The
sidebar entry follows the effective board-tool permission, so Normal Member View hides it. CVs are
served only through short-lived signed URLs from a guarded route.

## Background jobs

`/api/cron/recruiting/[job]`, protected by `Authorization: Bearer CRON_SECRET`:

| Job | Schedule | Work |
| --- | --- | --- |
| `outbox` | every minute | Send queued messages (website-queued and retries). |
| `cv-check` | every minute | Check PDF bytes of new uploads, move them to `<cycle>/<application_id>.pdf`, set `cv_status`; delete unused `incoming/` objects older than a day. |
| `gmail-sync` | every minute | Reply sync through the Gmail history API (metadata only). |
| `follow-ups` | hourly | Queue follow-ups after 4 and 8 days, then mark unresponsive (only cycles with automation). |

Gmail setup: `docs/maintenance/recruiting-gmail-setup.md`.

## Local development

Use the local Supabase stand-in (`docs/maintenance/local-stack.md`); it applies
`supabase/recruiting.sql` (and `recruiting_e*.sql`) and seeds members 1–12 (1 President, 2 VP,
3–9 Board Members).

```bash
export LOCAL_STACK_PORT_BASE=55600 LOCAL_STACK_DIR=$PWD/.local-stack   # pick your own base
pnpm local:start
set -a; . .local-stack/platform.env; set +a
pnpm dev -p 3000              # DEV_AUTH_BYPASS_MEMBER_ID=1 acts as the President
pnpm local:stop
```

Tests: `pnpm test:recruiting` (domain), `pnpm test:recruiting:db` (SQL against a throwaway
cluster), `pnpm test:recruiting:import` (importer with synthetic CSV/XLSX). Tests only use synthetic
data (`tests/fixtures/recruiting.mjs`, generated files); real applicant files never enter the repo.

## Importing a semester (WiSe 2026/27)

The importer reads the Tally CSV export and the board tracker (`.xlsx` download of the Google Sheet)
and writes the cycle, applications, notes and activity entries in **one transaction**. It never
queues or sends email.

### Inputs

Keep real files outside the repository or in the git-ignored `imports/` folder:

- `wise-2026-27-tally.csv` — Tally export (all columns).
- `wise-2026-27-tracker.xlsx` — tracker; sheet `Applicants`, joined by `Tally ID`. Formula columns
  (Stage, Duplicate check, Top interest) are read from their cached values, so download the file
  from Google Sheets after it has recalculated.
- An owner mapping `wise-2026-27-owners.local.json`: tracker first names → `members_main.id`.
  `"A/B"` in the tracker means owner A, co-interviewer B. Keys starting with `_` are comments.

  ```json
  { "_comment": "tracker names -> members_main.id", "Firstname": 123, "Othername": 456 }
  ```

### Run

```bash
# 1. Dry run: parses, validates and, with a database URL, runs everything in a transaction that is
#    rolled back. Prints counts only (add --show-rows to list Tally submission ids per warning).
node scripts/import-recruiting-tally.mjs \
  --csv imports/wise-2026-27-tally.csv --tracker imports/wise-2026-27-tracker.xlsx \
  --owners imports/wise-2026-27-owners.local.json \
  --cycle wise-2026-27 --name "Winter semester 2026/27" --actor <president member id> --dry-run

# 2. Import (same command without --dry-run). DATABASE_URL or --database-url selects the database.
# 3. Run it again: every application must report "unchanged".
```

Options: `--opens-at`, `--closes-at`, `--screening-due-at` (ISO with offset, or local Berlin time);
defaults for WiSe 2026/27 are 00:00 Europe/Berlin on the day before the first submission, 15 Nov 2026
23:59 Europe/Berlin (website deadline), and closes + 14 days. `--csv-timezone` (default `UTC`: Tally
exports UTC timestamps; the tracker shows the same submissions in Berlin time). `--json` prints the
report as JSON.

The database connection uses `psql` (PostgreSQL client binaries; `PG_BIN` to choose). The URL is
handed to psql as libpq environment variables and the data as one base64 line on stdin, so no value
is ever concatenated into SQL.

### What it writes

| Source | Target |
| --- | --- |
| Tally answers | Typed columns, `answers` (essays, `tally_submission_id`, `tally_respondent_id`, `<key>_raw` originals when normalisation changed a value) and `department_ratings`; `source = 'import'`, `submitted_at` from the CSV, `privacy_consent_at = submitted_at`, `cv_status = 'missing'`, a reference number. |
| Tracker Stage | New/Assigned → `applied`, Contacted → `invited`, Interview scheduled → `scheduled`, Interviewed or "Interview done" → `interviewed`. Decided rows derive the stage from interview done / interview date / contacted. |
| Tracker Decision | Accepted/Rejected/Withdrawn → `outcome` (+ `final_department` for accepted); Pending, blank and Waitlist stay active (no waitlist any more). `outcome_at` = latest tracker date (deterministic). |
| Interview owner | `owner_member_id` (+ `co_interviewer_member_ids` for pairs); unknown names → warning, left empty. |
| Contacted on / Interview date | `last_outbound_at` / `interview_at` (date-only values at 12:00 Europe/Berlin). |
| Notes | `recruiting_notes` authored by `--actor` (+ `note_added` event). |
| Decision sent, contacted by, department interviewed for, most likely department, raw stage/decision | One `recruiting_events` row of type `imported_tracker_state` with a JSON payload. |
| Cycle | Created with `automation_enabled = false` and a `cycle_created` event; the importer refuses to write into a cycle with automation on. |

Normalisation: semester free text → closest option (`3rd semester` → `3`, `1st Mastersemester` →
`1`, completed / N/A → `not_enrolled`; exchange student / final / last → empty with the original in
`answers.semester_raw`); hours → integer 1–40 (decimals rounded, others empty with a warning); bare
links get `https://`; TUM/LMU/Other and Bachelor/Master/PhD/Other as on the form.

Idempotency: applications are matched by cycle + normalised email (fallback: Tally submission id)
and updated in place only when something differs; notes and tracker-state events are added only
when new. Applications whose pipeline was already changed in the platform (any transition event)
keep their pipeline fields; rows not created by the import are never touched.

### CV follow-up

When the board has the CV files, name each `<Tally submission id>.pdf` or `<email>.pdf`, put them
in one folder and re-run the same command with `--cvs-dir <folder>` plus `NEXT_PUBLIC_SUPABASE_URL`
and `SUPABASE_SERVICE_ROLE_KEY` in the environment. Each valid PDF (≤ 5 MB, `%PDF-` header) is
uploaded with the service role to `recruiting-cvs/wise-2026-27/<application_id>.pdf`, the
application gets `cv_status = 'ok'` and a `cv_imported` event. Already uploaded CVs are skipped;
runs without `--cvs-dir` never reset them.

### Verify

```sql
select coalesce(outcome, 'pending'), count(*) from recruiting_applications where cycle_id = 'wise-2026-27' group by 1;
select stage, count(*) from recruiting_applications where cycle_id = 'wise-2026-27' and outcome is null group by 1;
select owner_member_id, count(*) from recruiting_applications where cycle_id = 'wise-2026-27' group by 1;
select count(*) from recruiting_messages where cycle_id = 'wise-2026-27';  -- must be 0
```

Compare with the tracker's Overview tab. Never paste real rows into issues, logs or commits.
