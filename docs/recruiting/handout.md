# Handout: take the recruiting system live

> **Update 2026-12-14:** recruiting@ is now a Google Group and email goes through Mailgun, not the
> Gmail API with a service account. Gmail-specific parts below are historical; the current setup is
> `docs/maintenance/recruiting-email-setup.md`.

You are an agent with access to the club's connectors (Supabase, Vercel, Tally, GitHub) and you are
taking over a recruiting system that another agent team built and tested **locally only**. Your job
is to connect it to the real infrastructure safely. Read this whole file before doing anything.

**This handout is a guide, not a script.** It was written without access to the production
database or the Vercel projects. Every concrete name, constraint, value and step below is the
builders' best understanding and may not match reality. When reality differs, **adapt the work to
reality, write down what you changed and why**, and ask the person you work for when a decision
has consequences you cannot undo.

---

## 0. Ground rules

1. **Audit before you change anything.** The production database was never visible to the
   builders. Their SQL was written against a *reconstruction* of it
   (`supabase/local/10_base_schema.sql`). Assume differences exist until you have checked.
2. **Fit into the existing structure; do not force ours onto it.** If the live database names
   something differently, uses other types, has extra scopes, other role spellings or existing
   objects with the same names, change *our* migration to match the live database. Do not rename,
   drop or retype existing production objects to suit our files.
3. **Production is shared.** The platform's Preview deployments and the website talk to the same
   Supabase project as production. There is no staging database unless you find or create one.
4. **No destructive operations without asking:** no `drop` of existing objects, no `truncate`, no
   rewriting existing functions' behaviour for other features, no deleting rows that the recruiting
   work did not create.
5. **Everything in transactions, everything re-runnable.** Prefer a Supabase branch (if the
   project/plan supports it) or a dry run inside `begin; … rollback;` before the real apply.
6. **No personal data in git.** Applicant data (Tally answers, CVs, the tracker spreadsheet) never
   goes into commits, logs you paste into GitHub, or screenshots you commit.
7. **Keep a log.** Create `docs/recruiting/go-live-log.md` on the `feat/recruiting` branch and
   record: what you audited, what differed, every SQL you ran (or the file it came from), every env
   var you set (names only, never values), and every open question. Commit it as you go.
8. **Secrets.** The person will give you the recruiting@ Google service-account details. Put them
   only into Vercel environment variables. Never write them to files, commits, logs or chat
   summaries.

---

## 1. What exists

### Repositories and branches

| Repo | Branch | Content |
| --- | --- | --- |
| `TUM-Blockchain-Club/membership-management-plattform` | `feat/recruiting` | Platform: `/recruiting` workspace, APIs, cron jobs, SQL migrations, importer, docs |
| `TUM-Blockchain-Club/website` | `feat/recruiting` | Website: live semester dates everywhere, `/membership/apply`, `/membership/withdraw`, preview mock |

Neither branch is merged. `main` feeds Preview and `Prod` feeds production on the platform (see the
platform's `AGENTS.md`). Do not merge into `main` or `Prod` unless the person asks you to.

### Read these first (platform repo)

| File | Why |
| --- | --- |
| `AGENTS.md` | Repo rules (pnpm, branches, docs, UI rules) |
| `docs/recruiting/plan.md` | What was built and why; section 2 = the board's decisions |
| `docs/recruiting/coordination.md` | Binding technical decisions (permission model, RPC callers, env vars) |
| `docs/recruiting/contracts.md` | Every RPC, its arguments, return values and error codes |
| `docs/architecture/recruiting.md` | Architecture, data flow, cron jobs, the importer, local end-to-end setup |
| `docs/database/schema.md` | Schema overview incl. the recruiting sections |
| `docs/maintenance/recruiting-gmail-setup.md` | Google Workspace / Gmail setup for recruiting@ |
| `docs/recruiting/release-checklist.md` | The builders' release checklist (this handout supersedes it where they differ) |
| `supabase/recruiting.sql`, `supabase/recruiting_e0_form_v2.sql`, `supabase/recruiting_e4_mail.sql` | The migrations |
| `supabase/local/10_base_schema.sql` | **The builders' guess** of the live schema. Compare it with reality. |

Website repo: `docs/recruiting-integration.md`, `.env.example`, `src/service/recruiting.ts`,
`src/service/recruitingMock.ts`.

### How it fits together (short)

- The website reads the view `recruiting_public_cycle` and calls three anon RPCs
  (`recruiting_submit_application`, `recruiting_withdraw_preview`,
  `recruiting_withdraw_application`) with its existing server-only `SUPABASE_ANON_KEY`. CVs are
  uploaded by the browser straight to the private bucket `recruiting-cvs` under `incoming/` through a
  signed upload URL.
- The platform reads and writes everything else through guarded server routes with the service
  role; every other recruiting RPC is executable only by `service_role` and re-checks the acting
  member's permission.
- Applications live in `recruiting_applications`, **partitioned by semester**
  (`recruiting_applications_<semester_id>`, one physical table per semester, created automatically
  when a semester is created).
- Emails go out from `recruiting@tum-blockchain.com` through the Gmail API with domain-wide
  delegation; Vercel cron jobs send queued mail, check uploaded CVs, sync replies (headers only)
  and send follow-ups.

---

## 2. Phase 1: audit the live database (read-only)

Use the Supabase connector. Run only `select` queries and catalog lookups in this phase. Write the
findings into `docs/recruiting/go-live-log.md` under "Audit".

### 2.1 General

- Postgres version (`select version();`). Partitioned tables with foreign keys pointing at them need
  Postgres 12+; the migrations were tested on 16 and 17.
- Extensions present (`pgcrypto` / `gen_random_uuid()`; the migration uses `gen_random_uuid()`,
  `digest`/`sha256` style hashing; check which hashing function is available and how the SQL calls it).
- Project region, and whether Supabase branching is available (use it for a rehearsal if so).
- Whether any `recruiting_*` object already exists (tables, views, functions, triggers, buckets,
  policies). If anything exists, find out where it came from before touching it.

### 2.2 Objects our migration modifies outside the `recruiting_` namespace (most important)

`supabase/recruiting.sql` changes these shared objects. Compare each against the live definition:

| Object | What our file does | What to check |
| --- | --- | --- |
| `public.admin_assignments` check constraint `admin_assignments_scope_check` | Drops and recreates it with scopes `coffee_chats, nfts, newsletter, grants, yearbook, recruiting` | The **live** constraint name and the **live list of scopes**. If the live list has scopes we did not include, keep them; only add `recruiting`. If the constraint has another name or is an enum/lookup table, adapt. |
| `public.admin_access_audit` check constraint `admin_access_audit_scope_check` | Same | Same |
| `public.check_email_has_admin_scope(text, text)` | `create or replace` with our version | Diff the live function body against ours. Ours must keep **all** live behaviour (role spelling, special access, status rules) and only allow the new scope. |
| `public.set_admin_access(bigint, text, boolean)` | `create or replace` with our version | Same: diff and keep all live behaviour, including audit inserts and any checks we did not know about. Check the parameter types (is `members_main.id` really `bigint`?). |
| `public.members_main` | Adds column `booking_url text` + check constraint `members_main_booking_url_check` (https only, ≤ 500 chars) | Column name clash, existing triggers on `members_main` (e.g. `enforce_member_role_and_department_changes`) that may block or reject updates of the new column by the service role or by the member. |
| `storage.buckets` / `storage.objects` | Inserts bucket `recruiting-cvs` (private, 5 MB, `application/pdf`) and an `anon` INSERT policy for `incoming/` | Existing bucket with that name, existing policies, how other buckets' policies are written in this project (follow that style). |
| `public.recruiting_settings` row `website_base_url` | Seeds `https://www.tum-blockchain.com` | Is that the real canonical website URL (with or without `www`)? Withdraw links in emails are built from it. |

### 2.3 Assumptions the SQL makes about existing data

Check each and note the real values:

- **Board role**: `members_main."Role" = 'Board Member'` (after trimming) means board member.
- **President / Vice President**: `members_main."Department"` contains `President` or
  `Vice President` (comma-separated list). Check how these are actually stored.
- **Member status**: `members_main."Status"` uses `Active` / `Passive` / others; only `Active`
  members can receive new admin grants (mirrors the existing admin-access rules).
- **Email matching**: the signed-in user is matched by `lower("TBC Email") = lower(auth email)`.
- **Member id type**: `members_main.id` (the SQL assumes `bigint`; the local reconstruction made
  it an identity column; production may be plain `bigint`).
- **Department names**: the recruiting form uses `Marketing, Legal & Finance, Industry,
  IT & Development, Web3 Talents, External Affairs, Research`. The platform's
  `members_main."Department"` and `cms_departments` may say **External Relations** instead of
  External Affairs (the website maps one to the other). Decide whether `final_department` on
  acceptance should store the member-side spelling; note the decision.
- **Existing helper functions** used or mirrored: `current_member_id()`, `auth.jwt()`, the
  `check_email_*` family. Confirm signatures.
- **Grants pattern**: how other server-only features (e.g. the Yearbook, `supabase/yearbook.sql`)
  revoke `anon`/`authenticated` and rely on `service_role`; our tables follow the same pattern.

### 2.4 Output of the audit

A short table in the go-live log: *assumption → live reality → action* (none / adapt migration /
ask the person). Do not proceed to phase 2 while any row says "ask the person" and has no answer.

---

## 3. Phase 2: adapt and apply the migrations

### 3.1 Prepare

1. Check out `feat/recruiting` of the platform repo.
2. Make the minimal edits the audit requires. Prefer editing a copy:
   `supabase/recruiting_golive_adapted.sql` (or edit the originals and explain the diff in the log;
   either is fine, but the repo must end up containing exactly what you ran).
3. Typical adaptations:
   - Use the live scope list in both check constraints (live scopes + `recruiting`).
   - Rebuild `check_email_has_admin_scope` and `set_admin_access` from the **live** bodies with only
     the minimal change needed for the new scope, instead of our full replacement.
   - Match the live storage-policy style and names.
   - Fix types/names that differ.
4. Keep every statement idempotent (`if not exists`, `create or replace`, guarded `do` blocks).

### 3.2 Rehearse

- If Supabase branching is available: create a branch, apply there, run the checks in 3.4, then
  apply to production.
- Otherwise run the whole file inside `begin; … rollback;` on production through the connector to
  prove it applies, then run the checks you can inside the same transaction.

### 3.3 Apply (in this order)

1. `supabase/recruiting.sql` (adapted)
2. `supabase/recruiting_e0_form_v2.sql` (form version 2; default for new semesters)
3. `supabase/recruiting_e4_mail.sql` (email engine functions and columns)

All three are designed to be re-runnable.

### 3.4 Verify

- `select * from recruiting_public_cycle;` works (empty is expected) **with the anon role**.
- `select key from recruiting_email_templates;` returns 7 keys.
- `select version from recruiting_form_versions;` returns 1 and 2.
- The anon role can **not** select from `recruiting_applications` or any other `recruiting_*` table.
- `anon` can execute exactly the three website RPCs and nothing else recruiting-related.
- Existing features still work: Admin Access page lists and grants the old scopes; Coffee Chats,
  Newsletter, Yearbook and NFT admin checks behave as before (spot-check with the live functions).
- `members_main.booking_url` exists and a member can still edit their profile.
- Bucket `recruiting-cvs` exists, is private, 5 MB, PDF only.

Record results in the go-live log. Update `docs/database/schema.md` if live reality differs from what
it says.

### 3.5 Types

If the project uses generated Supabase types, regenerate and compare with the hand-written recruiting
part of `lib/types/database.types.ts`; commit differences.

---

## 4. Phase 3: Google Workspace (recruiting@)

The person will give you the recruiting@ account details and/or the service account. Follow
`docs/maintenance/recruiting-gmail-setup.md`. Essentials:

- `recruiting@tum-blockchain.com` must be a licensed user mailbox (not a Group).
- A service account with domain-wide delegation, authorized for exactly
  `https://www.googleapis.com/auth/gmail.send` and `https://www.googleapis.com/auth/gmail.metadata`.
- The platform only ever impersonates `RECRUITING_MAILBOX`.
- Board members who reply to applicants need delegated access to the recruiting@ inbox in Gmail
  (replies are written in Gmail, not in the platform).

If the person gives you credentials in a different form (for example an OAuth refresh token instead
of a service account), stop and discuss: the code in `lib/server/recruiting/mail/googleAuth.ts`
expects a service-account JSON key.

---

## 5. Phase 4: Vercel environment variables

You may set these yourself. Set them for **Production and Preview** unless noted. Names only in the
log, never values.

### Platform project (`membership-management-plattform`)

| Variable | Value | Notes |
| --- | --- | --- |
| `RECRUITING_GOOGLE_SERVICE_ACCOUNT` | Service-account JSON (one line) | From the person |
| `RECRUITING_MAILBOX` | `recruiting@tum-blockchain.com` | Default in code; set explicitly |
| `CRON_SECRET` | existing | Already used by the NFT cron; the recruiting crons reuse it. Do not rotate without updating both. |
| `RECRUITING_GMAIL_API_BASE`, `RECRUITING_GOOGLE_TOKEN_URL` | **leave unset** | Test-only overrides |

Also check:

- **Cron jobs** in `vercel.json`: `outbox`, `cv-check`, `gmail-sync` every minute and `follow-ups`
  hourly. Per-minute crons need a Pro plan. The first preview deployment of `feat/recruiting`
  **failed** on Vercel while `main` deploys fine; the builders suspect the per-minute crons (the
  project appears to live under a personal Vercel scope, possibly Hobby). Inspect that deployment's
  logs (`vercel inspect <deployment> --logs` or the dashboard) and fix the cause. If it is the plan,
  ask the person whether to move the project to the club's Pro team or to change the schedules (and
  write down the effect: emails and follow-ups would be delayed accordingly).
- Do **not** set Gmail credentials on Preview if Preview should never send real emails. Discuss
  with the person; without the variable, emails stay queued and nothing is sent (safe default).

### Website project (`website`)

| Variable | Value | Notes |
| --- | --- | --- |
| `SUPABASE_URL`, `SUPABASE_ANON_KEY` | existing | Unchanged |
| `RECRUITING_FINGERPRINT_SALT` | a long random string | Throttles repeated submissions without storing IPs |
| `RECRUITING_MOCK_CYCLE` | unset (Preview) | Previews show a **mock open semester** by default so the UI can be reviewed. Set `false` on Preview once a real semester exists and you want previews to show real data. Never has an effect in Production. |
| `NEXT_PUBLIC_TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY` | **TO DO (see section 8)** | Not created yet |

---

## 6. Phase 5: deploy and verify

1. Get the platform preview of `feat/recruiting` building (section 5).
2. On the platform preview (shares the production DB):
   - Sign in as a board member: the sidebar shows **Recruiting**; the booking-link dialog appears.
   - Settings (President/VP only) is reachable; other board members are refused.
     *(Superseded: since `supabase/recruiting_e10_board_manage_cycles.sql` every Board Member
     reaches Settings; only the non-board `recruiting` scope is refused.)*
   - Admin Access lists the new **Recruiting** scope; granting and revoking it works.
3. Rehearse a full cycle **with a clearly named test semester** (e.g. id `sose-2099`, name
   "TEST – do not use") and `automation_enabled = false` first (no emails), then with automation on
   and your own test email only. Remove the test semester, its partition and its rows afterwards;
   log exactly what you removed.
4. Website preview: the mock semester shows the full flow. Real submissions on production need
   Turnstile (section 8).

Merging into `main`/`Prod` and the production release are the person's decision.

---

## 7. Phase 6: import WiSe 2026/27 (dynamic; adapt to what you find)

Goal: bring this semester's 48 applications and the board's tracking state into the platform as a
**read-only history semester** (automation off: no emails, no follow-ups, ever).

### What exists

- `scripts/import-recruiting-tally.mjs` (+ `scripts/lib/recruiting-import/**`). It expects:
  - `--csv`: the Tally export of "Apply to be a TBC Member WiSe 26/27" (34 columns, Tally's export
    headers);
  - `--tracker`: the board's spreadsheet "Recruiting WiSe 2026/27" (`.xlsx`, sheet `Applicants`) with
    stage, decision, owner, dates and notes;
  - `--owners`: JSON mapping tracker owner first names to `members_main.id` (pairs like `A/B` become
    owner + co-interviewer);
  - `--actor`: the President's member id; `--cycle wise-2026-27 --name "Winter semester 2026/27"`;
  - `--database-url` (needs `psql` on the machine) or `DATABASE_URL`; `--dry-run`;
  - `--cvs-dir` for a later CV run (files named `<Tally submission id>.pdf` or `<email>.pdf`).
- It was verified locally against the real export and tracker: 48 applications; Accepted 21,
  Rejected 5, Withdrawn 4, Pending 18; owner counts match the tracker. Re-running changes nothing.
- CSV timestamps are UTC (the tracker shows Berlin time); the importer defaults to UTC.

### Using the Tally connector

You have the Tally connector, so you can fetch the submissions directly instead of asking for a CSV.
Choose what fits:

- **Option A**: fetch the form's submissions through the connector, write them to a **temporary**
  CSV outside the repo with the same headers as Tally's export (compare with what the importer's
  `scripts/lib/recruiting-import/tally.mjs` expects), then run the importer.
- **Option B**: if the connector returns a structure that is easier to map directly, add a small
  adapter that produces the importer's internal rows. Keep the importer's normalisation and SQL;
  add tests with **synthetic** data only.
- CVs: Tally file URLs are signed and expire. If the connector returns fresh file URLs, download the
  PDFs into a temporary folder (never into the repo) and use `--cvs-dir`. Otherwise the person will
  provide them later.

The tracker spreadsheet is not in Tally; ask the person for it (or for read access to the sheet).
Ask for the owner mapping or build it from the tracker's owner names and `members_main`, then have
the person confirm it.

### Run

1. Dry run against production with `--dry-run`; compare the summary with the numbers above.
2. Assumptions to confirm with the person (defaults in the importer): `closes_at` 15 Nov 2026 23:59
   Berlin; `opens_at` one day before the first submission; `screening_due_at` = close + 14 days.
3. Real run. Verify in SQL and in the platform UI (semester selector → Winter semester 2026/27).
4. Delete every temporary file holding applicant data when done; note that in the log.

---

## 8. To do (not done yet)

- [ ] **Cloudflare Turnstile.** Create a Turnstile widget for `tum-blockchain.com` and
      `www.tum-blockchain.com`, set `NEXT_PUBLIC_TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY` on the
      website project (Production and Preview). **Until this is done, the production website refuses
      every application** (the apply route requires the secret in production). Do it before the
      first real semester opens. Previews are unaffected while the mock is on.
- [ ] Fix the failing platform preview build (section 5) and confirm the cron schedules.
- [ ] Privacy policy: the website's `LINKS.privacyPolicy` must cover recruiting (what is stored, who
      sees it, processors Supabase, Vercel, Google, Cloudflare). Owner: Legal & Finance.
- [ ] Review the 7 email templates on `/recruiting/templates` (drafts written during the build).
- [ ] Grant the `recruiting` scope in Admin Access to non-board interviewers.
- [ ] WiSe 2026/27 import (section 7) and, later, its CVs.
- [ ] Board decision: does `final_department` use "External Affairs" (form) or the member-side
      spelling (section 2.3)?
- [ ] Confirm the website base URL used in withdraw links (`recruiting_settings.website_base_url`).

## 9. Out of scope (do not build)

- Turnstile setup beyond the to-do above (no alternative captcha).
- AI screening scores (the schema reserves `recruiting_reviews.kind = 'ai'` for later).
- A form editor or changing the questions (form version 1 = WiSe 26/27 questions, version 2 = same
  with a date-free onboarding question).
- Onboarding after acceptance (member creation, TBC email accounts).
- Cycle dates other than open, close and screening deadline.
- Interview rubrics, calendar integration, booking detection.
- Notifications (the dashboard replaces them).
- Data retention and deletion jobs (handled by the club).
- Talent pool, fairness reports, showing previous-cycle history.

---

## 10. Report back

When you finish (or stop), give the person:

1. The audit table (assumption → reality → action).
2. What you changed in the migrations and why (link the commit).
3. What you applied, in which order, and the verification results.
4. Env vars set per project and environment (names only).
5. Preview build status and what you did about the crons.
6. Import results (aggregate numbers only) or why it is pending.
7. Open to-dos and questions.
