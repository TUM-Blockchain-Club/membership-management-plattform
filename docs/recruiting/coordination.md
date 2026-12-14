# Recruiting build: coordination rules for agents

> **Update 2026-12-14:** recruiting@ is now a Google Group and email goes through Mailgun, not the
> Gmail API with a service account. Gmail-specific parts below are historical; the current setup is
> `docs/maintenance/recruiting-email-setup.md`.

Read `docs/recruiting/plan.md` first; this file adds the binding decisions and the rules for
building it in parallel. If something here conflicts with the plan, this file wins.

## 1. Resolved assumptions (plan section 15)

1. Two applicant-facing decision emails: the **interview invite** (contains the sender's
   `{{booking_link}}`) and the **acceptance** (template may also use `{{booking_link}}`). Sending
   either makes the sender the application's `owner_member_id`.
2. Members with the delegated `recruiting` scope can do every pipeline action (invite, schedule,
   interviewed, accept, reject, withdraw, add manually, review, mark potential, notes). Only
   **template editing**, **semester creation, date editing and reopen** are Board-only. (Semester
   management was President/VP-only at first; since `supabase/recruiting_e10_board_manage_cycles.sql`
   every Board Member has the same rights as the President and VP.)
3. Colleagues' reviews are hidden until you submit your own review or choose "Skip and show
   reviews" (stored as a review with `state = 'skipped'`). This is enforced in the API response.
4. "Possibly not a student" is a heuristic (degree "Other", or a semester answer meaning completed /
   N/A / graduated). It is only a warning.
5. A second application with the same email in the same cycle is refused with error code
   `duplicate_email`; the website tells the applicant to write to recruiting@.

## 2. Binding architecture decisions

- **Application identity**: `recruiting_applications` is `PARTITION BY LIST (cycle_id)` with
  primary key `(cycle_id, id)`; `id` is a `uuid` and is treated as globally unique. APIs and RPCs
  address an application by `application_id` alone and resolve the cycle internally.
- **Cycle ids** are slugs matching `^(wise|sose)-[0-9]{4}(-[0-9]{2})?$` (e.g. `wise-2026-27`,
  `sose-2027`). The partition is `recruiting_applications_<slug with - replaced by _>`.
- **Who calls which RPC**:
  - Website (anon key, server-side only): `recruiting_submit_application`,
    `recruiting_withdraw_preview`, `recruiting_withdraw_application`, view `recruiting_public_cycle`,
    and creating signed upload URLs under `recruiting-cvs/incoming/`.
  - Platform: every other RPC is executable **only by `service_role`** and takes an explicit
    `p_actor_member_id`. The platform route checks permission first; the RPC checks the actor's
    permission again with `recruiting_member_can(p_actor_member_id, capability)`. This works with
    the existing local `DEV_AUTH_BYPASS` (which uses the service-role client) and with real sessions.
  - All recruiting tables: RLS enabled, no policies for `anon`/`authenticated`, privileges revoked.
    Every partition created later gets the same treatment inside `recruiting_create_cycle`.
- **Permission source**: Board Member (`members_main."Role" = 'Board Member'`) or an
  `admin_assignments` row with scope `recruiting`; `manage_cycles` is Board Member only (before
  e10: Board Members whose `members_main."Department"` contains `President` or `Vice President`).
  SQL: `recruiting_member_can(member_id, capability)`
  with capabilities `access`, `edit_templates`, `manage_cycles`. TS mirror:
  `lib/recruiting/permissions.ts`; server helper: `lib/server/recruiting/access.ts`.
- **Departments** (exact strings, order as on the form): Marketing, Legal & Finance, Industry,
  IT & Development, Web3 Talents, External Affairs, Research.
- **Email**: transitions queue a `recruiting_messages` row (`state = 'queued'`, `template_key`,
  `variables jsonb` snapshot). The platform route then calls `dispatchMessage(messageId)` from
  `lib/server/recruiting/mail/dispatch.ts` to send immediately; the per-minute cron retries. The
  rendered subject/body are stored on the row when sent.
- **Env vars** (platform): `RECRUITING_GOOGLE_SERVICE_ACCOUNT` (JSON), `RECRUITING_MAILBOX`
  (default `recruiting@tum-blockchain.com`), `RECRUITING_GMAIL_API_BASE` (tests point it at a fake server),
  `RECRUITING_GOOGLE_TOKEN_URL` (same), existing `CRON_SECRET`. Website: existing `SUPABASE_URL`,
  `SUPABASE_ANON_KEY`, new `NEXT_PUBLIC_TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY`,
  `TURNSTILE_VERIFY_URL` (tests point it at a fake). Add new ones to `.env.example`.

## 3. File ownership

An epoch edits only its own files. Need a change elsewhere? Describe it in your final report; the
coordinator applies it.

| Owner | Files |
| --- | --- |
| E0 | `supabase/recruiting.sql`; `lib/recruiting/{types,constants,pipeline,formDefinition,validate,rubric,knockouts,indicators,permissions,templateDefinitions}.ts`; stub `lib/recruiting/templates.ts`; `lib/server/recruiting/{access,db}.ts`; stub `lib/server/recruiting/mail/dispatch.ts`; UI stubs listed below; `lib/types/database.types.ts` (recruiting part); `docs/recruiting/contracts.md`; `tests/fixtures/recruiting.mjs`; `tests/recruiting-*.test.*` for E0; `docs/database/schema.md` recruiting section; `.env.example` recruiting block |
| LS (local stack) | `scripts/local-stack/**`, `supabase/local/**`, `docs/maintenance/local-stack.md`, `package.json` scripts `local:*`, `.gitignore` entry `.local-stack/` |
| E1 (website repo) | everything under `/home/user/website` on branch `feat/recruiting` |
| E2 | sidebar, `app/dashboard/lib/routes.ts`, `DashboardTab` in `app/components/dashboard/types.ts`, `app/(dashboard)/recruiting/{layout.tsx,page.tsx,loading.tsx,error.tsx,questions/**}`, `app/dashboard/tabs/recruiting/{shell,views,table,board,panel,manual,booking-link,questions}/**`, `app/api/recruiting/{applications/route.ts,applications/[applicationId]/route.ts,applications/[applicationId]/{notes,marks,cv}/**,applications/manual/**,views/**,booking-link/**}`, `lib/server/recruiting/queries.ts`, booking link field on `/profile` |
| E3 | `app/(dashboard)/recruiting/review/**`, `app/dashboard/tabs/recruiting/screening/**` (replaces the `ReviewSection` stub), `app/api/recruiting/{reviews,review-queue}/**`, `lib/recruiting/scoring.ts` |
| E4 | `lib/recruiting/templates.ts` (replaces stub), `lib/server/recruiting/mail/**` (replaces dispatch stub), `app/api/cron/recruiting/**`, `app/api/recruiting/applications/[applicationId]/messages/**`, `app/dashboard/tabs/recruiting/email/**` (replaces the `EmailHistory` stub), `vercel.json`, `docs/maintenance/recruiting-gmail-setup.md` |
| E5 | `app/(dashboard)/recruiting/{templates,settings}/**`, `app/dashboard/tabs/recruiting/{templates,settings}/**`, `app/api/recruiting/{templates,cycles}/**` |
| E6 | `app/dashboard/tabs/recruiting/actions/**` (replaces the `ActionBar` stub), `app/api/recruiting/applications/[applicationId]/actions/**`, `app/api/recruiting/applications/bulk/**` |
| E7 | `app/(dashboard)/recruiting/dashboard/**`, `app/dashboard/tabs/recruiting/dashboard/**`, `app/api/recruiting/dashboard/**` |
| E8 | `scripts/import-recruiting-tally.mjs`, `scripts/lib/recruiting-import/**`, its tests, `docs/architecture/recruiting.md` |

**UI integration stubs created by E0** (placeholder components with final props, owned and replaced
by the listed epoch):

| File | Props | Replaced by |
| --- | --- | --- |
| `app/dashboard/tabs/recruiting/screening/ReviewSection.tsx` | `{ applicationId: string; onChanged?: () => void }` | E3 |
| `app/dashboard/tabs/recruiting/actions/ActionBar.tsx` | `{ application: RecruitingApplicationListItem; onChanged: () => void }` | E6 |
| `app/dashboard/tabs/recruiting/email/EmailHistory.tsx` | `{ applicationId: string }` | E4 |

## 4. Schema changes after E0

Never edit a merged `supabase/recruiting.sql`. Add `supabase/recruiting_e<N>_<topic>.sql`, make it
idempotent, document it in `docs/database/schema.md` (your own subsection), and load it in your tests
after `supabase/recruiting.sql`.

## 5. Tests and local environment

- Postgres 16 binaries: `/usr/lib/postgresql/16/bin` (set `PG_BIN` accordingly; existing tests
  default to 17). Test clusters must use a **unique temp dir and Unix socket only** (`-h ''`), never a
  TCP port, so parallel agents never collide. Follow `tests/attendance-database.mjs`.
- PostgREST 12 is installed at `/usr/local/bin/postgrest`.
- The local Supabase stand-in (LS) lives in `scripts/local-stack/`; once merged, start your own
  instance with a distinct `LOCAL_STACK_PORT_BASE` and `LOCAL_STACK_DIR` so agents do not share a
  database.
- Add new test files to the right `package.json` script so `pnpm test` runs them (E0 owns the
  `test:recruiting` script; other epochs append their files to it in their report if they cannot
  edit `package.json`; the coordinator wires them).
- Do **not** run `pnpm build` (four CPUs shared by several agents); the coordinator builds at
  integration. Do run `pnpm lint`, `pnpm exec tsc --noEmit` and your tests.
- New dependencies: add them with `pnpm add` in your worktree and mention them in the report.

## 6. Real applicant data

`imports/wise-2026-27-tally.csv` and `imports/wise-2026-27-tracker.xlsx` in the main checkout
(`/home/user/membership-management-plattform/imports/`, git-ignored) are this semester's real
applications. They may be used **locally** for testing. Never commit them or anything derived from
them (fixtures, snapshots, screenshots, logs), never send them to any external service, and never
quote names, emails or answers in reports: report aggregate numbers only. Committed fixtures are
synthetic (`tests/fixtures/recruiting.mjs`).

## 7. Git

- Work in your assigned worktree/branch, commit there with clear messages, do not push, do not merge
  other branches, do not touch `main`/`Prod`.
- Commit messages end with the trailer lines given in your instructions.
- Final report: what you built (files), contract changes, tests run with results, anything you need
  from another epoch or the coordinator, known gaps.
