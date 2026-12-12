# Recruiting on the Membership Platform: Architecture and Delivery Plan

Status: **draft for board review**. Nothing here is built yet. Section 16 lists the
questions that must be answered before the epochs marked *blocked* can start.
Each question has a recommended default, so "go with the defaults" is a valid answer.

Branch: `feat/recruiting` (platform) and, when E2 starts, `feat/recruiting` (website).

---

## 1. What we are replacing

Today a cycle runs on three disconnected tools:

1. **Tally form** "Apply to be a TBC Member" linked from `recruiting.applyUrl` on the website.
2. **Google Sheet** "Recruiting WiSe 2026/27" (Overview, Applicants and Lists tabs) that the
   board fills in by hand from the Tally export.
3. **Personal inboxes and calendars** for contacting applicants and booking interviews.

What the two attached files show (aggregate numbers only; no applicant data is copied into
this repository):

| Observation | Number | What it means for the design |
| --- | --- | --- |
| Applications WiSe 26/27 | 48, submitted 21 Oct to 21 Nov 2026 | Small volume: everything can load client-side; no server-side pagination needed. Submissions continued after the 15 Nov deadline, so deadline extensions and late entries must be first-class. |
| Tally questions | 34 columns: identity, links, Munich presence, university, subject, degree, semester, 3 long essays, CV, hackathon, "Own Initiative!", 7 department ratings (0 to 5), hours per week, onboarding weekend, privacy consent | Becomes the default form template (section 7.3). |
| Free-text fields that should be structured | Semester has 16 different spellings ("1", "3rd semester", "Final", "N/A", ...); subject has typos; hours per week includes a negative and a decimal value | Use selects, number ranges and autocomplete instead of free text. |
| CVs | All 48 are signed `storage.tally.so` links | These links expire. If we want to keep last cycle's CVs, they must be downloaded soon (question F2). |
| Tracker stages | New, Assigned, Contacted, Interview scheduled, Interviewed, then Accepted / Waitlist / Rejected / Withdrawn | Maps one to one onto the new pipeline (section 5.2), which makes importing the current cycle simple. |
| Tracker fields per applicant | interview owner (sometimes two people), department interviewed for, contacted by, contacted on, interview date, interview done, most likely department, decision, final department, decision sent, notes | All become structured fields or are derived from the activity log. |
| Tracker automation | "Not contacted after 7 days" highlight, duplicate check by email and name, "top interest" from the ratings, overview counts by stage, department and interview owner | All become built-in computed properties and the Overview page. |
| State on 12 Dec 2026 | 21 accepted, 5 rejected, 4 withdrawn, 18 still pending; 32 of 48 have not been told the decision; 5 still in "New" | The two biggest gains are (a) no applicant waits without a response and (b) decision emails go out with one click. |
| No written screening stage | Applicants go straight from "New" to an interview owner | The new process adds an optional, scored screening step before interviews (section 9). |

## 2. Goals and non-goals

**Goals**

- Applicants apply on `tum-blockchain.com/membership`; answers land directly in our Supabase database.
- One source of truth for cycle dates. The President/VP set them on the platform, and the website
  (pop-up, membership page, Apply buttons, countdown) follows automatically.
- A board-only `/recruiting` workspace with Notion-style tables and boards: customizable columns,
  filters, sorting, grouping, saved views and a side panel to read an application.
- Fair, structured screening: rubric with anchored scores, independent reviews, optional blind
  fields, conflict-of-interest recusal, visible disagreement.
- One-click actions (invite to interview, accept, waitlist, reject) that send templated emails
  **from recruiting@** with the acting board member's booking link.
- Automatic follow-ups to unresponsive applicants and "days waiting" indicators for the board.
- GDPR-compliant retention and deletion.

**Non-goals (for now)**

- A general form builder for every club form (only the recruiting form is configurable).
- Replacing Google Calendar with our own scheduling system (we use each board member's existing
  booking page; section 10.5).
- Automated accept/reject decisions or AI scoring. The platform flags facts; people decide.

**How we know it works** (shown on the Overview page, section 8.5)

- Median time from application to first contact under 7 days; no active applicant waits over 7 days
  without a message.
- 100% of applicants receive a decision email by the cycle's decision date.
- Every application has its required screening reviews before the screening deadline.

## 3. Industry baseline and open-source references

Recruiting software is a mature category. We copy its proven patterns instead of inventing our own:

| Pattern | Where it comes from | How we use it |
| --- | --- | --- |
| **Stage plus outcome model**: an application has a current stage and, separately, an outcome (active, rejected, withdrawn, hired) with a reason | Greenhouse, Lever, Ashby, Odoo Recruitment | Section 5.2. Lets us report "rejected at screening" vs "rejected after interview". |
| **Structured scorecards** with defined attributes and anchored rating scales, plus an overall recommendation (Strong No / No / Yes / Strong Yes) | Greenhouse "scorecards", Frappe HR "Interview Feedback" | Screening and interview scorecards (section 9). Structured interviews with fixed criteria are the best-supported predictor in personnel-selection research (Schmidt and Hunter 1998; Sackett et al. 2022). |
| **Independent feedback**: you cannot see colleagues' scores until you submit your own | Greenhouse | Avoids anchoring on the first reviewer's opinion. |
| **Blind review** of identifying fields | Common practice since the "blind audition" research (Goldin and Rouse 2000) | Per-cycle setting for which fields are hidden during screening. |
| **Rejection reasons taxonomy** | Greenhouse, Odoo ("refuse reasons") | Required reason on reject, used for analytics and better applicant communication. |
| **Activity timeline / chatter** per record | Odoo, Twenty CRM | Every change, email and note on one timeline per application. |
| **"Ball in court" / needs-action** indicators | Ashby, Front | "Waiting on applicant for 5 days" vs "Waiting on us for 3 days". |
| **Scheduled sends with undo** and batched rejections | Ashby, Greenhouse, Gmail | One click queues the email with an undo window; rejections can wait until the cycle's decision date. |
| **Transactional outbox** | Standard distributed-systems pattern | State change and queued email are written in the same database transaction, so we never change a stage without an email being queued (or the reverse). |
| **Notion/Airtable-style views**: table and kanban views of the same records, saved filters, sorts, group-by, column visibility and order, record side panel | Notion, Airtable, **Twenty CRM** (open source), NocoDB, Baserow | The recruiting workspace (section 8). Built with **TanStack Table** (headless, MIT) on our shadcn `Table`. |
| **Booking links** instead of email ping-pong | Cal.com (open source), Google Calendar appointment schedules, Calendly | Each board member's existing booking page is inserted into invites (section 10.5). |

**Build or adopt?** We looked at running an open-source ATS (OpenCATS, Odoo Recruitment,
Frappe HR) next to the platform. We recommend building on the platform and borrowing their data
models instead, because:

- Board identity, roles and permissions already live in Supabase (`members_main`, `admin_assignments`);
  a second system would need its own accounts and its own access reviews.
- Accepted applicants should become platform members without a data transfer between systems.
- The website already reads from the same Supabase project.
- Volume is about 50 applications a semester. Most of a full ATS (job boards, agency portals,
  offer letters, multi-company tenancy) would be unused weight we would have to host and secure.

## 4. Target architecture

```mermaid
flowchart LR
  subgraph Website["tum-blockchain.com (website repo)"]
    W1["/membership + pop-up + Apply buttons"]
    W2["/membership/apply form"]
  end

  subgraph Platform["plattform.tum-blockchain.com (this repo)"]
    P1["Public API /api/public/recruiting/*<br/>cycle status, form, CV upload URL, submit"]
    P2["Board API /api/recruiting/*<br/>guarded by recruiting permission"]
    P3["/recruiting workspace<br/>views, side panel, review queue, overview, settings"]
    P4["Workers /api/cron/recruiting/*<br/>outbox, inbound sync, follow-ups, nudges, retention"]
  end

  subgraph Supabase["Supabase (Postgres + Storage)"]
    D1[("recruiting_* tables<br/>one set, keyed by cycle_id")]
    D2[("private bucket recruiting-cvs")]
    D3[("view recruiting_public_cycle")]
  end

  subgraph Google["Google Workspace"]
    G1["recruiting@ mailbox (Gmail API)"]
    G2["Board members' booking pages"]
  end

  W1 -- "reads status and dates (cached 60 s + on-demand revalidate)" --> P1
  W2 -- "submit (Turnstile verified)" --> P1
  W2 -- "CV upload via signed URL" --> D2
  P1 --> D1
  P1 --> D3
  P3 <--> P2 <--> D1
  P2 -- "transition + enqueue email (one transaction)" --> D1
  P4 -- "send queued emails as recruiting@" --> G1
  P4 -- "read replies, match by thread" --> G1
  P4 --> D1
  P2 -- "cycle changed: revalidate" --> W1
  G1 -. "invite contains booking link" .-> G2
```

Principles (consistent with `AGENTS.md`):

- **All recruiting table access goes through guarded server routes** using the service role,
  like the Yearbook (`lib/server/yearbook.ts`). RLS denies direct client access; the only
  anon-readable object is the `recruiting_public_cycle` view.
- **The database enforces the rules** (security-definer RPCs for transitions, locking, audit),
  and the UI reflects them. Stale UI can never bypass a check.
- **Pure domain logic** (pipeline transitions, scoring, assignment, template rendering) lives in
  `lib/recruiting/*` with no I/O, so it is unit-testable and shareable between epochs.
- **No real applicant data in the repository**, not even in tests. Tests use a synthetic fixture
  generator (E0).

## 5. Domain model

### 5.1 Cycle lifecycle

A **cycle** is one intake (e.g. "Summer semester 2027"). Its phase is computed from its dates, so
the website and platform never disagree and nobody has to flip a switch at midnight:

```
draft ──► scheduled ──► open ──► screening ──► interviews ──► deciding ──► closed ──► archived
          (published,   opens_at  closes_at    screening_    interviews_   decisions_  retention
           opens_at in             passed      due_at        due_at        due_at      purge done
           the future)                         passed        passed        passed
```

- Dates: `opens_at`, `closes_at` (last date to apply), `screening_due_at`, `interviews_due_at`,
  `decisions_due_at`, plus optional event dates such as the onboarding weekend. President and VP
  set and change them.
- Screening starts with the first application (it does not wait for `closes_at`); the phase only
  tells the board which deadline is next.
- Extending `closes_at` immediately updates the website (section 7.4).
- Only one cycle can be `open` at a time (question B4).

### 5.2 Application pipeline

`stage` (where the application is) and `outcome` (how it ended) are separate fields:

| `stage` (ordered) | Meaning | Old tracker stage |
| --- | --- | --- |
| `new` | Submitted, no reviewer has opened it | New |
| `screening` | Screening reviews in progress | Assigned |
| `shortlisted` | Passed screening, interview not yet offered | (new) |
| `interview_invited` | Invite sent with booking link | Contacted |
| `interview_scheduled` | Interview date known | Interview scheduled |
| `interviewed` | Interview scorecard(s) submitted | Interviewed |
| `decision` | Awaiting final decision | (Decision = Pending) |

| `outcome` | Meaning |
| --- | --- |
| `null` | Active |
| `accepted` | Offer sent (with final department) |
| `joined` | Applicant confirmed and was added to `members_main` (E9) |
| `waitlisted` | Hold; may be accepted later this cycle or moved to the talent pool |
| `rejected` | With `rejection_reason` and `rejected_at_stage` |
| `withdrawn` | Applicant withdrew |

The kanban board and the "Status" column show `outcome ?? stage`, which reproduces the
spreadsheet's colour-coded stage column.

Allowed transitions are defined once in `lib/recruiting/pipeline.ts` (pure function, used by the UI
to enable buttons) and enforced again in the `recruiting_transition` RPC.

### 5.3 Roles and permissions

| Capability | Board Member | Delegated `recruiting` scope (e.g. a non-board interviewer) | President / VP |
| --- | --- | --- | --- |
| See `/recruiting`, read applications, write notes | yes | yes (question A1: all or only assigned?) | yes |
| Submit screening and interview scorecards | yes | yes | yes |
| One-click actions (invite, reject, waitlist, accept) | yes | invite only (default) | yes |
| Reverse a decision, reopen a rejected application | no | no | yes |
| Create and edit cycles, dates, capacities, rubric, templates, form | no | no | yes |
| Grant the `recruiting` scope | via `/admin-access` (board only, existing mechanism) | no | yes |

Implementation: add `recruiting` to the scopes in `admin_assignments` and a
`check_email_can_manage_recruiting(email)` function, following `docs/architecture/admin-access.md`.
"President / VP" is derived from `members_main.Department` (those are standalone values there).
Board-tool visibility must respect Normal Member View through the existing effective-permission
predicate in `lib/member-permissions.ts`.

## 6. Data model

### 6.1 One set of tables, keyed by cycle (instead of one table per semester)

You asked for every semester in a separate table. We recommend **one set of tables with a
`cycle_id` column** and explain why in question B3. In short: with per-semester tables every
function, policy, index, generated type and API route would have to be copied each semester, and
anything that spans semesters (a person applying twice, year-over-year analytics, retention jobs)
turns into hand-written `UNION`s. Separation is still achieved where it matters:

- Every query and every saved view is scoped to one cycle; the cycle switcher is at the top of the page.
- Storage paths are `recruiting-cvs/<cycle_slug>/<application_id>/...`.
- Retention and export run per cycle.
- If physical separation is still wanted, Postgres **list partitioning by `cycle_id`** gives one
  physical table per semester behind one logical table, with no application changes. We do not
  think it is needed at 50 rows per semester.

### 6.2 Tables (all in `public`, prefixed `recruiting_`)

| Table | Purpose and key columns |
| --- | --- |
| `recruiting_cycles` | `id`, `slug` (`sose-2027`), `name`, `intake_label`, `next_intake_label`, `opens_at`, `closes_at`, `screening_due_at`, `interviews_due_at`, `decisions_due_at`, `events jsonb` (e.g. onboarding weekend), `settings jsonb` (reviews per application, blind fields, follow-up rules, SLA days, min hours, send windows), `published_at`, `created_by`. |
| `recruiting_forms` | `cycle_id`, `version`, `definition jsonb` (section 7.3), `locked_at` (set at first submission; afterwards only additive changes). |
| `recruiting_cycle_departments` | `cycle_id`, `department` (name from `cms_departments`), `capacity_target`, `lead_member_ids`, `accepting` bool. |
| `recruiting_applicants` | One row per person across cycles: `id`, `email_normalized` (unique), `created_at`. Enables "applied before" and deletion of a person in one step. |
| `recruiting_applications` | `id`, `cycle_id`, `applicant_id`, `form_version`, `submitted_at`, `source` (`website`, `import`, `manual`), `stage`, `stage_entered_at`, `outcome`, `outcome_at`, `rejection_reason`, `rejected_at_stage`, `owner_member_ids int[]`, `interview_department`, `likely_department`, `final_department`. Typed core answers used for filtering: `full_name`, `email`, `linkedin_url`, `github_url`, `in_munich`, `university`, `university_other`, `subject`, `degree`, `semester`, `is_exchange`, `hours_per_week`, `hackathon_before`, `onboarding_available`, `privacy_consent_at`, `consent_text_version`, `talent_pool_consent`. Everything else in `answers jsonb` keyed by stable question keys. `cv_path`. Communication tracking: `last_outbound_at`, `last_inbound_at`, `next_follow_up_at`, `follow_up_count`. `duplicate_of` for flagged duplicates. |
| `recruiting_department_ratings` | `application_id`, `department`, `rating` 0 to 5. Separate rows so we can filter "IT & Development ≥ 4" and aggregate per department. |
| `recruiting_rubrics` | `cycle_id`, `kind` (`screening`, `interview`), `criteria jsonb` (`key`, `label`, `guidance`, anchors for each score, `weight`), optional per-department interview questions. |
| `recruiting_review_assignments` | `application_id`, `reviewer_member_id`, `kind`, `assigned_at`, `due_at`, `state` (`pending`, `submitted`, `recused`, `reassigned`). |
| `recruiting_reviews` | `application_id`, `reviewer_member_id`, `kind`, `scores jsonb`, `recommendation` (`strong_no`, `no`, `yes`, `strong_yes`), `department_fit` (department suggestion), `comment`, `conflict_of_interest`, `submitted_at`. Unique on (application, reviewer, kind). |
| `recruiting_interviews` | `application_id`, `interviewer_member_ids`, `department`, `booking_url_used`, `scheduled_at`, `location_or_link`, `state` (`invited`, `scheduled`, `done`, `no_show`, `cancelled`), `completed_at`. |
| `recruiting_messages` | Outbox and inbox in one table: `application_id`, `direction` (`out`, `in`), `template_key`, `subject`, `body_html`, `body_text`, `triggered_by_member_id`, `from_address`, `reply_to`, `state` (`queued`, `scheduled`, `sending`, `sent`, `failed`, `cancelled`, `received`), `send_after`, `sent_at`, `received_at`, `gmail_message_id`, `gmail_thread_id`, `attempts`, `last_error`. |
| `recruiting_email_templates` | `cycle_id` (null = default), `key` (`application_received`, `interview_invite`, `follow_up_1`, `follow_up_2`, `accept`, `waitlist`, `reject_after_screening`, `reject_after_interview`, ...), `subject`, `body` (with variables), `updated_by`. |
| `recruiting_notes` | `application_id`, `author_member_id`, `body`, `mentions int[]`, `created_at`. |
| `recruiting_events` | Append-only activity log: `application_id`, `actor_member_id` (null for system), `type`, `payload jsonb`, `created_at`. Source for the timeline, "time in stage" analytics and audit. |
| `recruiting_saved_views` | `owner_member_id`, `cycle_id` (null = all cycles), `name`, `shared` bool, `position`, `config jsonb` (view type, visible columns and order, widths, sorts, filter tree, group-by, density). |
| `recruiting_interviewer_profiles` | `member_id`, `booking_url`, `booking_url_checked_at`, `max_interviews_per_week`, `departments`, `signature_name`. |
| `member_notifications` | Generic, reusable by other features: `member_id`, `type`, `title`, `href`, `payload`, `read_at`, `created_at`. |

Storage: private bucket **`recruiting-cvs`**, PDF only, size limit (question C3), served only
through short-lived signed URLs from a guarded route, never as public URLs.

Views and functions:

- `recruiting_public_cycle` (anon-readable): the current or next cycle's public fields only
  (labels, dates, computed phase, public form definition). Nothing about applications.
- `recruiting_transition(application_id, action, payload, expected_updated_at)`: security-definer
  RPC. Locks the row, checks permission and the transition table, writes the new state, an event,
  and any queued message, all in one transaction. `expected_updated_at` prevents two board
  members from acting on the same application at once (optimistic concurrency).
- `recruiting_submit_application(...)`: called by the public API with the service role; creates
  applicant, application, ratings, the `application_received` message and the `submitted` event
  atomically; enforces the cycle window and one active application per email per cycle.

## 7. Public intake and website sync

### 7.1 Public API (platform)

| Endpoint | Purpose |
| --- | --- |
| `GET /api/public/recruiting/cycle` | Current/next cycle: labels, dates, phase, and (while open) the public form definition. `Cache-Control: s-maxage=60, stale-while-revalidate=600`. |
| `POST /api/public/recruiting/cv-upload` | Validates declared type and size, returns a one-time Supabase signed upload URL and an upload token. |
| `POST /api/public/recruiting/applications` | Verifies Cloudflare Turnstile, honeypot and rate limit (per IP and per email), validates answers against the cycle's form definition, checks the uploaded CV (real PDF bytes, size), calls `recruiting_submit_application`. Accepts an `Idempotency-Key` so a double click never creates two applications. |

CORS allows only `https://www.tum-blockchain.com`, `https://tum-blockchain.com` and the website's
preview domains.

### 7.2 Website changes (website repo)

- `src/service/recruiting.ts`: fetches `/api/public/recruiting/cycle` on the server with
  `next: { revalidate: 60, tags: ['recruiting'] }`. The hard-coded `recruiting` object in
  `src/content/site.ts` becomes a fallback used only if the platform is unreachable.
- `src/app/layout.tsx` (pop-up), `src/app/membership/ApplicationStatus.tsx` (Apply button or
  "applications closed" text) and the FAQ read the live data.
- The countdown and the open/closed switch are computed in the browser from `opens_at`/`closes_at`,
  so the site flips at the exact minute even between revalidations. The platform still rejects
  late submissions server-side.
- New route `/membership/apply`: renders the form from the definition (section 7.3), multi-step
  with a progress bar, keeps a draft in `localStorage`, mobile-first, accessible, styled with the
  website's existing components. Shows a confirmation page with a reference number.
- New route `POST /api/revalidate` (secret-protected) that calls `revalidateTag('recruiting')`.
  The platform calls it whenever a cycle's dates or labels change, so updates appear within seconds.

### 7.3 Form definition

Stored per cycle in `recruiting_forms.definition` and copied from the previous cycle when a new
cycle is created. Supported field types: `short_text`, `long_text` (with character limit and
counter), `email`, `url`, `number` (min/max/step), `select`, `radio`, `checkbox`, `boolean`,
`autocomplete` (universities, subjects), `department_ratings` (0 to 5 per department, with each
department's description from `cms_departments`), `file` (CV), `consent`. Fields can be required,
conditional (e.g. "Motivation" only when "In Munich next semester = No"), and mapped to a typed
column (`maps_to: "hours_per_week"`).

Default template = the WiSe 26/27 Tally questions, with these fixes:

- Semester: select (1 to 12+, "exchange student", "graduating this semester") instead of free text.
- Hours per week: number 1 to 40.
- Subject: autocomplete over a list plus "other", to avoid typo variants.
- University: reuse `lib/universities.ts` and `UniversityAutocomplete`.
- Onboarding weekend dates come from the cycle's `events`, not from the question text.
- The consent checkbox links to the current privacy notice and stores its version.

## 8. Recruiting workspace (`/recruiting`)

### 8.1 Navigation

New sidebar entry **Recruiting** in the Administration group (visible with the `recruiting`
permission), routes under the shared `(dashboard)` group:

| Route | Content |
| --- | --- |
| `/recruiting` | Applications for the selected cycle in the active saved view. |
| `/recruiting?view=<id>&app=<id>` | Same, with the side panel open (shareable link). |
| `/recruiting/review` | "My queue": applications waiting for my scorecard, oldest first, keyboard driven. |
| `/recruiting/overview` | Funnel and workload numbers (replaces the spreadsheet's Overview tab). |
| `/recruiting/settings` | President/VP: cycles, dates, departments and capacities, rubric, templates, form. |
| `/profile` (existing) | New "Interviewer" section for the booking link. |

### 8.2 Views (Notion-style)

- **View types**: Table and Board (kanban grouped by status). Later: Calendar (interviews).
- **Properties** (columns), all available for show/hide, reorder, resize, sort, filter and group-by:
  name, email, status, stage age, owner(s), screening progress (`1/2 reviews`), average score,
  score spread, recommendation tally, top department interest, each department rating, interview
  department, likely/final department, interview date, university, subject, degree, semester,
  hours, in Munich, onboarding available, hackathon, applied before, duplicate flag, days since
  applied, last contact, **waiting on** (applicant/board) and **days waiting**, follow-ups sent,
  next follow-up, tags.
- **Filters**: filter builder with AND/OR groups and type-aware operators (is, is not, contains,
  ≥, ≤, before, after, is empty, is me), like Notion and Twenty. Quick filters as chips:
  "Assigned to me", "Needs my review", "Waiting on us > 7 days", "Department = X".
- **Saved views**: personal or shared with the board; ordered as tabs above the table. Default
  shared views: *All*, *Needs review*, *To invite*, *Interviews this week*, *Waiting on us*,
  *Decisions pending*, one per department.
- **Board view**: drag a card to another column = the same transition as the button (with the same
  confirmation and email preview); illegal moves are refused.
- **Side panel** (Notion "peek"): answers, CV viewer (signed URL), department ratings chart,
  scorecards (hidden until you submit yours), interview(s), email thread, notes with @mentions,
  activity timeline, and the action bar. `j`/`k` move between applications, `Esc` closes.
- **Bulk actions**: assign reviewers, add tag, export CSV (President/VP only), send rejection to
  selected (with a preview of every email).
- View state is kept in the URL so a filter can be shared as a link; saving makes it permanent.
- Data loading: one request returns all applications of the cycle as a light projection (about 50
  rows); sorting, filtering and grouping run client-side in TanStack Table. Long answers and CVs
  load only in the side panel. SWR refreshes every 30 seconds and on focus, so new applications
  appear without a reload (Supabase Realtime can replace polling later).

### 8.3 Action bar (one click)

| Button | Effect |
| --- | --- |
| **Shortlist** | `screening → shortlisted`; no email. |
| **Invite to interview** | Requires the actor's booking link. Claims ownership, sets interview department, queues `interview_invite` with the actor's booking link, sets the first follow-up date. |
| **Mark scheduled** | Date picker; sets `interview_scheduled` (automatic detection is a later option, section 10.5). |
| **Accept** | Department picker (prefilled with the likely department, shows remaining capacity); queues `accept`. |
| **Waitlist** | Queues `waitlist` (or no email, per cycle setting). |
| **Reject** | Reason chip (required) and stage-appropriate template; queued for the cycle's rejection send window. |
| **Withdrawn** | Records withdrawal; no email. |

Every button shows the rendered email in a compact preview with "Send" as the default focus, so
it is still one click. After sending, a toast offers **Undo** for the undo window (default 5
minutes; question D5). The email is only handed to Gmail after the window ends.

### 8.4 Indicators the board sees everywhere

- **Waiting on**: `applicant` when our last outbound message is newer than their last reply and the
  stage expects their action; otherwise `board`.
- **Days waiting**: days since the last message in the other direction. Green under 3 days, amber 3
  to 6, red 7 or more (thresholds are cycle settings; 7 matches today's spreadsheet rule).
- **Suggestion** when the applicant has not answered after the final follow-up: "No response for N
  days after 2 follow-ups. Consider moving to the next candidate."

### 8.5 Overview page

Rebuilds the spreadsheet Overview with live data: key numbers, funnel by stage with conversion
rates, per department (average interest, rated 4 or 5, top choice, interviewed for, likely,
accepted vs capacity), per board member (assigned, reviews due, interviews open, accepted),
SLA breaches, time in stage, decision emails pending, onboarding availability, duplicates.

## 9. Screening for fairness, compatibility and feasibility

**Fairness**

1. **Structured rubric** with 1 to 4 anchored scores (no neutral middle). Default screening
   criteria from the current questions: *Motivation and commitment*, *Connection to blockchain*,
   *Proof of work* (projects, hackathons, GitHub, CV), *Initiative and what makes them stand out*,
   *Department fit*. Each score has written anchors ("4 = shipped something non-trivial and can
   explain their role"). The President/VP edit the rubric per cycle.
2. **Assigned, independent reviews**: each application gets N reviewers (default 2) chosen
   automatically: balanced workload, at least one reviewer from a department the applicant rated
   4 or 5, random tie-breaking, never the same pair on everything. Colleagues' scores stay hidden
   until you submit yours.
3. **Conflict of interest**: "I know this person" recuses the reviewer and reassigns automatically.
4. **Blind fields** (per cycle): e.g. hide name, email, LinkedIn, GitHub and CV during screening;
   shown after the reviewer submits. The CV is the hardest to anonymize (question A6).
5. **Randomized queue order** per reviewer, so the same applicants are not always read first or last.
6. **Disagreement is visible**: score spread over a threshold puts the application into a
   "Discuss" view for the calibration meeting.
7. **Reason required** for every rejection; every action is in the activity log.

**Compatibility (department fit)**

- Department ratings are shown as a small bar chart and as filterable columns.
- Each cycle department has a capacity target. The Overview shows demand (rated 4 or 5),
  shortlisted, interviewed and accepted against capacity, so leads see where the competition is.
- Department leads get a shared view "Rated our department 4 or 5" and can claim applicants for
  their interviews (today's "who took who").
- Later (E8): a suggested assignment that maximizes applicant preference times department fit under
  the capacity limits, shown as a suggestion only.

**Feasibility flags** (computed, shown as badges, never an automatic rejection unless you decide
otherwise in question A11): not in Munich next semester, hours below the cycle minimum, not available
for onboarding, graduating this semester, exchange student, applied before (with that cycle's
outcome), possible duplicate.

## 10. Communication engine

### 10.1 Sending as recruiting@

Recommended: a **Gmail API OAuth refresh token for the recruiting@ mailbox only**, created once by
a Workspace admin and stored encrypted (Vercel environment variable or Supabase Vault). This gives
us send, sent-folder copies and reply threading without domain-wide delegation, which would let
the key impersonate any account in the domain. Alternatives are discussed in question D2.

- Emails are sent as `recruiting@tum-blockchain.com` with the acting board member's name in the
  signature ("Ada Lovelace, Head of Research, TUM Blockchain Club") and their booking link.
- Reply-To is recruiting@ (question D3: also CC the board member?).
- MIME is built in `lib/server/recruiting/mail/mime.ts`; Gmail is called with `fetch`, like
  `lib/email-signature/gmail.ts` (no `googleapis` dependency).
- Each sent message stores `gmail_message_id` and `gmail_thread_id`; follow-ups are sent in the
  same thread.
- Mailgun (already configured) stays as the fallback and for internal board digests.

### 10.2 Templates

Per-cycle templates with variables: `{{first_name}}`, `{{cycle_name}}`, `{{department}}`,
`{{sender_name}}`, `{{sender_role}}`, `{{booking_link}}`, `{{interviews_due_date}}`,
`{{onboarding_dates}}`, `{{status_link}}`. Variables are HTML-escaped. Unknown or empty variables
block sending (e.g. no booking link means "Invite" is disabled with a hint to add one).

### 10.3 Outbox and undo

`recruiting_transition` writes the message as `scheduled` with `send_after = now + undo window`
(or the cycle's rejection send time). The worker claims due messages with `FOR UPDATE SKIP LOCKED`,
sends them, and records the result with retries and backoff. Undo is a `scheduled → cancelled`
transition that also reverts the stage change.

### 10.4 Replies and follow-ups

- **Inbound sync**: the worker reads new messages in recruiting@ through the Gmail history API
  every few minutes, matches them to applications by thread ID (then by sender address), stores
  them as `direction = in`, and updates `last_inbound_at`. The board sees the thread in the side
  panel. (Question D4: do board members reply from the platform or from Gmail?)
- **Follow-up rules** (cycle settings, defaults): after an interview invite with no reply or
  booking, follow-up 1 after 4 days, follow-up 2 after 4 more days, then mark "unresponsive" and
  notify the owner. Same pattern for an acceptance that is not confirmed. Follow-ups stop the
  moment a reply arrives or the stage changes.
- **Board nudges** (in-platform notifications, optional daily digest): new application in my
  department, review assigned or due tomorrow, applicant replied, applicant waiting on us for 7
  days or more, screening deadline in 48 hours.

### 10.5 Booking links ("the board member's calendar link")

Google Calendar appointment schedules have no API to list or create booking pages, so the
dependable approach is:

1. Each interviewer saves their booking link once in their profile (validated against the Google
   appointment-schedule URL formats, or Cal.com/Calendly if allowed).
2. The dashboard loads it with the member's data (before the recruiting page opens), so every
   action button is ready; "Invite" is disabled with a prompt if it is missing.
3. Interview dates are recorded with "Mark scheduled". **Optional later**: read each interviewer's
   calendar (Calendar API, read-only) to detect bookings by the applicant's email automatically.
   That requires extra Google consent per board member or domain-wide delegation (question D6).

## 11. Background jobs

One authenticated route, `/api/cron/recruiting/[job]`, protected by `CRON_SECRET`:

| Job | Frequency | Work |
| --- | --- | --- |
| `outbox` | every 1 to 5 min | Send due messages, retry failures. |
| `inbound` | every 5 min | Gmail history sync, match replies. |
| `follow-ups` | hourly | Queue follow-ups, mark unresponsive. |
| `nudges` | hourly, digest daily | Board notifications and SLA breaches. |
| `retention` | daily | Delete or anonymize per the retention policy (section 12). |

Vercel cron on the Hobby plan runs at most once a day, so the frequent jobs need either Vercel Pro
or **Supabase `pg_cron` + `pg_net`** calling the route (question G1). The undo window and send
windows only need minute precision.

## 12. Privacy and compliance (GDPR)

- **Legal basis and notice**: the website privacy policy (currently a Google Drive PDF linked from
  `LINKS.privacyPolicy`) needs a recruiting section: what we store, why, who sees it, how long,
  and the processors (Supabase, Vercel, Google, Cloudflare Turnstile). The consent checkbox stores
  the version accepted.
- **Retention** (default, question F1): rejected and withdrawn applications deleted 6 months after
  `decisions_due_at` unless the applicant opted into the talent pool (then 12 months); accepted
  applicants' data moves to the member profile and the application is reduced to the minimum.
  Aggregates stay for statistics.
- **Access**: board plus delegates only; every CV view and export is logged as an event.
- **Data subject requests**: President/VP can export or delete everything about one applicant
  (all cycles) in one action.
- **Data location**: confirm the Supabase project region is in the EU (question G2).
- **No real applicant data** in git, fixtures, screenshots or logs. The importer reads files from
  a local path at run time and never writes them into the repository.

## 13. Epochs

Each epoch has an owner area of files, a contract it consumes or provides, and acceptance
criteria. Rules for working in parallel are in section 14.

### E0: Foundations and contracts (must finish first)

- **Scope**: SQL migration `supabase/recruiting.sql` (all tables in 6.2, enums, indexes, RLS deny
  policies, `recruiting_public_cycle`, `recruiting_transition`, `recruiting_submit_application`,
  `check_email_can_manage_recruiting`, `recruiting` admin scope, storage bucket and policies).
  Pure domain modules: `lib/recruiting/types.ts`, `pipeline.ts` (stages, outcomes, transition
  table, `canTransition`), `formDefinition.ts` (types and the default template), `validate.ts`
  (answer validation against a definition, shared by API and tests), `permissions.ts`.
  `lib/types/database.types.ts` additions. API contract document `docs/recruiting/contracts.md`
  (request/response shapes for every endpoint in E1, E3 to E7). Synthetic fixture generator
  `tests/fixtures/recruiting.mjs` (realistic but fake applicants). `docs/database/schema.md`
  section. Local Postgres test harness for the RPCs, following `tests/attendance-database.mjs`.
- **Provides**: schema, types, contracts and fixtures that every other epoch builds on.
- **Done when**: migration applies twice on an empty database without error; RPC tests cover
  every allowed and forbidden transition, permission checks and concurrent actions;
  `pnpm lint`, `pnpm exec tsc --noEmit`, `pnpm test` pass.
- **Blocked by questions**: A1, A2, A3, B3, C1.

### E1: Public intake API (platform)

- **Depends on**: E0.
- **Scope**: `app/api/public/recruiting/**`, `lib/server/recruiting/intake.ts`,
  `lib/server/turnstile.ts`, rate limiting, CV validation (PDF magic bytes, size, page count),
  CORS, idempotency, `application_received` message enqueue.
- **Done when**: Node tests cover validation, closed cycle, late submission, duplicate email,
  idempotent retry, oversized/non-PDF CV, missing Turnstile; a submission made with curl appears in
  the database with ratings and a queued confirmation.
- **Blocked by questions**: C2, C3, C5.

### E2: Website integration (website repo)

- **Depends on**: E1 contract (can start with a mock server from `contracts.md`; needs E1 on a
  preview deployment for end-to-end testing).
- **Scope**: `src/service/recruiting.ts`, `src/app/membership/apply/**`,
  `src/components/application_form/**`, `src/app/layout.tsx`, `ApplicationStatus.tsx`, FAQ text,
  `src/content/site.ts` fallback, `src/app/api/revalidate/route.ts`, Turnstile widget,
  `docs/recruiting-integration.md` in the website repo.
- **Done when**: every field type renders and validates; draft survives a reload; pop-up, Apply
  buttons and countdown follow the platform dates (including an extension made on the platform);
  the site still builds and shows a sensible closed state if the platform is down; Lighthouse
  accessibility score of at least 95 on `/membership/apply`.
- **Blocked by questions**: C4, C6, E1, E2, E3.

### E3: Workspace shell and Notion-style views (platform UI)

- **Depends on**: E0. Builds against fixtures until E1 produces real rows.
- **Scope**: sidebar entry, `routes.ts` and `DashboardTab` changes, `app/(dashboard)/recruiting/**`,
  `app/dashboard/tabs/recruiting/{views,table,board,panel}/**`, read API
  `app/api/recruiting/applications` and `.../[id]`, saved-views API, CV signed-URL route,
  notes API, `lib/server/recruiting/queries.ts`. Adds `@tanstack/react-table` and `@dnd-kit/core`.
- **Provides**: side-panel *slots* (`ScorecardSlot`, `ActionBarSlot`, `ThreadSlot`) so E4, E5 and
  E7 plug in without editing E3's files.
- **Done when**: all properties in 8.2 can be shown/hidden, ordered, resized, sorted, filtered
  (AND/OR) and grouped; views save personally and shared; board and table views of the same view
  agree; URL round-trips view state; keyboard navigation works; a Playwright test covers it with
  fixtures; Normal Member View hides the entry.
- **Blocked by questions**: A1.

### E4: Screening and scorecards

- **Depends on**: E0. Integrates into E3 through `ScorecardSlot`.
- **Scope**: `lib/recruiting/assignment.ts` (reviewer assignment: workload, department, conflicts,
  randomness), `lib/recruiting/scoring.ts` (averages, weighted scores, spread, recommendation tally),
  `app/api/recruiting/reviews/**`, `app/api/recruiting/assignments/**`,
  `app/dashboard/tabs/recruiting/screening/**` (scorecard form, "My queue" page, blind rendering,
  hidden-until-submitted logic, Discuss view).
- **Done when**: unit tests for assignment fairness (no reviewer over their share by more than one,
  conflicts respected, department coverage) and scoring; blind fields never reach the browser
  before submission (checked in the API response, not just the UI).
- **Blocked by questions**: A3, A4, A5, A6.

### E5: Communication engine

- **Depends on**: E0 (consumes the outbox rows that `recruiting_transition` writes).
- **Scope**: `lib/server/recruiting/mail/**` (Google token refresh, Gmail send, MIME, template
  rendering, inbound history sync, thread matching), `app/api/cron/recruiting/[job]`, follow-up
  and nudge jobs, `recruiting_interviewer_profiles` API and the profile "Interviewer" section,
  `member_notifications` API and the bell in the dashboard header, default email templates.
- **Done when**: a fake Gmail server in tests receives correctly threaded MIME; undo cancels before
  send; retries back off; inbound replies update `last_inbound_at`; follow-ups stop on reply;
  no email is ever sent twice (idempotent claim); templates escape variables.
- **Blocked by questions**: D1 to D5, D7, G1.

### E6: Cycle administration (President/VP)

- **Depends on**: E0. Its revalidation call is consumed by E2.
- **Scope**: `app/(dashboard)/recruiting/settings/**`, `app/api/recruiting/cycles/**`, editors for
  dates, departments and capacities, rubric, templates (with live preview), form (field list editor
  over the definition: labels, help text, required, options, order; no arbitrary code), "copy from
  previous cycle", publish, website revalidation call.
- **Done when**: a full cycle can be created from the previous one in under five minutes;
  editing a locked form only allows additive changes; changing `closes_at` updates the website
  within a minute; only President/VP can save.
- **Blocked by questions**: B1, B2, B4, C1.

### E7: Pipeline actions and interviews

- **Depends on**: E3 (slots), E4 (interview scorecard component), E5 (outbox and templates).
- **Scope**: action bar and email preview, undo toast, board drag-and-drop transitions, reason and
  department pickers with capacity, interview records and interview scorecards, "Mark scheduled",
  waiting-on and days-waiting indicators, bulk actions, concurrency conflict handling.
- **Done when**: every transition in 5.2 is reachable from the UI and blocked when invalid; two
  board members acting at once produce one success and one clear "someone else just updated this"
  message; Playwright covers invite, undo, reject with reason, accept with department.
- **Blocked by questions**: A2, A7 to A10, D5.

### E8: Overview, analytics and notifications

- **Depends on**: E0 (builds on fixtures), finishes after E4 and E7 provide real events.
- **Scope**: `/recruiting/overview` (section 8.5), time-in-stage from `recruiting_events`, optional
  daily digest email, optional department assignment suggestion, optional aggregate fairness
  report (acceptance rate by degree, university group, semester).
- **Done when**: numbers match a hand-computed fixture; page loads under the performance budget
  in `pnpm bench:pages:browser`.
- **Blocked by questions**: A12, D7, F4.

### E9: Migration, onboarding handoff, compliance and rollout

- **Depends on**: E0 for the importer; everything else for rollout.
- **Scope**: `scripts/import-recruiting-tally.mjs` (Tally CSV plus tracker XLSX into a cycle,
  reading files from a path given at run time; downloads CVs while the Tally links still work),
  retention job, applicant export/delete, accepted → `members_main` provisioning (and optionally a
  Workspace account), privacy-policy text for Legal & Finance, `docs/architecture/recruiting.md`,
  production E2E plan, feature flag, rollout checklist.
- **Done when**: WiSe 26/27 imports into a staging database with stages and owners matching the
  spreadsheet; retention job dry-run lists exactly the expected rows; a full rehearsal cycle runs
  on staging with board members before the SoSe 2027 opening.
- **Blocked by questions**: A9, F1 to F3, G3, G4.

## 14. Dependency graph and multi-agent working agreement

```mermaid
flowchart TD
  E0["E0 Foundations and contracts"]
  E1["E1 Public intake API"]
  E2["E2 Website integration"]
  E3["E3 Workspace and views"]
  E4["E4 Screening and scorecards"]
  E5["E5 Communication engine"]
  E6["E6 Cycle administration"]
  E7["E7 Actions and interviews"]
  E8["E8 Overview and notifications"]
  E9["E9 Migration, compliance, rollout"]

  E0 --> E1 & E3 & E4 & E5 & E6 & E8
  E1 --> E2
  E6 -. "revalidate hook" .-> E2
  E3 --> E7
  E4 --> E7
  E5 --> E7
  E7 --> E8
  E1 & E2 & E3 & E4 & E5 & E6 & E7 --> E9
```

| Wave | Runs in parallel | Rough size |
| --- | --- | --- |
| 0 | E0 | M |
| 1 | E1, E3, E4, E5, E6, E8 (on fixtures), E9 importer | E1 S, E3 L, E4 M, E5 L, E6 M, E8 S |
| 2 | E2, E7, E8 (real data) | E2 M, E7 M |
| 3 | E9 rollout, rehearsal cycle | M |

**MVP for the SoSe 2027 intake** (applications "usually open in April"): E0, E1, E2, E3, E4,
E5 (sending, templates, follow-ups; inbound sync can follow), E6 (dates and capacities; the form
editor can follow), E7, and the E9 retention job and privacy text. E8 and calendar detection
come after.

**Rules for agents**

1. **Integration branch** `feat/recruiting`; each epoch works on `feat/recruiting-e<N>-<topic>` and
   opens a PR into it. `feat/recruiting` goes to `main` (Preview) and then `Prod` per `AGENTS.md`.
2. **File ownership**: an epoch edits only the paths listed under its scope. Shared files have one
   owner: `routes.ts`, `types.ts` (DashboardTab) and the sidebar belong to E3; the dashboard header
   bell belongs to E5; `docs/database/schema.md` gets one section per epoch.
3. **Schema changes after E0** go in new files `supabase/recruiting_e<N>_<topic>.sql`, never edits to
   `supabase/recruiting.sql` once it is merged.
4. **Contract changes** go through a PR to `docs/recruiting/contracts.md` and `lib/recruiting/types.ts`
   first; dependants rebase on it.
5. **Fixtures only**: tests and screenshots use `tests/fixtures/recruiting.mjs`. Real exports stay
   outside the repository (`.gitignore` covers `*.csv` and `*.xlsx` under `imports/`).
6. **Definition of done for every epoch**: `pnpm lint`, `pnpm exec tsc --noEmit`, `pnpm test` and
   `pnpm build` pass; new docs written; migration notes added; no `transition-all`, photos via
   `AvatarLazyImage`, dialogs sized per `AGENTS.md`.

## 15. Risks

| Risk | Mitigation |
| --- | --- |
| Gmail token revoked or recruiting@ password reset breaks sending | Health check on the settings page; failed messages stay queued and visible; Mailgun fallback. |
| Emails sent twice or to the wrong person | Transactional outbox, idempotent claim, preview before send, undo window, tests against a fake Gmail. |
| Spam submissions | Turnstile, honeypot, rate limits, email confirmation if needed. |
| Website shows "open" after the deadline | Client computes phase from dates; server enforces; revalidation on change. |
| Board does not adopt the tool mid-cycle | Rehearsal cycle on staging; import of the current cycle for training; saved views that mirror the spreadsheet. |
| Personal data leaks | Server-only access, signed URLs, blind fields enforced server-side, retention job, no data in git. |
| Scope creep | MVP list above; E8 and calendar detection explicitly after launch. |

## 16. Questions for you

Recommended defaults are in **bold**. Questions marked ★ block an epoch in wave 0 or 1.

### A. Process and roles

1. ★ Who uses the recruiting page: **all Board Members plus anyone given the `recruiting` scope
   in Admin Access**? Should delegates see all applications or **only those assigned to them**?
   The spreadsheet's owner list also includes a non-department role (MD Web3 Munich): should that
   role get the scope automatically or be granted it each cycle?
2. ★ Who decides at each gate? Proposal: **any board member can shortlist or reject after
   screening if the reviews agree; split decisions go to the calibration meeting; final accept
   needs the interviewer's recommendation, and the President or VP can override**.
3. ★ How many independent screening reviews per application: **2**, 3, or everyone reviews everyone?
4. Do you want a scored written screening (the spreadsheet has none today), or only a quick
   yes / no / maybe? **Scored rubric, about 3 minutes per application.**
5. Are the default screening criteria in section 9 right? Should interview criteria differ per
   department (**yes: shared core criteria plus 2 to 3 department questions**)?
6. Blind screening: hide **name, email, LinkedIn, GitHub and photo** until the reviewer has
   submitted? Should the CV also be hidden during screening (fairer, but loses information)?
7. Interviews: one interviewer or **pairs** (the spreadsheet shows pairs)? Can non-board members
   interview? In person, online, or both? Roughly how long?
8. How should "who takes who" work: **department leads claim from a shared queue, with
   President/VP able to assign**, or fully automatic assignment?
9. Can an applicant be interviewed for more than one department? Who sets the final department?
10. What does Waitlist mean: accepted later this cycle if a place opens, moved to next cycle's
    talent pool, or both?
11. Are any criteria automatic rejections (for example not in Munich next semester, under N hours per
    week)? **Default: flags only, people decide.** If yes, what is the minimum number of hours?
12. Should reviewers see that someone applied in a previous cycle, and with what outcome?
    **Yes, after submitting their own review.**
13. What happens after an acceptance: does the applicant confirm (**yes, reply or click a link**)?
    Should the platform then create their `members_main` profile with department and Core Member
    role, and their `@tum-blockchain.com` account?

### B. Cycles and dates

1. Which dates does a cycle need besides open, close, screening deadline, interview deadline and
   decision date? Onboarding weekend? An info event?
2. Who may edit dates: **President and VP only**? Should changes be logged and announced to the board?
3. ★ You asked for separate tables per semester. Is **one set of tables with a cycle column**
   (section 6.1) acceptable, or is physical separation a hard requirement (then we use partitioning)?
4. Strictly one open cycle at a time, or also off-cycle recruiting (e.g. one department mid-semester)?
5. Late applications: **reject automatically after `closes_at`; President/VP can add someone manually
   or extend the deadline** (this cycle had submissions after 15 November)?

### C. The application form

1. ★ Keep the WiSe 26/27 questions with the fixes in 7.3? Any questions to add or remove?
   What is the "Own Initiative!" question exactly?
2. Is a President/VP form editor needed for MVP, or **can question changes go through a developer
   for the first cycle** (dates, labels and departments are editable from day one)?
3. CV: required? **PDF only, max 10 MB**?
4. Form placement: **separate page `/membership/apply`** with the Apply buttons and pop-up linking
   there, or inline on `/membership`? Multi-step or one long page?
5. Spam protection: is **Cloudflare Turnstile** acceptable (free, privacy-friendly)?
6. Applicant portal: should applicants get a confirmation email with a **status page link where
   they can withdraw**? Or only the confirmation email?
7. English only?

### D. Email and calendar

1. ★ Will recruiting@ be a **licensed Workspace user mailbox** or a Google Group? (A Group cannot
   be read through the Gmail API.)
2. ★ Is a **single OAuth refresh token for recruiting@** acceptable, or does your Workspace admin
   prefer a service account with domain-wide delegation limited to recruiting@? Who is the
   Workspace super admin who will set it up?
3. Replies: only to recruiting@, or also **CC the sending board member**?
4. Should board members see and answer applicant replies **inside the platform**, or open Gmail
   (do they all have access to the recruiting@ inbox)?
5. One-click sending: **preview plus 5-minute undo**, or truly instant? Should rejection emails be
   **held and sent together on the decision date** or go out immediately?
6. Booking links: are they **Google Calendar appointment schedules**? Is it fine that each board
   member pastes it once in their profile? Do you also want automatic detection of booked
   interviews (needs Calendar read access, see 10.5)?
7. Follow-ups: after how many days, how many times, and for which situations (interview invite,
   acceptance confirmation, anything else)? **Default: invite and acceptance, after 4 and 8 days,
   then flag.**
8. Who writes the email templates? Is the "calendar link of the board member who sends the
   acceptance" meant for the **interview invite**, the acceptance email, or both?
9. Board notifications: **in the platform plus an optional daily email digest**? Telegram?

### E. Website

1. Which places on the website must follow the cycle? Found so far: join pop-up and countdown
   (`layout.tsx`), Apply/closed block (`ApplicationStatus.tsx`), recruiting FAQ text. Anything else
   (home page CTA, header link, social links)?
2. Is the website on Vercel, and is it fine that it becomes partly dynamic (cached for 60 seconds)
   instead of fully static?
3. Is it fine for the browser to call `plattform.tum-blockchain.com` directly (CORS), or should all
   calls go through the website's own server?

### F. Data and privacy

1. ★ Retention: **delete rejected/withdrawn after 6 months (12 with talent-pool consent)**? Who in
   Legal & Finance approves the privacy text?
2. Import WiSe 26/27 into the new system (useful for training and history)? If yes, the Tally CV
   links must be downloaded before they expire.
3. Should applicants be able to opt into a talent pool for future cycles?
4. Do you want an aggregate fairness report (acceptance rates by degree, university group,
   semester), visible to President/VP only?

### G. Infrastructure and timeline

1. ★ Vercel plan for the platform: Hobby (daily cron only) or Pro? Otherwise is **Supabase
   `pg_cron`** acceptable for the frequent jobs?
2. Supabase region (EU?) and plan; is there a staging project or branch we can use?
3. When must the MVP be live? (Website says applications usually open in **April 2027**; a
   rehearsal with the board should happen about 4 weeks before.)
4. Do you want a feature flag so the page can be released to a few board members first?
