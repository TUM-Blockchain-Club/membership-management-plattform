# Recruiting go-live log

Running log for taking the recruiting system live (see `docs/recruiting/handout.md`). Names of env
vars only, never values. No applicant data.

## Session 1: 2026-12-14

### Environment found

| Item | Reality |
| --- | --- |
| Supabase project | `Member Platform` (`wqhsaarqvvbyhsegpybr`), eu-west-1, Postgres 17.6 |
| Supabase plan | Organisation on the **Free** plan: no branching, so rehearsal was done inside a rolled-back transaction on production |
| Vercel scope | Both projects (`membership-management-plattform`, `website`) deploy under the `tumblockchains-projects` scope. The Vercel connector used in this session only sees the personal scope `kerems-projects-92b9c9df`, so **no Vercel project, env var or log could be read or changed** (see open questions) |
| Tally | Form "Apply to be a TBC Member WiSe 26/27" (`Qo2WEk`), closed, 48 submissions |

### Audit (phase 1, read-only)

| Assumption | Live reality | Action |
| --- | --- | --- |
| Postgres 12+ | 17.6 | none |
| `gen_random_uuid()`, hashing | Built-in `gen_random_uuid()` and `sha256()` (PG 13+/11+); `pgcrypto` is installed in `extensions` but the SQL does not use it | none |
| No `recruiting_*` objects exist | None (relations, functions, bucket) | none |
| `admin_assignments_scope_check` / `admin_access_audit_scope_check` names and scope list | Same names; live list `coffee_chats, nfts, newsletter, grants, yearbook` = ours minus `recruiting` | none (our list = live + `recruiting`) |
| `check_email_has_admin_scope(text,text)` body | Identical to ours except the scope list; ACL `postgres, service_role` = what our file sets | none |
| `set_admin_access(bigint,text,boolean)` body | Identical to ours except the scope list (audit insert, board/Active checks, `for share`/`for update`); ACL `postgres, authenticated` = what our file sets | none |
| `members_main.id` type | `bigint`, identity column | none |
| `booking_url` column clash | No such column | none |
| Triggers on `members_main` | `trg_block_guest_core_updates` (all updates; checks Role/Status/Department/Project/TBC Email/UUID only, skips `service_role`), `trg_enforce_member_role_and_department_changes` (`BEFORE UPDATE OF Role, Department, Status, TBC Email` only), `trg_passive_members_are_ex_core` | none: none of them touch `booking_url`, and the booking link is written through a service-role RPC |
| Storage bucket `recruiting-cvs` | Absent. Existing policies use lower-case descriptive names (e.g. "newsletter assets are public"); ours ("recruiting cvs anon upload to incoming") fits | none |
| Board role spelling | `Role = 'Board Member'` (11 rows); other values `Core Member`, `Ex-Core Member` | none |
| President / VP | Stored as parts of the comma-separated `Department` (`President`, `Vice President`), one each; `cms_departments` also has both | none |
| `Status` values | `Active, Passive, Alumni, Advisor, Honorary, Left, Kicked out` | none (only `Active` receives grants, as before) |
| Email matching | `members_main_tbc_email_unique` on `"TBC Email"`; 26 rows without TBC email (cannot sign in, unaffected) | none |
| Department names | Members and `cms_departments` use **External Relations**; the form uses External Affairs | **ask** (board decision for `final_department`, does not block the schema) |
| Helper functions | `current_member_id()` returns `integer` (not `bigint`) but our SQL does not use it; `auth.jwt()`/`auth.uid()` as expected | none |
| Grants pattern | `yb_*`: RLS on, no policies, only `postgres`/`service_role` privileges. Default ACLs in `public` grant new tables/functions to `anon`/`authenticated`, which our file revokes explicitly | none |
| `website_base_url` = `https://www.tum-blockchain.com` | Could not be checked from this session (outbound to tum-blockchain.com blocked). Website code has no canonical URL setting | **ask** (row can be changed later with one `update`, no migration needed) |

Result: **no migration changes needed.** The builders' reconstruction matched production for every
shared object. The repo files at commit `dcc0005` are exactly what ran.

### Rehearsal (phase 2.2)

Method: the database fetched the three files from GitHub pinned to commit
`dcc0005976d427617d08b9ff8a1905293881fbbb` with `pg_net` (requests 13606-13608, public repo), and their
md5 was compared with this checkout:

| File | md5 |
| --- | --- |
| `supabase/recruiting.sql` | `c461f3393fb83f1e08f7aa7b488a343d` |
| `supabase/recruiting_e0_form_v2.sql` | `740a1647abb15dc908837e5e6ac99c0a` |
| `supabase/recruiting_e4_mail.sql` | `8bd3fa8c080f36221386ca62e301d233` |

Then one `do` block applied all three (their own `begin;`/`commit;` lines stripped), ran the checks below
and raised an exception on purpose, so nothing persisted. A follow-up query confirmed no recruiting
objects remained. Results:

- 7 templates, form versions 1 and 2, `website_base_url` seeded.
- 13 recruiting tables, all with RLS; only the view `recruiting_public_cycle` is reachable by
  `anon`/`authenticated`; `anon` reading `recruiting_applications` is denied.
- `anon` can execute exactly `recruiting_submit_application`, `recruiting_withdraw_preview`,
  `recruiting_withdraw_application`. `authenticated` can execute only `check_email_can_manage_recruiting`
  (same as the other `check_email_can_manage_*`). `service_role` can execute every `recruiting_*`
  security-definer function except `recruiting_ensure_partition` (revoked on purpose).
- Existing admin checks unchanged: 790 (member × old scope) results of `check_email_has_admin_scope` and
  the four `check_email_can_manage_*` functions compared before/after, 0 differences.
- `set_admin_access` as a board member: grant/revoke of `recruiting` and of `yearbook` both report
  `changed`, the audit rows `granted`, `revoked` are written, `recruiting_member_can(access)` follows the
  grant, an unknown scope is still refused ("Invalid access change").
- `recruiting_create_cycle` by the President/VP with a test semester `sose-2099`: ok, form version 2,
  partition `recruiting_applications_sose_2099` created with RLS and no `anon`/`authenticated` access.
- Bucket `recruiting-cvs`: private, 5 MB, `application/pdf`; anon INSERT policy limited to `incoming/*.pdf`.
- `members_main.booking_url text` present.

### Apply (phase 2.3)

Applied to production, in order, each as one atomic `do` block that re-checks the md5 before executing
the fetched file (same stripping as the rehearsal):

1. `supabase/recruiting.sql`
2. `supabase/recruiting_e0_form_v2.sql`
3. `supabase/recruiting_e4_mail.sql`

### Verify (phase 2.4) on production after apply

All passed: the same privilege/RLS/template/form-version/bucket/column/scope-constraint results as the
rehearsal; 0 cycles; 43 recruiting functions; `anon` selecting `recruiting_public_cycle` returns 0 rows
without error; ACLs of `check_email_has_admin_scope` and `set_admin_access` unchanged; existing
`admin_assignments` untouched (1 yearbook row).

Not verified here (needs a signed-in browser session on a platform preview): Admin Access page UI,
member profile edit, the recruiting sidebar.

Supabase security advisor after apply: the new findings are the intended ones (RLS without policies on
the server-only tables, the three anon RPCs, `check_email_can_manage_recruiting` for `authenticated`) plus
one ERROR `security_definer_view` for `recruiting_public_cycle`. That view is security-definer on purpose
(anon must not read `recruiting_cycles` directly) and exposes only the current cycle's id, name, dates,
phase and form definition, the same pattern as the existing `public_members` view. Left as is.

### Types (phase 2.5)

`lib/types/database.types.ts` is hand-written (the repo has no `supabase gen types` step). The live
schema is byte-for-byte the tested migration, so nothing to regenerate.

`docs/database/schema.md`: live reality matches it; no change.

### Vercel (phases 4 and 5)

- Not done: the connector cannot see the `tumblockchains-projects` scope. No env vars were read or set.
- GitHub deployment statuses show the platform previews of `feat/recruiting` at `93b92dc` and `dcc0005`
  **built successfully** with the per-minute crons in `vercel.json`, so the failing first preview the
  handout mentions is no longer reproducible. Whether the crons actually run on production depends
  on the plan of `tumblockchains-projects` (per-minute schedules need Pro); still to confirm.

### Env vars set

None. Vercel and Google are out of scope for now (decision 2026-12-14): pushing to `feat/recruiting`
triggers the preview deployment; the person tracks it.

### Open questions (session 1)

Answered at the start of session 2 (below).

## Session 2: 2026-12-14

### Decisions

| Question | Answer |
| --- | --- |
| Vercel and Google | Skip for now; push to the branches so Vercel deploys a preview |
| `final_department` spelling | **External Relations** (member-side spelling) |
| `website_base_url` | `https://tum-blockchain.com` (without www) |
| Import dates | Defaults confirmed: open 2026-10-20 00:00 Berlin (one day before the first submission), close 2026-11-15 23:59 Berlin, screening 2026-11-29 23:59 Berlin |
| President (import actor) | `members_main.id` 121 (looked up: Board Member, Department President, Active) |

### Migration `supabase/recruiting_e9_golive.sql` (commit `0a9c3c1`)

- Recreates `recruiting_transition` from `recruiting.sql` with the accept list using External Relations
  (diff: exactly one line), renames existing `final_department` values (none), sets
  `website_base_url` to `https://tum-blockchain.com`.
- Code: `RECRUITING_FINAL_DEPARTMENTS` / `toFinalDepartment` (accept dialog, validation, table column,
  dashboard "accepted" per department), importer `normalizeFinalDepartment`, `templateDefinitions`
  sample link. Tests added in `recruiting-database.mjs`, `recruiting-domain.spec.ts`,
  `recruiting-import.test.mjs`.
- Tests run: `tsc --noEmit` ok, `pnpm lint` ok, `test:recruiting:db` PASS, `test:recruiting:import`
  17/17, `test:recruiting:api` 43/43, unit specs (domain, dashboard, workspace) 35/35.
  `test:recruiting:mail` fails 12/12 here only because `postgrest` is not installed in this container
  (same result on the unchanged branch).
- Pushed to `feat/recruiting` (fast-forward from `dcc0005`).
- Applied to production the same way as session 1: `pg_net` fetch pinned to commit `0a9c3c1`
  (request 13613), md5 `5345108a1aa6ce5f36ab428e17617b90`, rehearsal in a forced-rollback `do` block,
  then applied. Verified: `website_base_url` = `https://tum-blockchain.com`, `recruiting_transition`
  accepts External Relations, its grants unchanged (`postgres`, `service_role`).
- Note: re-running `supabase/recruiting.sql` restores the old `recruiting_transition`; re-apply
  `recruiting_e9_golive.sql` afterwards (also noted in `docs/database/schema.md`).

### WiSe 2026/27 import: prepared and rehearsed locally, not yet in production

- Inputs (temporary, outside the repo, session scratch only): Tally submissions fetched with the Tally
  connector (form `Qo2WEk`, 48 completed) and converted to the Tally CSV export layout (34 columns);
  tracker values read from the Google Sheet "Recruiting WiSe 2026/27" (sheet `Applicants`, 48 rows) and
  written to a local `.xlsx`. All 48 Tally IDs match between the two.
- Owner mapping (draft, to be confirmed): Adam 201, Moschan 204, Florian 63, Laura 88, Kerem 84,
  Susen 205, Tobi 185 (board members); Ivan 14 and Mohamed 99 are the only name matches and are not
  active board members (see questions). Pairs `A/B` make A the owner and B the co-interviewer.
- Local rehearsal on a throwaway Postgres 16 with all recruiting migrations and stub members: dry run,
  real run, re-run. Results (aggregate): 48 applications inserted; accepted 21, rejected 5, withdrawn
  4, active 18 (applied 6, invited 7, interviewed 5); owners 201:8, 63:7, 14:7, 185:6, 99:5, 205:5,
  88:4, none 6; 13 with a co-interviewer; 6 notes; 102 events; 0 messages; automation off. Re-run:
  48 unchanged, 0 events, 0 notes. Accepted by department: External Relations 2, IT & Development 2,
  Industry 4, Legal & Finance 3, Marketing 3, Research 1, Web3 Talents 4, not set 2. Warnings:
  linkedin_missing 6, semester_unmapped 3, hours_out_of_range 1, hours_rounded 2,
  tracker_accepted_without_final_department 2. The local database was deleted afterwards.
- CVs: not imported (all 48 `missing`). Uploading needs the Storage service-role key, which this
  session does not have.

### Open questions (session 2)

1. Confirm the owner mapping, especially Ivan (14) and Mohamed (99), and whether "Mohamed/Kerem" should
   have Kerem as owner instead.
2. How to get the 267 KB import document into production (no direct database connection here).
