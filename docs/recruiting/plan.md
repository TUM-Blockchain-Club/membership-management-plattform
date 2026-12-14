# Recruiting on the Membership Platform: Architecture and Delivery Plan

> **Update 2026-12-14:** recruiting@ is now a Google Group and email goes through Mailgun, not the
> Gmail API with a service account. Gmail-specific parts below are historical; the current setup is
> `docs/maintenance/recruiting-email-setup.md`.

Status: **built locally** (all epochs E0–E8 merged into `feat/recruiting`; website on its own
`feat/recruiting`). Release steps: `docs/recruiting/release-checklist.md`. The assumptions in
section 15 were resolved with their defaults (see `docs/recruiting/coordination.md` §1).

Branches: `feat/recruiting` in this repo and, when E1 starts, `feat/recruiting` in the website repo.

---

## 1. What we are replacing

Today a cycle runs on three disconnected tools:

1. **Tally form** "Apply to be a TBC Member" linked from `recruiting.applyUrl` on the website.
2. **Google Sheet** "Recruiting WiSe 2026/27" (Overview, Applicants and Lists tabs), filled in by
   hand from the Tally export.
3. **Personal inboxes and calendars** for contacting applicants and booking interviews.

What the WiSe 26/27 export and tracker show (aggregate numbers only; no applicant data is copied
into this repository):

| Observation | Number | What it means for the design |
| --- | --- | --- |
| Applications | 48, submitted 21 Oct to 21 Nov 2026 | Small volume: a whole semester loads into the browser; filtering and sorting run client-side. Submissions arrived after the 15 Nov deadline, so the new form enforces the deadline and late applicants are added manually. |
| Questions | 34 Tally columns: identity, links, Munich presence, university, subject, degree, semester, three essays, CV, hackathon, "Own Initiative!", seven department ratings (0 to 5), hours per week, onboarding weekend, privacy consent | Kept exactly as they are for now (decision C1). |
| CVs | All 48 are signed `storage.tally.so` links | The board will provide the files separately; the importer runs without them (decision F2). |
| Tracker stages | New, Assigned, Contacted, Interview scheduled, Interviewed, then Accepted / Rejected / Withdrawn (Waitlist existed but was unused) | Maps directly onto the new pipeline (section 5.2). |
| Tracker fields | interview owner (sometimes two people), department interviewed for, contacted by/on, interview date, interview done, most likely department, decision, final department, decision sent, notes | Become structured fields, computed columns or activity-log entries. |
| Tracker automation | "Not contacted after 7 days" highlight, duplicate check, "top interest", counts by stage, department and owner | Built-in computed columns and the dashboard. |
| State on 12 Dec 2026 | 21 accepted, 5 rejected, 4 withdrawn, 18 pending; 32 of 48 not yet told the decision | Instant decision emails and automatic follow-ups are the biggest gain. |

## 2. Decisions (board answers, 12 Dec 2026)

| # | Decision |
| --- | --- |
| Access | All Board Members plus anyone given the `recruiting` scope in Admin Access. Everyone with access sees every application. Non-board interviewers get access the same way. |
| Screening | Every application needs **at least 2 reviews** with the default rubric (section 9). No blind fields. AI scoring comes later and is out of scope. |
| Shortlisting | Any number of board members can **mark an applicant as "potential"**; the marks are visible in the UI. Discussion happens offline (in person, WhatsApp). |
| Responsibility | **Whoever sends the email takes responsibility**: the sender becomes the applicant's owner, their booking link goes into the email, and they coordinate the interview manually. The owner is shown on the row. |
| Interviews | Online, about 30 minutes, sometimes in pairs. No interview rubric ("vibe check"). Scheduling is manual; no calendar integration or booking detection. |
| States | No waitlist. Outcomes are accepted, rejected or withdrawn. |
| Knockouts | Not in or near Munich, or not a student, means rejection, but the platform **only flags** these; nobody is rejected automatically. |
| History | Previous cycles are irrelevant to screening. |
| After acceptance | Onboarding and member provisioning are out of scope for now. |
| Dates | Open, close and screening deadline. Every Board Member can edit them (decided before go-live: same rights as President and VP). No change log. |
| Semesters | A semester selector at the top of the page; **a separate database table per semester** (section 6.1). Exactly one open cycle at a time. |
| Late applications | The website shows "the deadline has passed" and nothing is stored. Anyone with access can add an applicant manually. |
| Form | Same questions as WiSe 26/27, no form editor. A read-only **Questions page** shows them. CV required, PDF, max 5 MB. English only. Cloudflare Turnstile for spam protection. |
| Applicant emails | Confirmation email with a **withdraw link**. |
| Sending | From `recruiting@tum-blockchain.com` (licensed Workspace mailbox) through the Gmail API with **domain-wide delegation**, set up by the Workspace super admin. Reply-To is recruiting@ only. Board members answer replies **in Gmail**. |
| Speed | Emails go out **instantly** on the state change. Acceptance and rejection show an **approval pop-up** first. |
| Booking links | Any provider. The platform asks for the link before first use of the recruiting page and saves it to the member's profile. |
| Follow-ups | Defaults accepted: after an interview invite or acceptance with no reply, follow up after 4 and 8 days, then flag as unresponsive. |
| Templates | A **Templates page** with an open-source Markdown editor. One template per email type, shared by everyone and every cycle. Any Board Member can edit. |
| Notifications | None. A dashboard instead. |
| Website | Everything on the website related to the recruiting cycle follows the platform's dates. The website **writes directly to the database**; it does not call the platform. Hosted on Vercel; becoming partly dynamic is fine. |
| Privacy | Retention is handled by the club separately and is out of scope. No talent pool, no fairness report. Supabase is in the EU. |
| Import | Import WiSe 26/27 from the Tally export and tracker; CVs follow later. |
| Infra | Platform on Vercel Pro (per-minute cron available). Supabase access will be provided later. No feature flag. |

## 3. Industry baseline and open-source references

We follow proven patterns from recruiting software instead of inventing our own:

| Pattern | Where it comes from | How we use it |
| --- | --- | --- |
| **Stage plus outcome**: an application has a current stage and, separately, an outcome (accepted, rejected, withdrawn) | Greenhouse, Lever, Ashby, Odoo Recruitment | Section 5.2. Lets the dashboard report "rejected before interview" vs "after interview". |
| **Structured screening scorecards** with anchored scales and an overall recommendation (Strong No / No / Yes / Strong Yes) | Greenhouse scorecards, Frappe HR "Interview Feedback" | Screening reviews (section 9). Structured, criteria-based assessment is the best-supported approach in personnel-selection research (Schmidt and Hunter 1998; Sackett et al. 2022). |
| **Independent feedback**: colleagues' scores stay hidden until you submit your own | Greenhouse | Prevents everyone anchoring on the first review (assumption 3, section 15). |
| **Activity timeline** per record | Odoo "chatter", Twenty CRM | Every change, email and note on one timeline. |
| **"Waiting on" indicators** | Ashby, Front | "Waiting on applicant for 5 days" vs "waiting on us for 3 days". |
| **Transactional outbox** | Standard distributed-systems pattern | The state change and its email are written in one database transaction; the email is then sent immediately, with a per-minute retry. A stage never changes without its email (or the reverse). |
| **Notion/Airtable-style views**: table and board views of the same records, saved views, filters, sorts, group-by, column visibility and order, record side panel | Notion, Airtable, **Twenty CRM** (open source), NocoDB, Baserow | The recruiting workspace (section 8), built with **TanStack Table** (MIT) on our shadcn `Table`. |
| **Markdown email templates** with variables | Ghost, Discourse, Listmonk | Templates page (section 10.3), edited with **`@uiw/react-md-editor`** (MIT), rendered with **`marked`** (MIT). |

**Build or adopt?** Running an open-source ATS (OpenCATS, Odoo Recruitment, Frappe HR) next to the
platform would need its own accounts and permissions, a data bridge to members and the website,
and hosting for features we will never use at about 50 applications a semester. We build on the
platform and borrow their data models and UX instead.

## 4. Target architecture

```mermaid
flowchart LR
  subgraph Website["tum-blockchain.com (website repo, Vercel)"]
    W1["Pop-up, /membership, FAQ, Apply buttons<br/>read live cycle dates"]
    W2["/membership/apply<br/>form + Turnstile"]
    W3["/membership/withdraw"]
  end

  subgraph Supabase["Supabase (EU)"]
    V1[("recruiting_public_cycle<br/>anon-readable view")]
    R1["recruiting_submit_application<br/>recruiting_withdraw_application<br/>(anon RPCs, security definer)"]
    T1[("recruiting_applications<br/>one physical table per semester")]
    T2[("reviews, marks, notes, messages,<br/>events, templates, views")]
    S1[("bucket recruiting-cvs")]
  end

  subgraph Platform["plattform.tum-blockchain.com (this repo, Vercel Pro)"]
    P1["/recruiting workspace<br/>views, review queue, dashboard,<br/>questions, templates, settings"]
    P2["/api/recruiting/*<br/>guarded by recruiting permission"]
    P3["/api/cron/recruiting/*<br/>every minute"]
  end

  G1["recruiting@ mailbox<br/>Gmail API, domain-wide delegation"]

  W1 --> V1
  W2 -- "CV via signed upload URL" --> S1
  W2 --> R1
  W3 --> R1
  R1 --> T1
  R1 -- "queues confirmation email" --> T2
  P1 <--> P2 <--> T1 & T2
  P2 -- "send now" --> G1
  P3 -- "retry sends, follow-ups,<br/>CV checks, reply sync" --> G1
  P3 --> T1 & T2 & S1
```

Principles (consistent with `AGENTS.md`):

- **The website talks only to Supabase**, with its existing server-only anon key, through one view
  and two security-definer RPCs. It never reads applications.
- **The platform accesses recruiting tables only from guarded server routes**, like the Yearbook
  (`lib/server/yearbook.ts`). RLS denies direct client access.
- **The database enforces the rules**: transitions, permissions and concurrency are checked in RPCs,
  so stale UI can never bypass them.
- **Pure domain logic** (pipeline, knockout rules, scoring, template rendering, form definition) lives
  in `lib/recruiting/*` with no I/O, so it is unit-testable and shared between epochs.
- **No real applicant data in the repository**, including tests and screenshots. Tests use a
  synthetic fixture generator.

## 5. Domain model

### 5.1 Cycle

A cycle is one intake, e.g. `sose-2027` "SoSe 27". Names follow one pattern with two-digit years:
SoSe 26, WiSe 26/27, SoSe 27, WiSe 27/28, … (`cycleNameFor` in
`app/dashboard/tabs/recruiting/cycles/cycleForm.ts`; the server derives the name from the id when a
semester is created). Any Board Member creates the next semester and can later change its three
dates:

| Date | Effect |
| --- | --- |
| `opens_at` | Website shows the Apply buttons, pop-up and countdown; the form accepts submissions. |
| `closes_at` | Last moment to apply. The website switches to "applications closed"; the RPC rejects later submissions. |
| `screening_due_at` | Deadline for the board to finish the 2 reviews per application. Shown on the dashboard. |

The phase (`upcoming`, `open`, `screening`, `closed`) is computed from the dates in one SQL function
and in the browser, so nobody flips a switch at midnight and the website and platform never disagree.
Only one cycle can be open; the database rejects overlapping open windows.

Screening starts with the first application; it does not wait for `closes_at`.

### 5.2 Application pipeline

| Field | Values |
| --- | --- |
| `stage` | `applied` → `invited` → `scheduled` → `interviewed` |
| `outcome` | `null` (active), `accepted`, `rejected`, `withdrawn` |

The **Status** column and the board view show one computed value:

| Status | Rule | Old tracker stage |
| --- | --- | --- |
| Needs review | `applied`, fewer than 2 reviews | New |
| Reviewed | `applied`, 2 or more reviews | Assigned |
| Invited | `invited` | Contacted |
| Scheduled | `scheduled` | Interview scheduled |
| Interviewed | `interviewed` | Interviewed |
| Accepted / Rejected / Withdrawn | `outcome` | Decision |

| Action | Allowed from | Effect | Email | Confirmation |
| --- | --- | --- | --- | --- |
| Invite to interview | `applied` | stage `invited`; actor becomes owner | `interview_invite` with the actor's booking link, sent instantly | none (one click) |
| Mark scheduled | `invited` | stage `scheduled`; interview date, optional co-interviewer | none | none |
| Mark interviewed | `scheduled` | stage `interviewed` | none | none |
| Accept | any active stage | outcome `accepted`; actor becomes owner | `acceptance`, instantly | approval pop-up showing the rendered email |
| Reject | any active stage | outcome `rejected` | `rejection`, instantly | approval pop-up showing the rendered email |
| Withdraw (board) | any active stage | outcome `withdrawn` | none | none |
| Withdraw (applicant link) | any active stage | outcome `withdrawn` | `withdrawal_confirmed` | confirm button on the website |
| Reopen | any outcome | outcome cleared | none | Board Members only, for mistakes |

The transition table lives once in `lib/recruiting/pipeline.ts` (the UI uses it to enable buttons)
and is enforced again in the `recruiting_transition` RPC.

### 5.3 Roles and permissions

| Capability | Board Member (President and VP included) | `recruiting` scope (non-board) |
| --- | --- | --- |
| See every application, CVs, dashboard, questions | yes | yes |
| Review, mark potential, notes, add applicant manually | yes | yes |
| Invite, schedule, interviewed, accept, reject, withdraw | yes | yes (assumption 2) |
| Edit email templates | yes | view only |
| Create semesters ("New semester" in the semester selector), edit dates, reopen outcomes, Settings page (`manage_cycles`) | yes | no |
| Grant the `recruiting` scope | via `/admin-access` (existing, board only) | no |

President and VP have no extra rights in recruiting: every Board Member has the same ones
(decision before go-live; `supabase/recruiting_e10_board_manage_cycles.sql`).

Implementation: add `recruiting` to `admin_assignments` scopes and
`check_email_can_manage_recruiting(email)`, following `docs/architecture/admin-access.md`.
Board Members are identified by `members_main.Role`. Sidebar visibility uses the
effective board-tool permission in `lib/member-permissions.ts`, so Normal Member View hides it.

## 6. Data model

### 6.1 One physical table per semester

Applications are stored in **one table per semester**, as requested, using **Postgres list
partitioning**:

```
recruiting_applications              (parent, PARTITION BY LIST (cycle_id))
├── recruiting_applications_wise_2026_27
├── recruiting_applications_sose_2027
└── ...
```

- Each semester is a real, separate table that you can open, export or drop on its own in the
  Supabase table editor.
- The platform code queries the parent with `cycle_id = ...`, so no code changes are needed when a
  new semester starts, and functions, types and policies are written once.
- Creating a semester ("New semester" in the semester selector, or the settings page) calls
  `recruiting_create_cycle`, which inserts the cycle
  and creates its partition with RLS enabled and all `anon`/`authenticated` privileges revoked.
  (A partition queried directly by name does not inherit the parent's policies, so the function
  locks each one down, and a test checks it.)
- Supporting tables (reviews, marks, notes, messages, events) are small and carry `cycle_id`; they
  are not partitioned.

### 6.2 Tables

| Table | Key columns |
| --- | --- |
| `recruiting_cycles` | `id` (slug, e.g. `sose-2027`), `name`, `opens_at`, `closes_at`, `screening_due_at`, `form_version`, `automation_enabled` (false for imported cycles: no emails or follow-ups), `created_by`, `created_at`. |
| `recruiting_applications` (partitioned) | PK `(cycle_id, id)`. `submitted_at`, `source` (`website`, `manual`, `import`), `added_by_member_id`. Typed answers used for filtering: `full_name`, `email`, `email_normalized` (unique per cycle), `linkedin_url`, `github_url`, `in_munich`, `motivation_remote`, `university`, `university_other`, `subject`, `degree`, `degree_other`, `semester`, `hours_per_week`, `hackathon_before`, `onboarding_available`, `privacy_consent_at`. Long answers in `answers jsonb` (blockchain connection, projects, what makes you unique, hackathon experience, own initiative). `department_ratings jsonb` (7 departments, 0 to 5). `cv_path`, `cv_status` (`pending_check`, `ok`, `invalid`, `missing`). Pipeline: `stage`, `outcome`, `outcome_at`, `outcome_by`, `owner_member_id`, `co_interviewer_member_ids`, `interview_at`. Email tracking: `gmail_thread_id`, `last_outbound_at`, `last_inbound_at`, `follow_up_count`, `next_follow_up_at`, `unresponsive_at`. `withdraw_token_hash`, `updated_at`. |
| `recruiting_reviews` | `cycle_id`, `application_id`, `reviewer_member_id`, `state` (`submitted`, `skipped`), `scores jsonb`, `recommendation`, `comment`, `submitted_at`. Unique per application and reviewer. `kind` column reserved (`board`; later `ai`). |
| `recruiting_potential_marks` | `cycle_id`, `application_id`, `member_id`, `created_at`. One mark per member per application. |
| `recruiting_notes` | `cycle_id`, `application_id`, `author_member_id`, `body`, `created_at` (the tracker's Notes column). |
| `recruiting_messages` | `cycle_id`, `application_id`, `direction` (`out`, `in`), `template_key`, `subject`, `body_html`, `body_text`, `triggered_by_member_id`, `state` (`queued`, `sending`, `sent`, `failed`, `received`), `attempts`, `last_error`, `gmail_message_id`, `gmail_thread_id`, `sent_at`, `received_at`. Outbound mail is the outbox; inbound rows store headers only (sender, date, thread), no bodies. |
| `recruiting_email_templates` | `key` (PK), `subject`, `body_md`, `updated_by`, `updated_at`. Global: one template per type for all cycles. |
| `recruiting_events` | `cycle_id`, `application_id`, `actor_member_id` (null for system and applicant), `type`, `payload`, `created_at`. Feeds the timeline and the dashboard. |
| `recruiting_saved_views` | `owner_member_id`, `name`, `shared`, `position`, `config jsonb` (view type, columns and order, widths, sorts, filter tree, group-by). |
| `recruiting_gmail_sync` | Singleton with the last Gmail `historyId` and sync time. |
| `members_main.booking_url` | New column: the member's interview booking link, self-editable on `/profile`. |

Storage: private bucket **`recruiting-cvs`** with `file_size_limit = 5 MB` and
`allowed_mime_types = ['application/pdf']`. New uploads land in `incoming/<uuid>.pdf`; a platform
job checks the PDF bytes and moves the file to `<cycle_id>/<application_id>.pdf`. CVs are only ever
served through short-lived signed URLs from a guarded platform route.

### 6.3 Functions

| Function | Caller | Purpose |
| --- | --- | --- |
| `recruiting_public_cycle` (view) | website, anon | Current or next cycle: id, name, dates, computed phase. Nothing about applications. |
| `recruiting_submit_application(payload, cv_path, client_fingerprint)` | website server, anon | Rejects outside the open window ("deadline passed"); validates required fields, types and lengths against the form version; checks the CV object exists in `incoming/` and is unused; enforces one application per email per cycle; throttles by hashed IP fingerprint; inserts the application, the `submitted` event and the queued `application_received` email in one transaction. Returns a reference number. |
| `recruiting_withdraw_application(token)` | website server, anon | Verifies the hashed token, sets `withdrawn`, logs the event, queues `withdrawal_confirmed`. |
| `recruiting_transition(cycle_id, application_id, action, payload, expected_updated_at)` | platform, user session | Checks permission and the transition table, locks the row, rejects stale `expected_updated_at` (two people clicking at once), writes the state, owner, event and queued email together. |
| `recruiting_create_cycle(...)`, `recruiting_update_cycle_dates(...)` | platform, user session | Board Members only (`manage_cycles`). Creates the semester partition; refuses overlapping open windows. |
| `check_email_can_manage_recruiting(email)` | RLS and RPCs | Board Member or `recruiting` scope. |

## 7. Website (writes directly to the database)

### 7.1 Live cycle data everywhere

`src/service/recruiting.ts` reads `recruiting_public_cycle` with the existing server-only
`SUPABASE_URL` and `SUPABASE_ANON_KEY` (as `src/service/memberData.ts` already does), cached with
a 60-second revalidation. The hard-coded `recruiting` object in `src/content/site.ts` becomes the
fallback used only if Supabase is unreachable. The open/closed switch and countdown are computed in
the browser from the dates, so the site changes at the exact minute.

Places that follow the cycle (E1 audits the whole site for any others):

| Place | File |
| --- | --- |
| Application pop-up with countdown | `src/app/layout.tsx`, `src/components/join_dialog/JoinDialog.tsx` |
| Apply button / "applications closed, next intake" block | `src/app/membership/ApplicationStatus.tsx` |
| Recruiting process and timing answers | `src/app/membership/faq/faq.tsx` |
| Membership info text | `src/app/membership/info/info.tsx` |
| "Join us" / "How to join" CTAs | `CTA` in `src/content/site.ts` |
| Old Tally link | `recruiting.applyUrl` (removed; Apply points to `/membership/apply`) |

### 7.2 Application form: `/membership/apply`

A dedicated page is better than embedding the form in `/membership`: it has a shareable URL for
social posts, the pop-up and buttons can link to it, and the long form does not push the
membership content away. The form is **multi-step** (About you, Studies, Your story, Departments
and commitment, CV and consent), shows progress, keeps a draft in `localStorage`, and validates each
step before moving on. Mobile-first, keyboard-accessible, styled with the website's components.

Submission flow:

1. The browser asks the website's route `POST /api/apply/cv-upload-url` for a signed upload URL
   (the route uses the anon key; a storage policy allows `anon` to create objects only under
   `incoming/`).
2. The browser uploads the PDF **directly to Supabase Storage**. (Vercel functions accept at most
   4.5 MB per request, so a 5 MB CV cannot pass through the website's server.)
3. The browser sends the answers to `POST /api/apply`. The route verifies Cloudflare Turnstile,
   then calls `recruiting_submit_application`.
4. The page shows a confirmation with the reference number. The confirmation email (with the
   withdraw link) is sent by the platform within a minute.

After `closes_at` the form page and the RPC show "The deadline for the {cycle} intake has passed"
and nothing is stored.

### 7.3 Withdraw page: `/membership/withdraw?token=...`

Opening the link shows a confirmation page with a "Withdraw my application" button. Withdrawal only
happens on the button press (a POST), because email security scanners open links automatically.

## 8. Recruiting workspace (`/recruiting`)

### 8.1 Pages

New sidebar entry **Recruiting** in the Administration group. All pages share a **semester selector**
at the top (defaults to the open cycle, otherwise the latest one).

| Route | Content |
| --- | --- |
| `/recruiting` | Applications for the selected semester in the active saved view, with the side panel. |
| `/recruiting/review` | Review queue: applications you have not reviewed, fewest reviews first, then oldest. Keyboard driven. |
| `/recruiting/dashboard` | Numbers and lists that replace the spreadsheet's Overview (section 8.6). |
| `/recruiting/questions` | Read-only list of the selected semester's form questions: order, wording, type, options, required. |
| `/recruiting/templates` | Markdown template editor (section 10.3). |
| `/recruiting/settings` | Board Members only: create a semester, edit its three dates. The semester selector's "New semester" opens the same create dialog. |

### 8.2 Booking link gate

The dashboard's initial data already includes the member row, so `booking_url` is known before the
page renders. If it is empty, the recruiting pages open a dialog asking for it (any `https://` link)
before anything else; saving writes it to the member's profile. It can be changed later on `/profile`.
"Invite" and "Accept" are never shown without a link available.

### 8.3 Views (Notion-style)

- **View types**: Table and Board (grouped by Status).
- **Columns** (show/hide, reorder, resize, sort, filter, group-by): name, email, status, owner,
  co-interviewer, potential marks (count and avatars), reviews (`1/2`), average score, recommendation
  tally, knockout warnings, top department interest, each department rating, university, subject,
  degree, semester, hours per week, in Munich, onboarding available, hackathon, source, applied on,
  days since applied, interview date, last reply from applicant, waiting on, days waiting,
  follow-ups sent, unresponsive, CV status.
- **Filters**: builder with AND/OR groups and type-aware operators (is, is not, contains, ≥, ≤,
  before, after, is empty, is me). Quick chips: "Needs my review", "Fewer than 2 reviews",
  "Potential ≥ 2", "Has knockout warning", "I'm the owner", "Waiting on us > 7 days".
- **Saved views**: personal or shared, shown as tabs. Default shared views: *All*, *Needs review*,
  *Potential*, *Knockout warnings*, *Invited*, *Interviews*, *Waiting on us*, *Decided*.
- **Board view**: dragging a card runs the same action as the button, including the approval pop-up
  for accept and reject; invalid moves are refused.
- **Side panel**: all answers, inline CV viewer, department ratings chart, reviews (others hidden
  until you review or skip), potential marks, notes, email history (direction, template, date, with
  an "Open in Gmail" link), activity timeline, action bar. `j`/`k` move between applications, `Esc`
  closes.
- **Add applicant manually**: same questions as the website form, CV optional, available after the
  deadline; records who added it.
- **Bulk actions**: add to view tag, mark potential, export CSV, reject selected (one approval pop-up
  listing every recipient).
- View state lives in the URL, so any filter can be shared as a link.
- Data: one request loads all applications of the semester as a light projection; long answers and
  the CV load in the side panel. SWR refreshes every 30 seconds and on focus, so new applications
  appear while the board is working.

### 8.4 Action bar

The buttons in section 5.2. Acceptance and rejection open an approval pop-up showing the exact email
(subject and rendered body) with the recipient; confirming sends it instantly. Invite sends
instantly with a toast. If Gmail fails, the row shows "sending failed, retrying" and the cron retries.

### 8.5 Indicators

- **Owner**: the member who sent the invite or acceptance, shown with avatar on the row.
- **Waiting on**: `applicant` when our last email is newer than their last reply and the stage
  expects their action (invited, accepted); otherwise `board`.
- **Days waiting**: green under 3 days, amber 3 to 6, red 7 or more (7 matches the tracker's rule).
- **Last reply**: days since the applicant's last email, from the Gmail reply sync.
- **Unresponsive**: set after the second follow-up goes unanswered for 4 more days, with the hint
  "No response after 2 follow-ups. Consider moving on."

### 8.6 Dashboard

Key numbers (applications, latest application, days to `closes_at` and `screening_due_at`), status
funnel, review coverage (applications with 0, 1, 2+ reviews; reviews done per member), knockout
warnings, potential marks, per department (average interest, rated 4 or 5, top choice, accepted),
per owner (invited, scheduled, interviewed, accepted), waiting on us, unresponsive, emails failed,
onboarding availability.

## 9. Screening

**Rubric** (default, from the current questions; each criterion 1 to 4 with written anchors):

1. Motivation and commitment
2. Connection to blockchain
3. Proof of work (projects, hackathons, GitHub, CV)
4. Initiative and what makes them stand out
5. Department fit

Plus an overall recommendation (Strong No / No / Yes / Strong Yes) and an optional comment. About
three minutes per application. The rubric is defined in `lib/recruiting/rubric.ts` (no editor).

**Coverage**: every application needs 2 submitted reviews. The review queue serves the applications
with the fewest reviews first, so coverage evens out without manual assignment. The dashboard shows
who has reviewed how many.

**Independence**: you see colleagues' reviews after submitting yours, or after choosing "Skip and show
reviews", which records that you will not review this one (assumption 3).

**Potential marks**: a toggle on the row and in the side panel; the column shows the count and who
marked. This replaces "talking about who to take" in the sheet; the discussion itself stays offline.

**Knockout warnings** (computed in `lib/recruiting/knockouts.ts`, shown as red badges, never acted on
automatically):

| Warning | Rule with the current questions |
| --- | --- |
| Not in Munich | "Are you located in Munich for the upcoming semester?" = No (the motivation answer is shown next to it, since "near Munich" may answer No) |
| Possibly not a student | Degree = Other, or semester answer indicates "completed" or "N/A" (heuristic; assumption 4) |

Other badges (informational): hours per week below 5, not available for the onboarding weekend,
duplicate name.

**Later (out of scope)**: AI screening score as a third review (`recruiting_reviews.kind = 'ai'`).

## 10. Email

### 10.1 Sending as recruiting@

- **Google Workspace setup (super admin, once)**: create a service account in the platform's Google
  Cloud project, enable the Gmail API, and in Admin console → Security → API controls → Domain-wide
  delegation authorize its client ID for exactly these scopes:
  `https://www.googleapis.com/auth/gmail.send` and `https://www.googleapis.com/auth/gmail.metadata`.
  `gmail.metadata` gives headers only (sender, date, thread), never message bodies, which is all the
  reply tracking needs.
- **Platform env**: `RECRUITING_GOOGLE_SERVICE_ACCOUNT` (JSON key) and
  `RECRUITING_MAILBOX=recruiting@tum-blockchain.com`. The code only ever impersonates that one
  mailbox. The token is a JWT signed with Node `crypto` and exchanged with Google; Gmail is called
  with `fetch`, like `lib/email-signature/gmail.ts`, so no `googleapis` dependency.
- Emails are sent from recruiting@ with Reply-To recruiting@. The signature names the sending board
  member, and `{{booking_link}}` is their saved link. Follow-ups go into the same Gmail thread.

### 10.2 Sending flow

1. The action API calls `recruiting_transition`, which writes the new state and a `queued` message
   in one transaction.
2. The same request immediately renders and sends the message and marks it `sent`.
3. If sending fails, the message stays `queued`; the per-minute cron retries with backoff and the
   row shows the failure. Messages are claimed with `FOR UPDATE SKIP LOCKED`, so an email is never
   sent twice.
4. Messages queued by the website (confirmation, withdrawal) are sent by the cron within a minute.

### 10.3 Templates page

Seven templates, one each, used for every cycle and every sender:

| Key | Sent when | Required variables |
| --- | --- | --- |
| `application_received` | Website submission | `{{withdraw_link}}` |
| `interview_invite` | Invite to interview | `{{booking_link}}` |
| `interview_invite_follow_up` | 4 and 8 days after an unanswered invite | `{{booking_link}}` |
| `acceptance` | Accept | |
| `acceptance_follow_up` | 4 and 8 days after an unanswered acceptance | |
| `rejection` | Reject | |
| `withdrawal_confirmed` | Applicant withdrew via the link | |

Available variables: `{{first_name}}`, `{{full_name}}`, `{{cycle_name}}`, `{{sender_name}}`,
`{{sender_role}}`, `{{booking_link}}`, `{{withdraw_link}}`, `{{follow_up_number}}`.

The page lists the templates on the left and shows a subject field plus a **`@uiw/react-md-editor`**
split editor on the right (loaded only on this page), a variable palette that inserts at the cursor,
and a live preview with sample data rendered by the same code that sends the email. Saving is
refused if a required variable is missing.

Rendering (`lib/recruiting/templates.ts`): variable values are escaped before substitution, Markdown
is converted with `marked` with raw HTML disabled, and the result is wrapped in a simple branded
email layout. The plain-text part is the Markdown with variables filled in.

### 10.4 Replies and follow-ups

- **Reply sync** (cron, every minute): reads new messages in recruiting@ through the Gmail history
  API (metadata only), matches them to applications by thread ID, then by sender address, and
  updates `last_inbound_at`. Replies sent by board members from recruiting@ in Gmail update
  `last_outbound_at`.
- **Follow-ups** (cron): for `invited` (until `scheduled`) and `accepted` applications with no reply,
  send the follow-up template after 4 days and again after 8 days, then set `unresponsive_at`. Any
  reply or stage change stops the sequence. Cycles with `automation_enabled = false` (the import)
  never send anything.

## 11. Background jobs

`/api/cron/recruiting/[job]`, protected by `CRON_SECRET`, scheduled in `vercel.json`:

| Job | Schedule | Work |
| --- | --- | --- |
| `outbox` | every minute | Send queued messages (website-queued and retries). |
| `cv-check` | every minute | Check PDF bytes of new uploads, move them to the final path, set `cv_status`; delete unused `incoming/` objects older than a day. |
| `gmail-sync` | every minute | Reply sync. |
| `follow-ups` | hourly | Queue follow-ups and mark unresponsive. |

## 12. Privacy

Retention is handled by the club separately and is out of scope. The build still follows these
rules: applications are readable only through guarded server routes; CVs only through signed URLs;
Gmail access is limited to send and headers; the consent checkbox stores when it was ticked; no real
applicant data is committed, logged or used in tests. The privacy-policy link on the form must point
to a policy that covers recruiting (owned by Legal & Finance).

## 13. Epochs

Every epoch lists the files it owns, what it depends on, and when it is done. Rules for working in
parallel are in section 14.

### E0: Foundations and contracts (first, blocks everything)

- **Scope**: `supabase/recruiting.sql` (tables, partitioned applications table, enums, indexes,
  `recruiting_public_cycle`, all RPCs in 6.3, `recruiting` scope, storage bucket and policies,
  `members_main.booking_url`, seeded default templates). `lib/recruiting/types.ts`, `pipeline.ts`,
  `formDefinition.ts` (the WiSe 26/27 questions as version 1, with stable keys), `validate.ts`,
  `rubric.ts`, `knockouts.ts`, `permissions.ts`. `lib/types/database.types.ts` additions.
  `docs/recruiting/contracts.md` (RPC and API request/response shapes for E1 to E7).
  `tests/fixtures/recruiting.mjs` (synthetic applicants). Database tests with local Postgres
  following `tests/attendance-database.mjs`. `docs/database/schema.md` section.
- **Done when**: the migration applies twice on an empty database; tests cover every allowed and
  forbidden transition, permission checks, concurrent actions, submissions before/after the window,
  duplicate emails, withdraw tokens, partition creation and that partitions are not readable by
  `anon`/`authenticated`; `pnpm lint`, `pnpm exec tsc --noEmit` and `pnpm test` pass.

### E1: Website integration (website repo)

- **Depends on**: E0 SQL applied to a staging database. The confirmation email itself comes from E4.
- **Scope**: `src/service/recruiting.ts`; live data in the pop-up, `ApplicationStatus`, FAQ, info
  text and CTAs (audit the whole site); `src/app/membership/apply/**`;
  `src/components/application_form/**`; `src/app/api/apply/**` (Turnstile, signed upload URL,
  submit); `src/app/membership/withdraw/**`; `src/content/site.ts` fallback; website docs. Read the
  Next.js docs in `node_modules/next/dist/docs/` first, as the website's `AGENTS.md` requires.
- **Done when**: a submission with a 5 MB PDF lands in the right semester table; a submission after
  `closes_at` shows the deadline message and stores nothing; withdraw works only via the button;
  changing dates on the platform updates every listed place within a minute; the site still builds
  and shows a sensible closed state if Supabase is unreachable; Lighthouse accessibility score of at
  least 95 on `/membership/apply`.

### E2: Workspace and Notion-style views

- **Depends on**: E0 (develops against fixtures).
- **Scope**: sidebar entry, `routes.ts` and `DashboardTab`; `app/(dashboard)/recruiting/**` layout with
  the semester selector; `app/dashboard/tabs/recruiting/{views,table,board,panel}/**`; booking link
  gate and `/profile` field; `/recruiting/questions`; manual add; read, notes, potential-marks,
  saved-views and CV signed-URL APIs; `lib/server/recruiting/queries.ts`. Adds
  `@tanstack/react-table` and `@dnd-kit/core`.
- **Provides**: side-panel slots (`ReviewSlot`, `ActionBarSlot`, `EmailHistorySlot`) so E3, E4 and E6
  plug in without editing E2's files.
- **Done when**: every column in 8.3 can be shown, hidden, ordered, resized, sorted, filtered (AND/OR)
  and grouped; views save personally and shared; table and board agree; the URL round-trips view
  state; keyboard navigation works; Playwright covers it with fixtures; Normal Member View hides the
  entry; a member without a booking link cannot get past the gate.

### E3: Screening

- **Depends on**: E0; plugs into E2 via `ReviewSlot`.
- **Scope**: review form with rubric anchors, `/recruiting/review` queue, hidden-until-reviewed logic
  enforced in the API response, skip, scoring helpers (`lib/recruiting/scoring.ts`), knockout and
  info badges, review APIs.
- **Done when**: unit tests cover scoring and knockout rules; others' reviews never reach the browser
  before you review or skip (checked in the API test, not just the UI); the queue always serves the
  least-reviewed application first.

### E4: Email engine

- **Depends on**: E0 (consumes queued messages).
- **Scope**: `lib/server/recruiting/mail/**` (service-account token, Gmail send, MIME builder, reply
  sync), `lib/recruiting/templates.ts` (rendering), `app/api/cron/recruiting/[job]` with `outbox`,
  `cv-check`, `gmail-sync`, `follow-ups`, `vercel.json` schedules, setup guide
  `docs/maintenance/recruiting-gmail-setup.md`.
- **Done when**: tests against a fake Gmail server check MIME, threading, Reply-To, retries and that a
  message is never sent twice; reply sync updates `last_inbound_at`; follow-ups stop on reply or stage
  change; `automation_enabled = false` sends nothing; template variables are escaped.

### E5: Templates and semester settings pages

- **Depends on**: E0; the live preview uses E4's renderer (`lib/recruiting/templates.ts`, which E4
  owns; E5 can start with a stub that has the same signature).
- **Scope**: `/recruiting/templates` with `@uiw/react-md-editor`, variable palette, preview, required
  variable checks; `/recruiting/settings` with create semester and edit dates (originally President/VP; every Board Member since e10); their APIs.
- **Done when**: board members can edit and save every template and delegates cannot; a new semester
  creates its table; overlapping open windows are refused; date changes show on the website within a
  minute.

### E6: Pipeline actions

- **Depends on**: E2 (slots), E4 (instant send).
- **Scope**: action bar, approval pop-ups with rendered email, board drag-and-drop actions, owner and
  co-interviewer, schedule date picker, interviewed, withdraw, reopen, bulk reject, waiting-on, days
  waiting, last reply and unresponsive indicators, conflict handling.
- **Done when**: every action in 5.2 works from the row, the side panel and the board; invalid ones are
  disabled; two people acting at once get one success and one "someone else just updated this"
  message; Playwright covers invite, accept and reject (with pop-ups) against a fake Gmail.

### E7: Dashboard

- **Depends on**: E0 (builds on fixtures); verified with real data after E3 and E6.
- **Scope**: `/recruiting/dashboard` (section 8.6), queries over `recruiting_events`.
- **Done when**: numbers match a hand-computed fixture; the page meets the existing
  `pnpm bench:pages:browser` budgets.

### E8: WiSe 26/27 import and rollout

- **Depends on**: E0 for the importer; everything for rollout.
- **Scope**: `scripts/import-recruiting-tally.mjs --csv <path> --tracker <path> --owners <path>
  [--cvs-dir <path>]`. It creates the `wise-2026-27` cycle with `automation_enabled = false`, maps
  tracker stages and decisions to stage and outcome, owner names to member IDs (through a mapping file
  given at run time, since the tracker uses first names and pairs), notes to notes, and never queues
  an email. `--cvs-dir` attaches CVs later. Plus `docs/architecture/recruiting.md`, production test
  plan and release checklist.
- **Done when**: on staging the import reproduces the tracker's numbers (48 applications, the same
  counts by stage, decision and owner); running it twice changes nothing; a board rehearsal with a test
  semester goes from application to acceptance email end to end.

## 14. Dependency graph and working agreement

```mermaid
flowchart TD
  E0["E0 Foundations and contracts"]
  E1["E1 Website"]
  E2["E2 Workspace and views"]
  E3["E3 Screening"]
  E4["E4 Email engine"]
  E5["E5 Templates and settings"]
  E6["E6 Pipeline actions"]
  E7["E7 Dashboard"]
  E8["E8 Import and rollout"]

  E0 --> E1 & E2 & E3 & E4 & E5 & E7 & E8
  E4 -. "renderer" .-> E5
  E4 -. "confirmation email" .-> E1
  E2 --> E6
  E4 --> E6
  E3 & E6 --> E7
  E1 & E2 & E3 & E4 & E5 & E6 & E7 --> E8
```

| Wave | In parallel | Rough size |
| --- | --- | --- |
| 0 | E0 | M |
| 1 | E1, E2, E3, E4, E5, E7 (on fixtures), E8 importer | E1 M, E2 L, E3 M, E4 L, E5 S, E7 S |
| 2 | E6, E7 verification | E6 M |
| 3 | E8 rollout and board rehearsal | S |

**Rules for agents**

1. **Branches**: integration branch `feat/recruiting`; each epoch on `feat/recruiting-e<N>-<topic>`
   with a PR into it. `feat/recruiting` then goes to `main` (Preview) and `Prod` per `AGENTS.md`. The
   website uses the same names in its own repo.
2. **File ownership**: an epoch edits only the files in its scope. Shared files have one owner:
   `routes.ts`, `types.ts` (`DashboardTab`) and the sidebar belong to E2; `vercel.json` belongs to E4;
   `lib/recruiting/templates.ts` belongs to E4; `docs/database/schema.md` gets one section per epoch.
3. **Schema changes after E0** go into new files `supabase/recruiting_e<N>_<topic>.sql`; the merged
   `supabase/recruiting.sql` is never edited.
4. **Contract changes** go through a PR to `docs/recruiting/contracts.md` and
   `lib/recruiting/types.ts` first; dependants rebase on it.
5. **Fixtures only**: real exports stay outside the repository (`imports/` is git-ignored).
6. **Definition of done**: `pnpm lint`, `pnpm exec tsc --noEmit`, `pnpm test` and `pnpm build` pass;
   docs and migration notes updated; `AGENTS.md` UI rules followed (no `transition-all`, photos via
   `AvatarLazyImage`, dialogs sized with unprefixed `max-w-*`).

## 15. Assumptions to confirm

These are the only open points. Each has the default we will build unless you say otherwise.

1. **"Acceptance email" with the calendar link**: we read your process as two emails. The *interview
   invite* carries the sender's booking link and makes them the owner. The final *acceptance* also
   makes its sender the owner, and its template may include `{{booking_link}}` too. Correct?
2. **Delegates** (non-board members with the `recruiting` scope) can send invites, acceptances and
   rejections, like board members. Only template editing is board-only. Or should accept and reject
   be board-only?
3. **Independent reviews**: colleagues' reviews stay hidden until you submit yours or choose "Skip and
   show reviews". Keep this, or show everything to everyone at once?
4. **"Not a student"**: the current questions have no explicit "are you a student" question, so the
   warning is a heuristic (degree "Other", semester "completed" or "N/A"). Acceptable until the form
   changes?
5. **Same email twice in one semester**: the website shows "You have already applied with this email;
   write to recruiting@ to change your application." Acceptable?

## 16. Out of scope (for later)

AI screening score; form editor and question changes; onboarding and member creation after
acceptance; dates other than open, close and screening deadline; interview rubric; calendar
integration and booking detection; notifications; retention and deletion jobs; talent pool;
fairness analytics; showing previous-cycle history.
