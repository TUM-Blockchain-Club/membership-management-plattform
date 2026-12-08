# New Joiner Funnel Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the `/joiners` onboarding funnel so leadership (active Head of IT, President, or Vice President) can upload a Tally CSV, review and resolve joiners, create their database entries and Google Workspace accounts, email starting passwords, grant Google Groups and Tally access, and get a grouped by-hand list for manual platforms.

**Architecture:** Pure client/server domain modules under `lib/memberOptions.ts` and `lib/joiners/` handle CSV parsing, validation, club address generation, and shared types. Server-side modules under `lib/server/joiners/` enforce `can_manage_access_provisioning()` before touching the vault or CSV, run per-person atomic DB RPCs (`supabase/joiner_funnel.sql`), call a scoped Google account client (no delete/suspend), send Mailgun welcome emails (`Reply-To` active President, VP, and Head of IT), and invoke existing access-provisioning adapters for grants only (never `revokeAccess`). The `/joiners` dashboard page under `app/dashboard/tabs/joiners/` previews, confirms, and runs one API request per selected person sequentially.

**Tech Stack:** Next.js 16 (App Router), React 19, TypeScript, Tailwind CSS + shadcn/ui (`components/ui/*`), Supabase Postgres + RPCs, Google Admin Directory API, Mailgun EU API, Node `node:test`, `@electric-sql/pglite`, Playwright.

**Spec:** [docs/superpowers/specs/2026-12-09-joiner-funnel-design.md](../specs/2026-12-09-joiner-funnel-design.md)

## Global Constraints

- Public repository: zero real names, emails, form exports, project IDs, account owners, or open access gaps in code, tests, docs, or commit messages. Use made-up people (`@example.invalid` or `@tum-blockchain.com` fictitious names).
- Use `pnpm` for all Node commands; run `pnpm lint`, `pnpm exec tsc --noEmit`, `pnpm test`, and `pnpm build` before completion.
- Permission check (`can_manage_access_provisioning()` — active Head of IT, President, Vice President only) must run before CSV processing and before opening the vault in every request.
- Never modify existing non-funnel members; never call `revokeAccess`; never expose delete or suspend methods on the Google account client.
- Passwords, raw CSV contents, and email bodies are never stored in Postgres, returned to the browser, or written to logs.
- Size `DialogContent` with unprefixed `max-w-*`/`max-h-*` classes (not `sm:max-w-*`) and keep primary actions in a non-scrolling footer.
- Fake services switch must be impossible to enable in production (`NODE_ENV === 'production'` or `VERCEL_ENV === 'production'`).
- Never create real accounts, send real messages, alter live DB/Google settings, copy `.env.local`, push, or open a PR without explicit approval.

## Review Focus

- **Duplicate rows by email or `Submission ID` in one CSV**: Older duplicate rows by private or university email (or repeated `Submission ID`) are marked `replaced` based on `Submitted at`; only the newest row is actionable (tested in Task 1 & Task 6).
- **Pre-existing Google account without matching joiner mark**: If an address exists in Google without `tbc-joiner:<memberId>` (including a race between preview and process), the funnel clears `TBC Email` on the new DB entry so auth linking cannot attach to someone else's account, marks the row `needs_decision`, and never resets its password or emails credentials (tested in Task 3 & Task 7).
- **Mid-run failure after each of the 4 steps + re-upload**: Failing after DB insert, after Google account creation (Mailgun failure), or after email send (group failure) leaves exact DB state so re-uploading marks the row `unfinished`, skips finished steps, rotates password only when email was never sent, and never double-emails automatically (tested in Task 7).
- **Secret and PII non-leakage on errors**: Failures from Google, Mailgun, or Postgres never leak starting passwords, form answers, or email text into API responses, `joiner_log`, or logger calls (tested in Task 4, Task 7, Task 8).
- **Boundary inputs for mandatory socials, restricted departments, and non-Latin names**: Zero socials or `President`/`Vice President` departments are rejected in both CSV parsing and SQL RPCs; non-Latin names produce `needs_decision` requiring an operator-typed club email (tested in Task 1, Task 2, Task 6).

---

## File Structure

| Area | Files | Responsibility |
| --- | --- | --- |
| Shared options & pure logic | `lib/memberOptions.ts`, `lib/joiners/types.ts`, `lib/joiners/address.ts`, `lib/joiners/csv.ts` | Single department/degree/merch lists (shared with `EditableProfileForm.tsx`), club address derivation, RFC-4180 CSV parser & row validation |
| Database SQL | `supabase/joiner_funnel.sql`, `tests/joiner-funnel-db.test.mjs` | `joiner_log` table, RLS, `create_joiner_entry`, `update_joiner_entry`, `mark_joiner_step` RPCs verified in PGlite |
| Google accounts | `lib/server/joiners/googleAccounts.ts`, `tests/joiners-google-accounts.test.mjs` | Scoped `admin.directory.user` client: availability check (user/alias/group), user creation with `tbc-joiner:<id>` mark, guarded password reset, group existence check |
| Welcome email | `lib/server/joiners/email.ts`, `tests/joiners-email.test.mjs` | Cryptographic starting password, exact spec text email, active leadership `Reply-To` resolver, Mailgun sender with tracking disabled |
| Single-joiner access | `lib/server/joiners/access.ts`, `tests/joiners-access.test.mjs` | Rule evaluation for 1 joiner, Google Groups grant with brief retry & missing-group fallback, Tally all-workspaces invite or manual fallback, Notion & approval-gated manual list |
| Preview, runner & fakes | `lib/server/joiners/auth.ts`, `lib/server/joiners/services.ts`, `lib/server/joiners/preview.ts`, `lib/server/joiners/processOne.ts`, `tests/joiners-flow.test.mjs` | Leadership guard, production-locked fake services, read-only preview/recognition, 4-step server runner + resend password |
| API routes | `app/api/joiners/preview/route.ts`, `app/api/joiners/process/route.ts`, `app/api/joiners/resend-password/route.ts`, `tests/joiners-api.test.mjs` | Guarded, `no-store` JSON endpoints calling preview/process/resend |
| Dashboard UI & docs | `app/(dashboard)/joiners/page.tsx`, `app/dashboard/tabs/joiners/*`, `app/components/dashboard/types.ts`, `app/dashboard/lib/routes.ts`, `app/components/dashboard/DashboardSidebar.tsx`, `app/dashboard/useDashboardController.tsx`, `app/dashboard/DashboardFrame.tsx`, `docs/database/schema.md`, `lib/server/access-provisioning/README.md`, `e2e/demo/joiners.spec.ts` | Sidebar + guarded `/joiners` page, preview/edit/confirm/sequential-run/manual-tasks UI, docs, and Playwright browser E2E with fake services |

---

### Task 1: Shared Member Lists, Address Generation, and CSV Parsing

**Files:**
- Create: `lib/memberOptions.ts`
- Modify: `app/components/dashboard/EditableProfileForm.tsx:42-115`
- Create: `lib/joiners/types.ts`
- Create: `lib/joiners/address.ts`
- Create: `lib/joiners/csv.ts`
- Test: `tests/joiners-csv-address.test.mjs`

**Interfaces:**
- Produces in `lib/memberOptions.ts`:
  - `SELF_SELECTABLE_DEPARTMENTS: readonly string[]` (`Industry`, `Web3 Talents`, `Legal & Finance`, `External Relations`, `Education`, `Marketing`, `IT & Development`, `Research`)
  - `BOARD_ASSIGNED_DEPARTMENTS: readonly string[]` (`President`, `Vice President`)
  - `MEMBER_DEGREES: readonly string[]` (`Bachelor`, `Master`, `PhD`, `Associate`, `Diploma`, `Other`)
  - `MERCH_SIZES: readonly string[]` (`XS`, `S`, `M`, `L`, `XL`, `XXL`)
  - `defaultSemesterForDate(date?: Date): string` (Oct–Dec → `WS{year}`, Jan–Mar → `WS{year - 1}`, Apr–Sep → `SS{year}`)
- Produces in `lib/joiners/types.ts`:
  - `JoinerRowState = 'ready' | 'unfinished' | 'done' | 'already_member' | 'needs_decision' | 'cannot_be_used' | 'replaced'`
  - `JoinerSocials = { linkedin?: string; github?: string; telegram?: string; discord?: string; instagram?: string; twitter?: string }`
  - `ParsedJoinerRow` (`rowNumber`, `submissionId`, `submittedAt`, `firstName`, `lastName`, `fullName`, `privateEmail`, `universityEmail`, `department`, `phone`, `university`, `degree`, `merchSize`, `socials`, `validationErrors: string[]`, `replacedByRow?: number`)
  - `JoinerRowOverride = { clubEmail?: string; privateEmail?: string; department?: string; confirmDifferentPerson?: boolean }`
  - `JoinerManualTask = { platform: string; target: string; reason: string; memberName?: string }`
  - `JoinerStepSummary = { dbEntry: 'pending' | 'done'; googleAccount: 'pending' | 'done' | 'collision'; email: 'pending' | 'sent' | 'failed'; access: 'pending' | 'done' | 'partial' }`
  - `JoinerPreviewRow`, `JoinerPreviewResponse`, `JoinerProcessRequest`, `JoinerProcessResult`, `JoinerResendPasswordRequest`, `JoinerResendPasswordResult`
- Produces in `lib/joiners/address.ts`:
  - `generateClubAddress(firstName: string, lastName: string, domain?: string): string | null`
  - `suggestNextFreeAddress(baseAddress: string, taken: ReadonlySet<string>): string`
  - `isValidClubAddress(email: string, domain?: string): boolean`
- Produces in `lib/joiners/csv.ts`:
  - `MAX_JOINER_CSV_BYTES = 1_048_576` (1 MB)
  - `MAX_JOINER_CSV_ROWS = 100`
  - `parseJoinerCsv(rawCsv: string): { ok: true; rows: ParsedJoinerRow[] } | { ok: false; error: string }`

- [ ] **Step 1: Install workspace dependencies (if `node_modules` missing)**

Run: `pnpm install`
Expected: dependencies install cleanly without modifying `pnpm-lock.yaml`.

- [ ] **Step 2: Write the failing unit tests in `tests/joiners-csv-address.test.mjs`**

```javascript
import assert from 'node:assert/strict'
import test from 'node:test'
import { load } from './helpers/load-ts-module.mjs'

const options = load('lib/memberOptions.ts')
const address = load('lib/joiners/address.ts')
const csv = load('lib/joiners/csv.ts', { '@/lib/memberOptions': options })

test('address generation handles umlauts, accents, double names, hyphens, and non-Latin', () => {
  assert.equal(address.generateClubAddress('Jörg', 'Müller'), 'joerg.mueller@tum-blockchain.com')
  assert.equal(address.generateClubAddress('Renée Marie', 'van der Berg-Weiß'), 'renee.vanderberg-weiss@tum-blockchain.com')
  assert.equal(address.generateClubAddress('山田', '太郎'), null)
  assert.equal(
    address.suggestNextFreeAddress('max.sample@tum-blockchain.com', new Set(['max.sample@tum-blockchain.com', 'max.sample2@tum-blockchain.com'])),
    'max.sample3@tum-blockchain.com',
  )
})

test('defaultSemesterForDate returns WS/SS semester codes', () => {
  assert.equal(options.defaultSemesterForDate(new Date('2026-11-15T12:00:00Z')), 'WS2026')
  assert.equal(options.defaultSemesterForDate(new Date('2027-02-01T12:00:00Z')), 'WS2026')
  assert.equal(options.defaultSemesterForDate(new Date('2027-05-01T12:00:00Z')), 'SS2027')
})

test('parseJoinerCsv handles BOM, quotes, line breaks, extra columns, X->twitter, and ignores Area of Expertise', () => {
  const input = '\uFEFFSubmission ID,Submitted at,First name,Last name,Private email,University email,Department,Phone,University,Degree,Merch size,LinkedIn,GitHub,Telegram,Discord,Instagram,X,Extra Column\r\n'
    + 'sub-1,2027-04-10 10:00:00,Ada,Example,ada@example.invalid,ada@tum.de,Research,+49 170 111,"TU\nMunich",Master,M,,,,,,@ada_x,ignored\r\n'
  const res = csv.parseJoinerCsv(input)
  assert.equal(res.ok, true)
  assert.equal(res.rows.length, 1)
  assert.equal(res.rows[0].validationErrors.length, 0)
  assert.equal(res.rows[0].university, 'TU\nMunich')
  assert.equal(res.rows[0].socials.twitter, '@ada_x')
})

test('parseJoinerCsv enforces file limits, required columns, required fields, at least 1 social, and blocks President/VP', () => {
  assert.equal(csv.parseJoinerCsv('First name,Last name\nAda,Example').ok, false)
  const over100 = ['Submission ID,Submitted at,First name,Last name,Private email,University email,Department,Phone,University,Degree,Merch size,GitHub',
    ...Array.from({ length: 101 }, (_, i) => `s${i},2027-04-10 10:00:00,A,B,a${i}@example.invalid,a${i}@tum.de,Research,+49 1,TUM,Master,M,gh${i}`)].join('\n')
  assert.equal(csv.parseJoinerCsv(over100).ok, false)
  assert.equal(csv.parseJoinerCsv('a'.repeat(1_048_577)).ok, false)

  const badRows = 'Submission ID,Submitted at,First name,Last name,Private email,University email,Department,Phone,University,Degree,Merch size,GitHub\n'
    + 's1,2027-04-10 10:00:00,No,Social,no@example.invalid,no@tum.de,Research,+49 1,TUM,Master,M,\n'
    + 's2,2027-04-10 10:00:00,Bad,Dept,bad@example.invalid,bad@tum.de,President,+49 1,TUM,Master,M,gh2\n'
    + 's3,2027-04-10 10:00:00,Miss,Phone,mp@example.invalid,mp@tum.de,Research,,TUM,Master,M,gh3'
  const res = csv.parseJoinerCsv(badRows)
  assert.equal(res.ok, true)
  assert.match(res.rows[0].validationErrors.join(' '), /social/i)
  assert.match(res.rows[1].validationErrors.join(' '), /department/i)
  assert.match(res.rows[2].validationErrors.join(' '), /phone/i)
})

test('parseJoinerCsv marks older duplicate rows by private email, university email, or submission ID as replaced', () => {
  const dup = 'Submission ID,Submitted at,First name,Last name,Private email,University email,Department,Phone,University,Degree,Merch size,GitHub\n'
    + 's1,2027-04-10 10:00:00,Ada,Example,ada@example.invalid,ada@tum.de,Research,+49 1,TUM,Master,M,ada1\n'
    + 's2,2027-04-10 12:00:00,Ada,Example,ADA@example.invalid,ada@tum.de,Industry,+49 1,TUM,Master,M,ada2\n'
    + 's3,2027-04-10 11:00:00,Ada,Example,other@example.invalid,ADA@tum.de,Marketing,+49 1,TUM,Master,M,ada3'
  const res = csv.parseJoinerCsv(dup)
  assert.equal(res.ok, true)
  assert.equal(res.rows[0].replacedByRow, 2)
  assert.equal(res.rows[1].replacedByRow, undefined)
  assert.equal(res.rows[2].replacedByRow, 2)
})
```

- [ ] **Step 3: Run test to verify it fails**

Run: `node --test tests/joiners-csv-address.test.mjs`
Expected: FAIL (`ENOENT` on `lib/memberOptions.ts`).

- [ ] **Step 4: Implement `lib/memberOptions.ts`, `lib/joiners/types.ts`, `lib/joiners/address.ts`, `lib/joiners/csv.ts` and wire `EditableProfileForm.tsx`**

- `lib/memberOptions.ts`: export the 4 readonly arrays and `defaultSemesterForDate`.
- `app/components/dashboard/EditableProfileForm.tsx`: replace inline `SELF_SELECTABLE_DEPARTMENTS`, `BOARD_ASSIGNED_DEPARTMENTS`, degree options, and merch size options with imports from `@/lib/memberOptions`.
- `lib/joiners/address.ts`: implement umlaut replacements before NFD accent stripping, first word of first name + joined words of last name (keeping hyphens), and `suggestNextFreeAddress` incrementing suffix from `2`.
- `lib/joiners/csv.ts`: implement RFC-4180 parser (strip `\uFEFF`, handle quoted fields with `\r\n`/`\n` and `""`), require exact case-insensitive trimmed headers for `Submission ID`, `Submitted at`, `First name`, `Last name`, `Private email`, `University email`, `Department`, `Phone`, `University`, `Degree`, `Merch size`, and at least one of the 6 social headers (`LinkedIn`, `GitHub`, `Telegram`, `Discord`, `Instagram`, `X`). Validate every required field + case-insensitive canonical matching for department/degree/merch size + at least 1 non-empty social. Deduplicate rows sharing `submissionId`, `privateEmail`, or `universityEmail` keeping the newest `Submitted at` (tie-break: later row in file).

- [ ] **Step 5: Run tests to verify pass**

Run: `node --test tests/joiners-csv-address.test.mjs`
Expected: PASS (all tests green).

- [ ] **Step 6: Commit**

```bash
git add lib/memberOptions.ts lib/joiners/types.ts lib/joiners/address.ts lib/joiners/csv.ts app/components/dashboard/EditableProfileForm.tsx tests/joiners-csv-address.test.mjs
git commit -m "feat: add shared member options, joiner CSV parser, and club address generator"
```

---

### Task 2: Database Migration (`joiner_log` + Atomic RPCs) and PGlite Tests

**Files:**
- Modify: `package.json` (add `@electric-sql/pglite` to `devDependencies` and `test:joiners` script)
- Create: `supabase/joiner_funnel.sql`
- Test: `tests/joiner-funnel-db.test.mjs`

**Interfaces:**
- Produces in Postgres (`public` schema):
  - Table `public.joiner_log`: `submission_id text primary key`, `member_id bigint not null unique references public.members_main(id) on delete cascade`, `created_by bigint references public.members_main(id) on delete set null`, `created_at timestamptz not null default now()`, `google_account_created_at timestamptz`, `last_email_sent_at timestamptz`, `last_email_sent_by bigint references public.members_main(id) on delete set null`, `access_granted_at timestamptz`.
  - `public.create_joiner_entry(p_submission_id text, p_member jsonb) returns table(member_id bigint, submission_id text, created boolean)`
  - `public.update_joiner_entry(p_submission_id text, p_tbc_email text default null, p_clear_tbc_email boolean default false, p_private_email text default null, p_department text default null) returns public.joiner_log`
  - `public.mark_joiner_step(p_submission_id text, p_step text) returns public.joiner_log` (`p_step` in `'google_account_created' | 'email_sent' | 'access_granted'`)

- [ ] **Step 1: Add `@electric-sql/pglite` devDependency**

Run: `pnpm add -D @electric-sql/pglite`
Expected: `@electric-sql/pglite` added to `devDependencies`.

- [ ] **Step 2: Write failing PGlite tests in `tests/joiner-funnel-db.test.mjs`**

Model after `fix/member-managed-fields:tests/member-managed-fields.test.mjs` (in-memory PGlite, creates minimal `auth.uid()`, `auth.jwt()`, `members_main`, loads `supabase/members_board_access.sql`, `supabase/access_provisioning_rules.sql`, and applies `supabase/joiner_funnel.sql` twice to verify idempotency). Assert:
1. Active Head of IT, President, and Vice President can call `create_joiner_entry`, creating both `members_main` (`Role = 'Core Member'`, `Status = 'Active'`, all form columns, `Area of Expertise` always null) and `joiner_log` (recording `created_by`, no PII columns in `joiner_log`).
2. Re-calling `create_joiner_entry` with the same `submission_id` returns `{ member_id, submission_id, created: false }` without duplicating or altering the member row.
3. Non-leadership board members, core members, inactive leaders, and anonymous callers are rejected with `42501` on `create_joiner_entry`, `update_joiner_entry`, `mark_joiner_step`, and `select` from `joiner_log`.
4. Direct `insert`/`update`/`delete` on `joiner_log` by `authenticated` fails with permission error.
5. `Department = 'President'` or `'Vice President'` is rejected with `22023` in both `create_joiner_entry` and `update_joiner_entry`.
6. `update_joiner_entry` enforces step locks:
   - `p_tbc_email` / `p_clear_tbc_email` works before `google_account_created`, fails after.
   - `p_private_email` works while `members_main."UUID"` is null, fails once `"UUID"` is set.
   - `p_department` works before `access_granted`, fails after.
   - Never updates a `members_main` row not linked in `joiner_log`.
7. Deleting the member cascades and deletes the `joiner_log` row.
8. Managed-field trigger (`enforce_member_role_and_department_changes`) still blocks a regular core member from changing their own `Role` or changing `Department` a second time.

- [ ] **Step 3: Run test to verify it fails**

Run: `node --test tests/joiner-funnel-db.test.mjs`
Expected: FAIL (`ENOENT` on `supabase/joiner_funnel.sql`).

- [ ] **Step 4: Write `supabase/joiner_funnel.sql`**

- Idempotent `begin; ... commit;` migration with `create table if not exists public.joiner_log`, RLS enabled, `select` policy using `public.can_manage_access_provisioning()`, `revoke all` + `grant select` only on table.
- All three `SECURITY DEFINER` functions set `search_path = ''`, verify `auth.uid() is not null` and `public.can_manage_access_provisioning()` (raising `42501`), resolve `actor_id` from `members_main`, and enforce exact validation/locks. Grant execute to `authenticated` only (revoke from `public, anon`).
- Add `notify pgrst, 'reload schema';` at end.

- [ ] **Step 5: Run PGlite tests to verify pass**

Run: `node --test tests/joiner-funnel-db.test.mjs`
Expected: PASS (all DB tests green).

- [ ] **Step 6: Commit**

```bash
git add package.json pnpm-lock.yaml supabase/joiner_funnel.sql tests/joiner-funnel-db.test.mjs
git commit -m "feat: add joiner_log table and atomic joiner funnel RPCs"
```

---

### Task 3: Scoped Google Workspace Account Client

**Files:**
- Create: `lib/server/joiners/googleAccounts.ts`
- Test: `tests/joiners-google-accounts.test.mjs`

**Interfaces:**
- Consumes: `GoogleServiceAccountCredentials`, `GoogleWorkspaceApiError`, `GoogleWorkspaceFetchLike`, `signGoogleServiceAccountJwt`, `DEFAULT_GOOGLE_DIRECTORY_API_BASE_URL`, `DEFAULT_GOOGLE_OAUTH_TOKEN_URL`, `GOOGLE_JWT_BEARER_GRANT_TYPE` from `lib/server/access-provisioning/adapters/google-workspace/client.ts`.
- Produces in `lib/server/joiners/googleAccounts.ts`:
  - `GOOGLE_ACCOUNT_CREATION_SCOPES = ['https://www.googleapis.com/auth/admin.directory.user', 'https://www.googleapis.com/auth/admin.directory.group.readonly'] as const`
  - `formatJoinerMark(memberId: number): string` → `"tbc-joiner:${memberId}"`
  - `hasMatchingJoinerMark(user: GoogleDirectoryUserSummary, memberId: number): boolean`
  - `isNeverSignedIn(user: GoogleDirectoryUserSummary): boolean` (true iff `!user.lastLoginTime` or `user.lastLoginTime.startsWith('1970-01-01')`)
  - `GoogleAccountOwnershipError`, `GoogleAccountAlreadySignedInError`
  - `GoogleAddressCheckResult = { status: 'free' } | { status: 'group' } | { status: 'user' | 'alias'; user: GoogleDirectoryUserSummary }`
  - `GoogleAccountClient`: `{ checkAddressAvailability(email), createUser(input), resetPasswordIfNeverSignedIn(input), groupExists(groupEmail) }` (NO delete or suspend methods!)
  - `createGoogleAccountClient(credentials, options?): GoogleAccountClient`
  - `resolveGoogleAccountCredentials(secrets: SecretProvider): Promise<{ credentials: GoogleServiceAccountCredentials; domain: string } | null>`

- [ ] **Step 1: Write failing tests in `tests/joiners-google-accounts.test.mjs`**

Test using a generated test RSA keypair (`crypto.generateKeyPairSync('rsa', ...)`) and fake `fetchFn`:
1. Token request JWT includes `admin.directory.user` and `admin.directory.group.readonly`, while `DEFAULT_GOOGLE_WORKSPACE_SCOPES` in `client.ts` remains unchanged.
2. `checkAddressAvailability` distinguishes `'free'` (user 404 + group 404), `'user'` (user 200 with matching `primaryEmail`), `'alias'` (user 200 where `primaryEmail` differs from queried email), and `'group'` (user 404 + group 200).
3. `createUser` sends `POST /users` with `changePasswordAtNextLogin: true` and `externalIds: [{ value: 'tbc-joiner:42', type: 'organization' }]`.
4. `resetPasswordIfNeverSignedIn` succeeds when mark matches and `lastLoginTime` is absent or `1970-01-01T00:00:00.000Z`, sending `PUT /users/{email}` with `{ password, changePasswordAtNextLogin: true }`.
5. `resetPasswordIfNeverSignedIn` throws `GoogleAccountOwnershipError` and makes zero `PUT` calls when mark is missing or belongs to another member ID.
6. `resetPasswordIfNeverSignedIn` throws `GoogleAccountAlreadySignedInError` and makes zero `PUT` calls when `lastLoginTime` is a real timestamp (e.g. `2027-04-12T09:00:00.000Z`).
7. Client object has no `deleteUser`, `suspendUser`, or `removeUser` properties.
8. `groupExists` returns `true` on 200 and `false` on 404.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/joiners-google-accounts.test.mjs`
Expected: FAIL (`ENOENT` on `lib/server/joiners/googleAccounts.ts`).

- [ ] **Step 3: Implement `lib/server/joiners/googleAccounts.ts`**

Reuse `signGoogleServiceAccountJwt` for token exchange with `GOOGLE_ACCOUNT_CREATION_SCOPES`. Never include password values in error messages.

- [ ] **Step 4: Run test to verify pass**

Run: `node --test tests/joiners-google-accounts.test.mjs`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add lib/server/joiners/googleAccounts.ts tests/joiners-google-accounts.test.mjs
git commit -m "feat: add scoped Google Workspace account creation client"
```

---

### Task 4: Starting Password Generator and Mailgun Sign-in Email Sender

**Files:**
- Create: `lib/server/joiners/email.ts`
- Test: `tests/joiners-email.test.mjs`

**Interfaces:**
- Consumes: `canManageAccessProvisioning`, `type PolicyMember` from `lib/server/access-provisioning/policy.ts`.
- Produces in `lib/server/joiners/email.ts`:
  - `generateStartingPassword(length?: number): string` (min length 16, default 20, `node:crypto` `randomInt`, unambiguous charset excluding `0, O, 1, l, I`, includes upper + lower + digit)
  - `resolveLeadershipReplyTo(members: readonly PolicyMember[], fallbackEmail?: string | null): string[]` (active President, Vice President, Head of IT `TBC Email`s, lowercased, deduped, sorted; falls back to `fallbackEmail` if empty)
  - `buildJoinerWelcomeEmail(input: { firstName: string; clubEmail: string; startingPassword: string; platformUrl?: string }): { subject: string; text: string }`
  - `sendJoinerWelcomeEmail(input: { toEmail: string; firstName: string; clubEmail: string; startingPassword: string; replyTo: readonly string[]; platformUrl?: string; fetchFn?: typeof fetch; env?: Record<string, string | undefined> }): Promise<{ messageId?: string }>`

- [ ] **Step 1: Write failing tests in `tests/joiners-email.test.mjs`**

Assert:
1. `generateStartingPassword()` returns length ≥ 16 (default 20), excludes `[0O1lI]`, contains upper/lower/digit, and rejects lengths `< 16`.
2. `resolveLeadershipReplyTo` returns active President, Vice President, and Head of IT club emails only (ignores inactive leaders, regular board members, core members, and groups like `it@`).
3. `buildJoinerWelcomeEmail` produces exact subject `"Your TUM Blockchain Club account"` and plain text matching the spec template (first name greeting, club address, starting password, 3 steps, Tally & Notion notes, reply prompt).
4. `sendJoinerWelcomeEmail` sends `POST https://api.eu.mailgun.net/v3/mg.tum-blockchain.com/messages` with `o:tracking=no`, `o:tracking-clicks=no`, `o:tracking-opens=no`, `h:Reply-To` set to the joined leadership emails, `from` on `mg.tum-blockchain.com`, and plain `text` body.
5. When Mailgun returns 500 with a body echoing the request, the thrown error never contains `startingPassword` or email body text.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/joiners-email.test.mjs`
Expected: FAIL (`ENOENT`).

- [ ] **Step 3: Implement `lib/server/joiners/email.ts`**

Follow the exact Mailgun EU fetch pattern from `lib/server/coffeeChats.ts:233-277`, adding `h:Reply-To` and the three `o:tracking*` = `'no'` flags. Throw a sanitized status-only error (`Mailgun rejected the message with status ${response.status}`) so neither body nor password can ever leak.

- [ ] **Step 4: Run test to verify pass**

Run: `node --test tests/joiners-email.test.mjs`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add lib/server/joiners/email.ts tests/joiners-email.test.mjs
git commit -m "feat: add joiner starting password generator and Mailgun welcome email"
```

---

### Task 5: Single-Joiner Access Planner and Granter

**Files:**
- Create: `lib/server/joiners/access.ts`
- Test: `tests/joiners-access.test.mjs`

**Interfaces:**
- Consumes: `MANAGED_PLATFORM_IDS`, `resolveMemberEmail`, `type PolicyMember` from `lib/server/access-provisioning/policy.ts`; `evaluateEntitlementsFromStoredRules`, `type AccessProvisioningState` from `lib/server/access-provisioning/rulesStore.ts`; `formatGroupMembershipId` from `lib/server/access-provisioning/adapters/google-workspace`; `type AccessAdapter`, `type SecretProvider` from `lib/server/access-provisioning/types.ts`; `type JoinerManualTask` from `lib/joiners/types.ts`.
- Produces in `lib/server/joiners/access.ts`:
  - `PlannedJoinerAccess = { googleGroups: string[]; tally: boolean; manualTasks: JoinerManualTask[] }`
  - `planJoinerAccess(member: PolicyMember, state: AccessProvisioningState, options?: { tallyConnected?: boolean; missingGoogleGroups?: ReadonlySet<string> }): PlannedJoinerAccess`
  - `GrantJoinerAccessResult = { status: 'done' | 'partial'; googleGroupsAdded: string[]; tallyInvited: boolean; manualTasks: JoinerManualTask[]; errors: string[] }`
  - `grantJoinerAccess(input: { member: PolicyMember; state: AccessProvisioningState; secrets: SecretProvider; googleAdapter: AccessAdapter; tallyAdapter: AccessAdapter; groupExists: (groupEmail: string) => Promise<boolean>; sleep?: (ms: number) => Promise<void>; retryDelaysMs?: readonly number[] }): Promise<GrantJoinerAccessResult>`

- [ ] **Step 1: Write failing tests in `tests/joiners-access.test.mjs`**

Assert:
1. `planJoinerAccess` for a Research Core Member plans `members@tum-blockchain.com` + `research@tum-blockchain.com` for Google Groups, Tally automated when connected (or by-hand when disconnected), and Notion by-hand with `University Email`.
2. `grantJoinerAccess` checks each group from rules (including `research@`, even though it is not in `GOOGLE_WORKSPACE_DEFAULT_MANAGED_GROUPS`):
   - When `groupExists('research@tum-blockchain.com')` is `false`, adds `research@tum-blockchain.com` to `manualTasks` and still adds `members@tum-blockchain.com`.
   - Retries transient user-not-found (404/400) errors on a newly created Google account using `retryDelaysMs: [0, 0]` and succeeds on attempt 2.
3. `grantJoinerAccess` invites joiner to Tally using `tallyAdapter.grantAccess` (all workspaces when `tally.workspace_id` is omitted) when `tally.api_key` is present, skips if already invited/member (`409` or present in `listAccess`), and puts Tally on `manualTasks` when `tally.api_key` is absent.
4. Any grant item marked `requiresApproval: true` goes to `manualTasks` without calling `grantAccess`.
5. `revokeAccess` is NEVER called on any adapter (assert `revokeCalls === 0`, even when other people exist in `listAccess`).

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/joiners-access.test.mjs`
Expected: FAIL (`ENOENT`).

- [ ] **Step 3: Implement `lib/server/joiners/access.ts`**

Evaluate stored rules for `[member]` across `MANAGED_PLATFORM_IDS`. For Google Groups, verify each target group via `groupExists`, then call `googleAdapter.grantAccess` for existing groups (passing only this joiner's grant items, retrying brief propagation failures). For Tally, verify `secrets.hasSecret('tally.api_key', 'TALLY_API_KEY')` — if absent, push to `manualTasks`; if present, call `tallyAdapter.dryRunDiff([desired], { secrets, dryRun: true })`, take only `toGrant` matching this joiner's email with `!requiresApproval` (any with `requiresApproval` go to `manualTasks`), and call `tallyAdapter.grantAccess`. Notion and all other entitled platforms go to `manualTasks` with `resolveMemberEmail(member, platformId)`.

- [ ] **Step 4: Run test to verify pass**

Run: `node --test tests/joiners-access.test.mjs`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add lib/server/joiners/access.ts tests/joiners-access.test.mjs
git commit -m "feat: add single-joiner access planner and grant runner"
```

---

### Task 6: Preview, Recognition, and Collision Detection

**Files:**
- Create: `lib/server/joiners/auth.ts`
- Create: `lib/server/joiners/services.ts`
- Create: `lib/server/joiners/preview.ts`
- Test: `tests/joiners-preview.test.mjs`

**Interfaces:**
- Produces in `lib/server/joiners/auth.ts`:
  - `JoinerFunnelError extends Error` (`status: number`)
  - `requireJoinerManager(): Promise<{ client: SupabaseClient; actorMember: PolicyMember | null; isDevBypass: boolean }>` (same `can_manage_access_provisioning()` check as `lib/server/accessOverview.ts`, called before CSV parsing or vault access)
- Produces in `lib/server/joiners/services.ts`:
  - `JoinerDbPort`: `{ loadMembers(), loadJoinerLogs(), loadProvisioningState(), createJoinerEntry(...), updateJoinerEntry(...), markJoinerStep(...) }`
  - `JoinerServices`: `{ db, googleAccounts, googleAdapter, tallyAdapter, secrets, sendEmail, domain, sleep?, retryDelaysMs? }`
  - `isJoinerFakeModeEnabled(env?: Record<string, string | undefined>): boolean` (false whenever `NODE_ENV === 'production'` or `VERCEL_ENV === 'production'`)
  - `createFakeJoinerServices(): JoinerServices` (singleton in-memory state per dev process + `resetFakeJoinerServices()` for tests)
  - `createLiveJoinerServices(client): Promise<JoinerServices>`
- Produces in `lib/server/joiners/preview.ts`:
  - `previewJoiners(input: { csv: string; semesterJoined?: string; overrides?: Record<string, JoinerRowOverride> }, services: JoinerServices): Promise<JoinerPreviewResponse>`

- [ ] **Step 1: Write failing tests in `tests/joiners-preview.test.mjs`**

Assert:
1. `isJoinerFakeModeEnabled` returns `false` whenever `NODE_ENV === 'production'` or `VERCEL_ENV === 'production'`, even if `JOINER_FUNNEL_FAKE_SERVICES === 'true'`.
2. Recognition order:
   - Matching `submission_id` in `joiner_log` → same joiner (`unfinished` if steps missing, `done` if all steps complete; DB values win over CSV unless overridden).
   - Matching private or university email against a non-funnel member → `already_member` (cannot be selected).
   - Matching private or university email against a funnel-created member → same joiner (`unfinished`/`done`).
   - Same full name as an existing member with no matching email → `needs_decision` (`name_collision`), becomes `ready` when override `confirmDifferentPerson: true` is supplied.
3. Address collisions:
   - Collision against Google user, Google alias, Google group, existing `members_main."TBC Email"`, or another active row in the same CSV → `needs_decision` (`address_taken`) with `suggestedClubEmail` (`first.last2@domain`).
   - Non-Latin name with no override → `needs_decision` (`address_required`).
   - Operator override supplying a free valid club address resolves `address_taken` / `address_required` to `ready`.
4. Preview is strictly read-only: zero DB writes, zero Google user creations, zero emails sent, zero `grantAccess` calls.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/joiners-preview.test.mjs`
Expected: FAIL (`ENOENT`).

- [ ] **Step 3: Implement `lib/server/joiners/auth.ts`, `lib/server/joiners/services.ts`, and `lib/server/joiners/preview.ts`**

Wire `createFakeJoinerServices()` with made-up existing members (including one existing member for `already_member`, one same-name member for `name_collision`, one taken Google alias/group, active leadership members for `Reply-To`, seeded Google Workspace + Tally + Notion rules, and `research@tum-blockchain.com` missing in Google so the by-hand list is exercised!).

- [ ] **Step 4: Run test to verify pass**

Run: `node --test tests/joiners-preview.test.mjs`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add lib/server/joiners/auth.ts lib/server/joiners/services.ts lib/server/joiners/preview.ts tests/joiners-preview.test.mjs
git commit -m "feat: add joiner preview, recognition, collision checks, and fake services"
```

---

### Task 7: Single-Person 4-Step Processor and Resend-Password Flow

**Files:**
- Create: `lib/server/joiners/processOne.ts`
- Test: `tests/joiners-process.test.mjs`

**Interfaces:**
- Consumes: `previewJoiners` helpers / recognition, `JoinerServices`, `generateStartingPassword`, `resolveLeadershipReplyTo`, `grantJoinerAccess`, `hasMatchingJoinerMark`, `isNeverSignedIn`.
- Produces in `lib/server/joiners/processOne.ts`:
  - `processOneJoiner(input: { csv: string; submissionId: string; semesterJoined: string; override?: JoinerRowOverride; actorEmail?: string | null }, services: JoinerServices): Promise<JoinerProcessResult>`
  - `resendJoinerPassword(input: { submissionId: string; privateEmail?: string; actorEmail?: string | null }, services: JoinerServices): Promise<JoinerResendPasswordResult>`

- [ ] **Step 1: Write failing tests in `tests/joiners-process.test.mjs`**

Assert:
1. Happy path runs all 4 steps in order: creates DB entry + `joiner_log`, creates Google account with `tbc-joiner:<memberId>` mark, sends welcome email with `Reply-To` = active President, VP, Head of IT, grants Google Groups + Tally, and returns grouped `manualTasks` (Notion with `University Email`, missing `research@` group). Neither `result` nor any logger message contains the generated password or raw form answers.
2. Server re-validates everything (rejects `already_member`, `cannot_be_used`, unresolved `name_collision`, unresolved `address_taken`, or invalid `President` department regardless of client input).
3. Step-by-step interruption & resume (4 separate tests):
   - Stop after step 1 (Google create throws) → re-run skips DB insert, creates Google account, emails, grants access.
   - Stop after step 2 (Mailgun throws) → Google account stays, result says `email: 'failed'`, re-run resets password (account never signed in + mark matches), sends email, grants access.
   - Stop after step 3 (Google group grant fails) → re-run does NOT send email again (`emailsSent === 1`), completes group grant.
   - Re-run after step 4 (`done`) → no-op, zero Google/Mailgun/adapter mutations.
4. Race collision on step 2 (Google account appears without matching `tbc-joiner:<id>` mark): clears `TBC Email` on the new DB entry via `updateJoinerEntry(..., clearTbcEmail: true)`, returns `state: 'needs_decision'`, sends zero emails, never touches the pre-existing Google account.
5. Corrections & `resendJoinerPassword`:
   - Correcting `privateEmail` before first sign-in updates DB, sets a new Google password, and sends to the new address.
   - Correcting `clubEmail` after Google account exists or `department` after access is granted is rejected.
   - `resendJoinerPassword` fails cleanly when the account has already signed in (`lastLoginTime` set) or lacks the matching mark.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/joiners-process.test.mjs`
Expected: FAIL (`ENOENT`).

- [ ] **Step 3: Implement `lib/server/joiners/processOne.ts`**

Keep starting password strictly local to the function scope; pass only to `createUser`/`resetPasswordIfNeverSignedIn` and `sendEmail`, never attach to return objects, DB rows, or error details.

- [ ] **Step 4: Run test to verify pass**

Run: `node --test tests/joiners-process.test.mjs`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add lib/server/joiners/processOne.ts tests/joiners-process.test.mjs
git commit -m "feat: add single-joiner 4-step processor and password resend logic"
```

---

### Task 8: Guarded API Routes (`/api/joiners/*`)

**Files:**
- Create: `app/api/joiners/preview/route.ts`
- Create: `app/api/joiners/process/route.ts`
- Create: `app/api/joiners/resend-password/route.ts`
- Test: `tests/joiners-api.test.mjs`

**Interfaces:**
- Produces:
  - `POST /api/joiners/preview` (body `{ csv: string, semesterJoined?: string, overrides?: Record<string, JoinerRowOverride> }`) → `JoinerPreviewResponse`
  - `POST /api/joiners/process` (body `{ csv: string, submissionId: string, semesterJoined: string, override?: JoinerRowOverride }`) → `JoinerProcessResult` (re-parses/validates the single row from server-side payload; never trusts client-computed status)
  - `POST /api/joiners/resend-password` (body `{ submissionId: string, privateEmail?: string }`) → `JoinerResendPasswordResult`
  - All routes set `Cache-Control: private, no-store`, export `maxDuration = 60`, and export ONLY `POST`.

- [ ] **Step 1: Write failing API route tests in `tests/joiners-api.test.mjs`**

Model after `tests/access-overview-api.test.mjs`. Assert:
1. Signed-out (401), non-leadership (403), RPC-error (503), and non-leader dev bypass (403) are rejected BEFORE CSV parsing and BEFORE opening the vault (`vaultTouched === false`, `parseCalled === false`) on all three routes.
2. Authorized leader gets 200 with `Cache-Control: private, no-store`.
3. Invalid JSON or oversized CSV returns 400 with a plain message.
4. Internal errors return 500 with a generic message (never exposing DB details, passwords, or form answers).
5. None of the routes export `GET`, `PUT`, `PATCH`, or `DELETE`.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/joiners-api.test.mjs`
Expected: FAIL (`ENOENT`).

- [ ] **Step 3: Implement the three API routes**

Every route calls `await requireJoinerManager()` as its very first statement before reading/parsing the request body or creating services.

- [ ] **Step 4: Run test to verify pass**

Run: `node --test tests/joiners-api.test.mjs`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add app/api/joiners/preview/route.ts app/api/joiners/process/route.ts app/api/joiners/resend-password/route.ts tests/joiners-api.test.mjs
git commit -m "feat: add guarded API routes for joiner preview, processing, and password resend"
```

---

### Task 9: Dashboard Routing, Sidebar Wiring, and `/joiners` UI

**Files:**
- Modify: `app/components/dashboard/types.ts:33-50`
- Modify: `app/dashboard/lib/routes.ts:3-58`
- Modify: `app/components/dashboard/DashboardSidebar.tsx:52-154`
- Modify: `app/dashboard/useDashboardController.tsx:100-140`
- Modify: `app/dashboard/DashboardFrame.tsx:45-62`
- Create: `app/(dashboard)/joiners/page.tsx`
- Create: `app/dashboard/tabs/joiners/JoinersPage.tsx`
- Create: `app/dashboard/tabs/joiners/JoinerRowCard.tsx`
- Create: `app/dashboard/tabs/joiners/JoinerConfirmDialog.tsx`
- Create: `app/dashboard/tabs/joiners/ManualTasksCard.tsx`

**Interfaces:**
- Consumes: `defaultSemesterForDate`, `SELF_SELECTABLE_DEPARTMENTS` from `lib/memberOptions.ts`; types from `lib/joiners/types.ts`; API endpoints `/api/joiners/preview`, `/api/joiners/process`, `/api/joiners/resend-password`; `requireJoinerManager` from `lib/server/joiners/auth.ts`; shadcn components from `components/ui/*`.
- Produces: `/joiners` route visible in Administration sidebar (`New Joiners`, `UserPlusIcon`) to the exact same users as `showAccessOverviewTab` (hidden in Normal Member View and server-redirected for unauthorized users).

- [ ] **Step 1: Wire dashboard tab, route, sidebar, and server page guard**

- Add `'joiners'` to `DashboardTab`, `TAB_ROUTES`, `PATHNAME_TO_TAB`, and `NAVIGATION_GROUPS` (Administration, next to Access Overview, gated by `showAccessOverviewTab`).
- Add redirect `useEffect` in `useDashboardController.tsx` for `activeTab === 'joiners' && !showAccessOverviewTab`.
- Create `app/(dashboard)/joiners/page.tsx` calling `requireJoinerManager()` (redirecting 401 → `/signin`, 403 → `/home`) and rendering `<JoinersPage />`.

- [ ] **Step 2: Build the `/joiners` UI components**

- `JoinersPage.tsx`:
  - Header with `Choose CSV` file input (`.csv`, client-side 1 MB check + server preview), editable `Semester joined` input prefilled via `defaultSemesterForDate()`.
  - Summary counts line (`X ready · Y unfinished · Z needs a decision · W already a member`).
  - Renders `JoinerRowCard` list; supports inline edits to club address (before Google account exists, with one-click button to apply `suggestedClubEmail`), private email (before sign-in), department (`Select` using `SELF_SELECTABLE_DEPARTMENTS`, before access granted), and "Confirm different person" checkbox on name collisions. Changing an override re-runs `POST /api/joiners/preview` (debounced / on apply) so server-side availability and states stay authoritative.
  - Primary action button (`Create N accounts` / `Process N joiners`) opens `JoinerConfirmDialog` (uses unprefixed `max-w-lg max-h-[85vh]` on `DialogContent` and non-scrolling footer per `AGENTS.md`) stating exact count of accounts to create/resume and emails to send.
  - Sequential execution loop: iterates selected rows one by one calling `POST /api/joiners/process` (with `AbortController` on unmount so closing stops after the current person), updating each row's live step status (`Account`, `Email`, `Access`) and continuing on single-row failure.
  - Supports "Send new password" action on rows with an existing funnel account that has not signed in (`POST /api/joiners/resend-password`).
  - `ManualTasksCard.tsx`: "To do by hand" grouped by platform, showing joiner name, exact target address (university email for Notion, club email otherwise), and reason (e.g. missing group `research@tum-blockchain.com`).

- [ ] **Step 3: Type-check and lint UI changes**

Run: `pnpm exec tsc --noEmit && pnpm lint`
Expected: zero TypeScript or ESLint errors.

- [ ] **Step 4: Commit**

```bash
git add app/components/dashboard/types.ts app/dashboard/lib/routes.ts app/components/dashboard/DashboardSidebar.tsx app/dashboard/useDashboardController.tsx app/dashboard/DashboardFrame.tsx app/(dashboard)/joiners/page.tsx app/dashboard/tabs/joiners/
git commit -m "feat: add /joiners onboarding funnel page and sidebar navigation"
```

---

### Task 10: Documentation, Test Suite Integration, Browser Verification, and Full Checks

**Files:**
- Modify: `package.json` (include `pnpm test:joiners` in `pnpm test`)
- Modify: `docs/database/schema.md`
- Modify: `lib/server/access-provisioning/README.md`
- Create: `e2e/demo/joiners.spec.ts` (Playwright browser verification against local dev server with `DEV_AUTH_BYPASS=true` + `JOINER_FUNNEL_FAKE_SERVICES=true`, keeping `pnpm test` fast and self-contained)

- [ ] **Step 1: Wire `test:joiners` into `package.json`**

Add `"test:joiners": "node --test tests/joiners-csv-address.test.mjs tests/joiner-funnel-db.test.mjs tests/joiners-google-accounts.test.mjs tests/joiners-email.test.mjs tests/joiners-access.test.mjs tests/joiners-preview.test.mjs tests/joiners-process.test.mjs tests/joiners-api.test.mjs"` and chain `&& pnpm test:joiners` in `"test"`.

- [ ] **Step 2: Update `docs/database/schema.md` and `lib/server/access-provisioning/README.md`**

- `docs/database/schema.md`: add `supabase/joiner_funnel.sql` to Source Of Truth, document `public.joiner_log` columns/constraints/RLS, and document `create_joiner_entry`, `update_joiner_entry`, `mark_joiner_step`.
- `lib/server/access-provisioning/README.md`: add a short "New Joiner Funnel" section explaining `/joiners`, the separate `admin.directory.user` account client, single-person grant-only provisioning, and fake-services dev flag.

- [ ] **Step 3: Verify the full flow in the browser with made-up data and fake services**

Start local Next.js server with `DEV_AUTH_BYPASS=true`, `DEV_AUTH_BYPASS_MEMBER_ID=<fake leader>`, and `JOINER_FUNNEL_FAKE_SERVICES=true`, then verify via Playwright (and browser check):
1. Upload a made-up CSV containing: a ready Research joiner (triggers missing `research@` by-hand item + Notion university email), a ready Marketing joiner with umlauts (`Jörg Muster`), an address collision (`Max Sample` → accept `max.sample2`), a name collision, an existing member (`already_member`), a bad row (`cannot_be_used`), and an older duplicate row (`replaced`).
2. Confirm dialog shows exact counts of accounts and emails.
3. Run sequentially; verify per-row step statuses and grouped "To do by hand" list.
4. Re-upload the exact same CSV; verify completed rows show `Done` (untickable) and nothing is repeated.
5. Trigger "Send new password" on a completed row and verify success message without any password appearing in the DOM or network response.

- [ ] **Step 4: Run all required verification checks**

Run:
```bash
pnpm lint
pnpm exec tsc --noEmit
pnpm test
pnpm build
```
Expected: all 4 commands exit with code 0.

- [ ] **Step 5: Commit**

```bash
git add package.json docs/database/schema.md lib/server/access-provisioning/README.md e2e/demo/joiners.spec.ts
git commit -m "docs: document joiner funnel schema and add end-to-end verification"
```
