# Recruiting

Status: first version (E8). The coordinator extends it after integration. Design rationale and the
full delivery plan live in `docs/recruiting/plan.md`; binding interfaces in
`docs/recruiting/contracts.md`; tables in `docs/database/schema.md`.

Recruiting replaces the Tally form + Google Sheet + personal inboxes of earlier semesters with one
pipeline: the club website writes applications straight into Supabase, the board works them in the
`/recruiting` workspace of this platform, and every applicant email goes out from
`recruiting@tum-blockchain.com`, the verified group alias of `recruiting-user@tum-blockchain.com`.
Automated messages go only to the applicant. Replies go to the group. Gmail sync only reads metadata.

## Components

| Component | Where | Responsibility |
| --- | --- | --- |
| Website form and withdraw page | website repo: `/membership/apply`, `/membership/withdraw` | Reads the live cycle from `recruiting_public_cycle`, uploads the CV to `recruiting-cvs/incoming/` with a signed upload URL, calls `recruiting_submit_application` / `recruiting_withdraw_*` with the server-only anon key. Never reads applications. |
| Database | `supabase/recruiting.sql` (+ later `supabase/recruiting_e*.sql`) | Tables, one partition per semester, RLS lock-down, all business rules in security-definer RPCs (submission validation, transitions, permissions, outbox claims). |
| Shared domain code | `lib/recruiting/*` | Pure, I/O-free: form definition (`form-v1.json`), validation mirror, pipeline transition table, rubric, knockout warnings, indicators, template definitions and rendering. |
| Server helpers | `lib/server/recruiting/*` | Access checks (`access.ts`), typed RPC wrappers (`db.ts`), list/detail queries (`queries.ts`), mail dispatch (`mail/**`). |
| Workspace UI | `app/(dashboard)/recruiting/**`, `app/dashboard/tabs/recruiting/**` | Table/board views, side panel, review queue, dashboard, questions, templates, semester settings. |
| Form editor (experiment) | `/recruiting/questions/edit`, `supabase/recruiting_e11_form_editor.sql` | Board Members publish an edited copy of a semester's form as a new version before its first application (Puck). See `docs/recruiting/form-editor.md`. |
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
  participant G as Gmail API (recruiting-user@)

  A->>W: open /membership/apply
  W->>DB: select recruiting_public_cycle
  A->>DB: upload CV to recruiting-cvs/incoming/<uuid>.<pdf or docx> (signed URL)
  A->>W: submit answers
  W->>DB: recruiting_submit_application(payload, cv_path, fingerprint)
  DB-->>DB: insert application + "submitted" event + queued application_received
  C->>DB: cv-check: convert DOCX, compress and save PDF to <cycle>/<application_id>.pdf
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
| `manage_cycles` | Board Members (not the non-board `recruiting` scope); President and VP have no extra rights | "New semester" in the semester selector and the empty state, Settings page, create semesters and edit their dates, reopen outcomes |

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
| `cv-check` | every minute | Validate PDF or DOCX, convert and compress in isolation, write the PDF to `<cycle>/<application_id>.pdf`, set `cv_status`; delete unused `incoming/` objects older than a day. |
| `gmail-sync` | every minute | Reply sync through the Gmail history API (metadata only). |
| `follow-ups` | hourly | Queue follow-ups after 4 and 8 days, then mark unresponsive (only cycles with automation). |

Gmail setup: `docs/maintenance/recruiting-email-setup.md`.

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

## End to end locally

Production builds of both apps against one local stand-in, a fake Gmail and real sessions (how E9
verified the whole flow). Pick your own ports; never point any of it at real infrastructure.

```bash
# 1. Database (platform checkout)
export LOCAL_STACK_PORT_BASE=56000 LOCAL_STACK_DIR=$PWD/.local-stack
pnpm local:reset
pnpm local:psql -c "update recruiting_settings set value = 'http://localhost:3301' where key = 'website_base_url'"

# 2. Fake Google token + Gmail API (prints RECRUITING_FAKE_GMAIL_PORT)
pnpm exec node tests/helpers/fake-google.mjs 3199 > /tmp/fake-google.env &
#    GET  http://127.0.0.1:3199/__fake/messages          everything sent (raw MIME included)
#    POST http://127.0.0.1:3199/__fake/receive  {"from":"…","threadId":"…"}   an applicant reply

# 3. Platform, production build, real auth (no DEV_AUTH_BYPASS)
{ grep -v '^DEV_AUTH' .local-stack/platform.env; grep '^RECRUITING' /tmp/fake-google.env
  echo CRON_SECRET=local-cron-secret; echo RECRUITING_WEBSITE_URL=http://localhost:3301; } > /tmp/platform.env
set -a; . /tmp/platform.env; set +a
pnpm build && pnpm start -p 3300 &
curl -H "Cookie: $(pnpm -s local:session chris.muster@tum-blockchain.example)" http://localhost:3300/api/recruiting/cycles

# 4. Website (/home/user/website), production build with Cloudflare's always-pass test keys
set -a; . $LOCAL_STACK_DIR/website.env; set +a
NEXT_PUBLIC_TURNSTILE_SITE_KEY=1x00000000000000000000AA TURNSTILE_SECRET_KEY=1x0000000000000000000000000000000AA \
RECRUITING_FINGERPRINT_SALT=local pnpm build && pnpm start -p 3301 &

# 5. Background jobs, by hand (Vercel cron in production)
for job in cv-check outbox gmail-sync follow-ups; do
  curl -H "Authorization: Bearer local-cron-secret" http://localhost:3300/api/cron/recruiting/$job; done
```

In a browser, add the cookie printed by `pnpm -s local:session <email>` for `localhost` (members 1–9
are Board Members, 1 President, 2 VP; 10–12 have no access until an `admin_assignments` row with
scope `recruiting` is added). Use `localhost`, not `127.0.0.1`, for both apps.

Things to know:

- Create the semester with "New semester" in the semester selector or on `/recruiting/settings`
  (automation on). The website follows within about a minute: its pages are cached for 60 s, so the
  first visit after a change can still show the previous state.
- The first `gmail-sync` run only stores Gmail's current history id; replies that arrived before it
  are not matched. Run it once before injecting replies (production runs it every minute).
- Interview invites and decisions start their own Gmail thread; only follow-ups continue the
  invite or acceptance thread (`Re:` subject, `In-Reply-To`).
- To make a follow-up due: `update recruiting_applications set next_follow_up_at = now() - interval '1 minute' where id = '…'`,
  then run `follow-ups` (it sends at once). After the second follow-up the next due run marks the
  application unresponsive.
- `pnpm test:recruiting:e2e` (`tests/recruiting-e2e/`) drives the workspace with
  `DEV_AUTH_BYPASS`; `pipeline-mail.e2e.ts` also checks the emails when
  `RECRUITING_E2E_FAKE_GMAIL=http://127.0.0.1:3199` and `RECRUITING_E2E_MAIL_CYCLE=<semester with
  automation on>` are set (start a second `pnpm start` with `DEV_AUTH_BYPASS=true` for it). The
  website's own flow is `scripts/e2e/recruiting-apply.e2e.mjs` in the website repo.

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

For another historical import, name each `<Tally submission id>.pdf` or `<email>.pdf`, put them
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

## Processing CVs

The website accepts PDF and DOCX up to 5 MiB. E12 enforces the storage contract across
all form versions. Custom question help is preserved alongside current format guidance.
The manual board upload remains PDF only.

The first pending upload initializes a tool snapshot via Vercel Sandbox using project
OIDC in Frankfurt. Only the installation script runs with networking and elevated
privileges. Bump the tool name in `cvProcessor.ts` when updating `install.sh` and retire
the old snapshot after rollout. No worker starts when the queue is empty. The tool
snapshot consumes storage and per-document sandboxes consume compute.

Each CV has a separate disposable worker with networking disabled. LibreOffice Writer
renders DOCX, then [PyMuPDF](https://github.com/pymupdf/PyMuPDF) downsamples large
images to 144 dpi and compresses streams. The original PDF wins if rewriting increases
size, changes extracted text or could break a digital signature. The private bucket
limit also applies to the resulting PDF. Format checks are not a malware scan.

Only a successful write followed by a status update releases the temporary upload.
Invalid documents are marked invalid and removed. Operational failures leave uploads
pending for retry. Investigate repeated cron errors, especially sandbox access, tool
installation or a stuck document. The first conversion can take longer while installing
the tools. Run `/opt/cv/bin/python test_process.py` alongside `process.py` on a clean
worker to test conversion with synthetic data.
