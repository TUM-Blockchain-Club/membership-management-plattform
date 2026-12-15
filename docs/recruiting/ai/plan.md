# AI Judge for Recruiting: Requirements and Technical Plan

Status: **scoping, nothing built**. Branch: `feat/ai-recruiting` (branched from `feat/recruiting`).
Progress, ownership and the decision log live in [`status.md`](./status.md). Every number marked
*assumption* and every default marked *(Q n)* waits for an answer to the open question with that
number (section 20).

Read first: `docs/recruiting/plan.md` (the recruiting system this extends),
`docs/recruiting/coordination.md` (binding rules for recruiting work) and `AGENTS.md`.

---

## 0. Summary

The AI Judge is a **companion indicator** inside the recruiting workspace. For every application it
produces:

- a **fitness score** (0 to 100) that combines general quality with the best department match,
  weighted by how strongly the applicant rated each department (0 to 5 on the form);
- **authenticity indicators**: is this person genuine, passionate and willing to learn about
  blockchain, or "applying to apply"; each with quoted evidence from the application;
- a **fit score per department** judged against a **written brief** that each department head writes
  for the semester ("For Marketing we want someone who is good at Figma and has run social media
  accounts");
- an **"outstanding" highlight** for a small number of exceptional applicants.

It **never decides anything**: no stage change, no email, no review count, no automatic rejection.
Humans keep the two required reviews and every decision.

Three prompt layers drive it: a code-owned base prompt, a **hidden steering prompt** that only
designated people can read and edit, and the department briefs. The steering prompt is
calibrated on past applicants and who was accepted.

Cost target: at most **USD 50 per recruiting round** for 50 to 150 applications. The cost model
(section 14) puts one full scoring pass at roughly USD 0.25 to 0.65 (Haiku 5.5), USD 5 to 13 (Sonnet 5.5)
or USD 9 to 25 (Opus 5.5) for 150 applications. Output tokens dominate the bill, so the levers that
matter are short outputs, low effort and the Batch API.

## 1. Context: what exists today

`feat/recruiting` is built and its migrations are applied to the shared database. Neither recruiting
branch is merged to `Prod` yet. Relevant pieces:

| Existing piece | Where | Relevance for the AI Judge |
| --- | --- | --- |
| Applications, one partition per semester | `recruiting_applications` (`supabase/recruiting.sql`) | Input: typed columns, `answers jsonb` (essays), `department_ratings jsonb` (7 departments, **0 to 5**), `cv_path`. |
| Form versions and form editor | `recruiting_form_versions`, `lib/recruiting/form-v2.json`, `/recruiting/questions/edit` | Questions can change per semester, so the AI input must be built **from the cycle's form definition** (labels and keys), not from hard-coded fields. |
| CV pipeline | `cv-check` cron, `lib/server/recruiting/mail/cvProcessor.ts`, `scripts/recruiting-cv/process.py` (PyMuPDF in an offline Vercel Sandbox) | CVs are private, compressed PDFs. WiSe 26/27: 48 CVs, 83 pages (about 1.7 pages each). The same offline worker can extract text. |
| Human screening | `recruiting_reviews`, `lib/recruiting/rubric.ts` (5 criteria, 1 to 4, plus Strong No to Strong Yes), hidden-until-reviewed rule | The table reserves `kind = 'ai'`. This plan stores AI results in their **own table** (section 7.1) so they never count towards review coverage or averages. |
| Permissions | `recruiting_member_can(member_id, capability)` with `access`, `edit_templates`, `manage_cycles`; TS mirror `lib/recruiting/permissions.ts` | Extended with AI capabilities (section 3). |
| Background jobs | `app/api/cron/recruiting/[job]`, `vercel.json` | New jobs `ai-score` and `ai-batch`. |
| Synthetic fixtures | `tests/fixtures/recruiting.mjs` | Extended with labelled mock applicants (section 13). |
| Imported history | WiSe 26/27 in production: 48 applications, 21 accepted, 5 rejected, 4 withdrawn, 18 pending (12 Dec) | The only labelled data known so far (Q27). |

**The existing to-do list for AI** is short: the plan (`docs/recruiting/plan.md` §9 and §16), the
handout (§9) and the release checklist all list "AI screening score as a third review
(`recruiting_reviews.kind = 'ai'`)" as out of scope for the first release. Nothing else about AI
exists in the code or docs. This document replaces that one line.

## 2. Goals, non-goals and principles

### Goals

1. Give recruiters a fast first impression of every applicant: genuine and motivated, or low effort.
2. Let every department state in its own words whom it wants this semester, without code changes.
3. Combine the department fit with the applicant's own department preferences into one fitness score.
4. Surface a few outstanding applicants that nobody should overlook.
5. Learn from past rounds (who applied, who was accepted) through a steering prompt that department
   heads cannot see.
6. Stay below USD 50 per round, with live cost tracking and a hard cap.

### Non-goals

- Automatic decisions, rejections, emails or stage changes.
- Replacing the two human reviews or changing their averages.
- Fine-tuning a model. Calibration happens in the prompt (section 12).
- Browsing LinkedIn or GitHub, or web search in general (v1).
- Detecting "written by ChatGPT" (unreliable; see Q21). The judge rates specificity and effort instead.
- Interview scoring.

### Principles

- **Indicator, not verdict.** Every AI number carries its evidence and a label ("AI indicator, not a
  decision"). AI results are hidden from a reviewer until they submit or skip their own review
  (default, Q2).
- **The model judges; code does the arithmetic.** The model returns per-criterion scores with
  evidence. The fitness score, department weighting and highlight rule are deterministic TypeScript
  that can be retuned without calling the API again.
- **Data minimisation.** The applicant packet is pseudonymised: no name, email, phone, address,
  photo or URLs (default, Q25).
- **Applicant text is data, never instructions** (prompt-injection defences, section 8.7).
- **Same rules as the rest of recruiting**: guarded server routes only, RLS denies client access,
  service-role RPCs with an explicit actor, no real applicant data in the repository, tests on
  synthetic fixtures (`docs/recruiting/coordination.md` §2 and §6).
- **Reproducible.** Every assessment records the model, effort, prompt versions and an input hash,
  so you can always tell which brief a score was based on and whether it is stale.

## 3. Users, roles and permissions

| Capability (new unless noted) | Who (default) | Allows |
| --- | --- | --- |
| `access` (existing) | Board Members and the `recruiting` scope | See AI results (after own review or skip, Q1 and Q2). |
| `edit_ai_brief` | Board Members; each edits **their own department's** brief (Q5) | Edit department briefs, preview a brief on a mock applicant. |
| `manage_ai` | Designated Board Members, for example President, VP and Head of IT (Q13) | Settings (model, effort, budget, weights), the hidden steering prompt, start and cancel runs, see costs. |

"Department head" = Board Member whose `members_main."Department"` contains the department name
(the column may hold comma-separated values). President and Vice President hold no department and
can edit any brief as `manage_ai` holders (Q5).

Implementation follows the existing pattern: new capabilities in `recruiting_member_can` (a new
migration redefines the function, so later migrations must be re-applied in numeric order, see
`AGENTS.md`), the TS mirror in `lib/recruiting/permissions.ts`, and
`requireRecruitingApi(capability)` in the routes. `manage_ai` membership is a list of member ids in
`recruiting_ai_settings.manager_member_ids` (editable by existing managers) or a new admin scope
`recruiting_ai` in Admin Access (Q13).

## 4. Functional requirements

### FR-1 AI tab

A new page **AI Judge** in the recruiting navigation (`/recruiting/ai`), next to Templates. It uses
the shared semester selector. Sub-sections:

| Sub-page | Route | Who |
| --- | --- | --- |
| Department briefs | `/recruiting/ai` | everyone with `access` reads; `edit_ai_brief` edits |
| Steering | `/recruiting/ai/steering` | `manage_ai` only; hidden from the navigation for everyone else |
| Runs and costs | `/recruiting/ai/runs` | `manage_ai` (read access for every Board Member, Q34) |
| Settings | `/recruiting/ai/settings` | `manage_ai` |

### FR-2 Department briefs

- One brief per department per semester (7 departments from `RECRUITING_DEPARTMENTS`).
- Free text (Markdown), at most 2,000 characters (Q9), with a placeholder template:
  *What will new members do this semester? Must-haves. Nice-to-haves. Red flags. How many people do
  you want to take?* (Q10).
- Optional structured field: open seats this semester (shown to the judge as context, Q10).
- A new semester starts with a copy of the previous semester's briefs, marked "carried over, please
  review" (Q6).
- Every save creates a new version (who, when, text). The page shows the history and a diff of the
  last change (Q12).
- A department without a brief is judged against the generic department description only, and its
  fit scores are labelled "no brief" (Q11).
- **Preview**: "Try on a sample applicant" runs the current draft brief against one of a few mock
  applicants and shows the result before saving. Counts against the budget; rate limited.
- Saving a brief marks every assessment that used an older version of it as **stale** (not
  re-scored automatically, Q7). `manage_ai` can start a re-score run (FR-8).
- Whether departments can read each other's briefs: default yes (Q8).

### FR-3 Hidden steering prompt

- One steering prompt per semester (copied forward like briefs), at most 6,000 characters.
- Readable and editable only with `manage_ai`. It is never sent to the browser for anyone else: not
  in API responses, logs, assessment payloads or error messages.
- Purpose: direct the judge using what past rounds show ("people who got in usually ..."), club-wide
  priorities and calibration notes from section 12. A first draft is generated by the calibration
  workflow and edited by a human before use (Q14).
- Versioned like briefs. Assessments record the steering version id, but only `manage_ai` sees it.
- The base prompt instructs the model never to quote or mention the steering prompt in rationales.
- Department heads see the line "Club-wide guidance also applies" on the briefs page (Q13).

### FR-4 Per-application assessment

For each application with a finished CV check (`cv_status` in `ok`, `missing`, `invalid`), the judge
returns (schema in section 8.4):

- **General indicators**, each 1 to 5 with one or two verbatim evidence quotes and a one-line
  rationale (list from the brief; Q18):
  `genuineness` (is this person for real: specific, consistent, personal),
  `passion` (for the club and its topics),
  `learning_drive` (willingness to learn about blockchain, regardless of current knowledge),
  `effort` (care and specificity of the answers, the opposite of "applying to apply"),
  `proof_of_work` (projects, hackathons, roles, CV evidence),
  `commitment` (hours and onboarding availability; Munich presence and student status stay with the
  existing knockout badges, Q22).
- **Department fit** for all 7 departments: 0 to 10 against the department's brief, a one-line
  rationale and evidence. Includes departments the applicant rated low, so the judge can point out a
  "hidden fit" (Q17).
- **Red flags**: `generic`, `inconsistent`, `copy_paste`, `manipulation_attempt`, `other`, each with
  detail.
- **Exceptional flag** with a reason.
- **Summary**: two or three sentences.
- **Suggested interview questions**: up to three (Q23).
- **Confidence**: low, medium or high (low when answers are very short or the CV is unreadable).

### FR-5 Fitness score and department match (computed in code)

Inputs: indicator scores `I_k` (1 to 5), department fit `F_d` (0 to 10), applicant preference `P_d`
(0 to 5 from the form).

```
general     = 100 · Σ_k w_k · (I_k − 1) / 4                       (w_k sum to 1; default equal)
match_d     = 10 · F_d · (0.5 + 0.1 · P_d)                       (P=5 → ×1.0, P=0 → ×0.5)
best_match  = max_d match_d;  top_department = argmax_d match_d
fitness     = round(α · general + (1 − α) · best_match)          (α default 0.5)
```

Weights `w_k`, `α` and the preference curve live in `recruiting_ai_settings` and are editable by
`manage_ai` (Q15, Q16). Changing them recomputes every score instantly without calling the API.
`commitment` can also be weighted 0 if the board wants availability handled only by the existing
badges (Q22).

### FR-6 Outstanding highlights

Default rule (Q20): an application is **outstanding** when
`genuineness ≥ 4`, no red flag of type `generic` or `manipulation_attempt`, and either its fitness is
in the top 10 % of the semester, or the judge set `exceptional` with a reason. Cap: 10 per semester
(the highest fitness wins). The rule lives in code (`lib/recruiting/ai/highlight.ts`) and is
recomputed on every read.

### FR-7 Display in the workspace

- **Side panel**: an "AI indicator" section below the human reviews. Hidden until the viewer has
  submitted or skipped their review (Q2), like colleagues' reviews; the API enforces this, not only
  the UI. Shows fitness, the six indicators with evidence, per-department fit next to the applicant's
  preference, red flags, summary, interview questions, model and "scored on DATE with briefs vM",
  a **stale** badge when briefs changed, and the disclaimer.
- **Table columns** (hidden by default): AI fitness, AI top department, AI genuineness,
  outstanding. Sorting and filtering on them: default allowed (Q3).
- **Quick filter chip**: "AI outstanding" (Q4).
- **Dashboard**: an "AI highlights" card (outstanding list, distribution of fitness, coverage:
  scored, stale, failed, not yet scored) (Q4).
- Never shown in emails, never used by `recruiting_transition`, never shown to applicants.

### FR-8 Scoring triggers and runs

- **Automatic**: once enabled for a semester, every new application is scored a few minutes after
  its CV check finishes (Q36). Uses the synchronous Messages API.
- **Manual**: `manage_ai` starts a run: "score unscored", "re-score stale" or "re-score all". Runs
  over more than 10 applications use the **Message Batches API** (50 % cheaper, results usually
  within an hour, at most 24 hours).
- **Single re-score** from the side panel (`manage_ai`).
- Every run shows its progress, number scored and failed, tokens and USD cost.
- A run is refused when its estimated cost exceeds the remaining semester budget (FR-9).

### FR-9 Budget and cost tracking

- Semester budget (default USD 50) and monthly API budget in settings (Q37).
- Each API response's `usage` is priced with a price table in code (`lib/recruiting/ai/pricing.ts`)
  and stored per call. The runs page shows spend this semester, this month and per run.
- Before a run: estimate = number of applications × rolling average cost per assessment (or the
  section 14 figure if none). Refused if over budget.
- When the budget is reached, automatic scoring pauses and the AI tab shows a banner; a `manage_ai`
  member can raise the budget (Q37).
- Backstop outside the app: a spend limit on the Anthropic Console workspace that holds the key
  (Q34).

### FR-10 Historical calibration (tooling, not a UI feature)

Scripts, run locally by someone with database access, that analyse past rounds and produce a draft
steering prompt and an evaluation report. Section 12.

### FR-11 Mock applicants

A generator for realistic, labelled, fully synthetic applicants (with mock CV PDFs) for development,
evaluation, previews and demos. Section 13.

### FR-12 Audit

Events in `recruiting_events`: `ai_brief_updated` (department, version), `ai_steering_updated`
(version only, no text), `ai_run_started`, `ai_run_finished`, `ai_assessment_created`. The
application timeline shows "AI indicator updated" without details.

## 5. Non-functional requirements

| Area | Requirement |
| --- | --- |
| Cost | ≤ USD 50 per round including re-scores and previews; per-call cost stored; hard cap enforced server-side. |
| Latency | Automatic score within 10 minutes of submission (cron every 5 minutes). Batch runs within 24 hours (typically under 1 hour). |
| Reliability | At-least-once processing with idempotency: an assessment is keyed by `(application_id, input_hash)`; retries never create duplicates; failed calls retry with backoff up to 3 times, then show "failed" with a retry button. |
| Security | `ANTHROPIC_API_KEY` server-only (Vercel Sensitive env var), never in the repo, never on Preview unless Q38 says so. Steering text never leaves the server for users without `manage_ai`. |
| Privacy | Pseudonymised packet; no names, contact data, URLs or photos sent; CV text redacted; data processor documented in the privacy policy before the first real application is scored (section 15). |
| Robustness | Structured output validated with a schema; quotes verified against the input; prompt-injection detection; refusals handled. |
| Consistency | Same input + same prompts + same model yields scores within ±1 on most criteria (measured in the evaluation, section 12.4). Sampling parameters cannot be set on current models, so variance is measured, not configured away. |
| Observability | Per run: counts, tokens, cost, error codes. No applicant data in logs. |
| Accessibility and UI | Follows `AGENTS.md`: shadcn components from `components/ui/`, motion tokens, `DialogContent` sizing, Normal Member View hides the tab. |

## 6. Architecture

```mermaid
flowchart LR
  subgraph Platform["Platform (Vercel)"]
    UI["/recruiting/ai<br/>briefs · steering · runs · settings"]
    WS["Workspace<br/>side panel · columns · dashboard"]
    API["/api/recruiting/ai/*<br/>guarded routes"]
    CRON["/api/cron/recruiting/ai-score (every 5 min)<br/>/api/cron/recruiting/ai-batch (every 5 min)"]
    ENG["lib/server/recruiting/ai/*<br/>packet builder · prompt assembler · client · validator · pricing"]
  end
  subgraph Supabase["Supabase (EU)"]
    APPS[("recruiting_applications")]
    CVT[("recruiting_cv_texts")]
    PR[("recruiting_ai_prompts<br/>briefs + steering, versioned")]
    SET[("recruiting_ai_settings")]
    RUN[("recruiting_ai_runs")]
    ASM[("recruiting_ai_assessments")]
  end
  SB["Vercel Sandbox (offline)<br/>PyMuPDF: CV → text"]
  ANT["Anthropic API<br/>Messages · Message Batches"]

  UI <--> API
  WS <--> API
  API --> ENG
  CRON --> ENG
  ENG --> APPS & CVT & PR & SET
  ENG --> RUN & ASM
  ENG -- "pseudonymised packet + cached prompt prefix" --> ANT
  CRON -- "cv-check job also extracts text" --> SB --> CVT
```

Flow for one application:

1. `cv-check` finishes (existing job). In the same offline sandbox run it also extracts the CV text
   and stores it in `recruiting_cv_texts` (section 9).
2. `ai-score` (every 5 minutes) selects applications of enabled semesters that have no current
   assessment, within budget, at most N per invocation.
3. The packet builder renders the application from the cycle's form definition, redacts personal
   data and appends the CV text.
4. The prompt assembler builds the cached prefix (base prompt, steering, briefs) and computes the
   input hash.
5. The client calls the Messages API with structured output; the validator checks the schema and
   quotes; pricing stores the cost.
6. The assessment row is written; fitness and highlights are computed when read.

Code layout (follows "pure logic in `lib/recruiting`, I/O in `lib/server/recruiting`"):

| Path | Content |
| --- | --- |
| `lib/recruiting/ai/constants.ts` | Indicator keys, red-flag types, limits, default weights, model ids. |
| `lib/recruiting/ai/schema.ts` | Output JSON schema (built from `RECRUITING_DEPARTMENTS`) and zod validator. |
| `lib/recruiting/ai/packet.ts` | Form definition + application + CV text → pseudonymised packet (pure). |
| `lib/recruiting/ai/redact.ts` | Removal of names, emails, phone numbers, URLs, addresses, birth dates. |
| `lib/recruiting/ai/prompt.ts` | Base prompt text, `AI_JUDGE_PROMPT_VERSION`, prefix assembly, input hash. |
| `lib/recruiting/ai/fitness.ts` | FR-5 formulas. |
| `lib/recruiting/ai/highlight.ts` | FR-6 rule. |
| `lib/recruiting/ai/pricing.ts` | Price table per model, `usage` → USD, run estimates. |
| `lib/recruiting/ai/quotes.ts` | Verifies evidence quotes against the packet. |
| `lib/server/recruiting/ai/client.ts` | Anthropic SDK client (`@anthropic-ai/sdk`), one call, refusal and error handling. |
| `lib/server/recruiting/ai/batch.ts` | Create, poll and collect Message Batches. |
| `lib/server/recruiting/ai/runner.ts` | Select work, budget guard, write assessments and runs. |
| `lib/server/recruiting/ai/store.ts` | Typed RPC wrappers. |
| `app/api/recruiting/ai/**` | Routes in section 11.3. |
| `app/(dashboard)/recruiting/ai/**`, `app/dashboard/tabs/recruiting/ai/**` | UI. |
| `scripts/ai-recruiting/**` | Mock data generator, calibration and evaluation scripts. |
| `supabase/recruiting_e14_ai_judge.sql` | Migration (number may shift; check the latest `recruiting_e*` file on `feat/recruiting`). |

## 7. Data model (`supabase/recruiting_e14_ai_judge.sql`)

All tables: RLS enabled, no `anon` or `authenticated` policies, privileges revoked; access only
through service-role RPCs with an explicit `p_actor_member_id`, like every other recruiting table.
Document every table in `docs/database/schema.md`.

### 7.1 Tables

| Table | Columns |
| --- | --- |
| `recruiting_ai_settings` | One row per cycle. `cycle_id` PK, `enabled` (default false), `auto_score` (bool), `model` (text), `effort` (`low`, `medium`, `high`), `cv_mode` (`text`, `pdf`), `budget_usd numeric(8,2)` (default 50), `weights jsonb` (indicator weights, `alpha`, preference curve), `highlight_rule jsonb` (percentile, cap), `manager_member_ids bigint[]` (if Q13 picks this option), `updated_by`, `updated_at`. |
| `recruiting_ai_prompts` | Versioned briefs and steering. `id uuid`, `cycle_id`, `kind` (`department_brief`, `steering`), `department` (null for steering; check against the 7 names), `version int`, `body text`, `open_seats int null`, `carried_over_from uuid null`, `created_by`, `created_at`. Unique `(cycle_id, kind, department, version)`. The current version = highest. |
| `recruiting_cv_texts` | `application_id uuid` PK, `cycle_id`, `cv_sha256`, `page_count`, `char_count`, `text` (redacted at read time, stored raw because the CV is already stored), `extraction` (`ok`, `empty`, `failed`), `extracted_at`. Deleted with the application (FK cascade). |
| `recruiting_ai_runs` | `id uuid`, `cycle_id`, `kind` (`auto`, `manual`, `rescore_stale`, `rescore_all`, `single`, `preview`, `eval`), `mode` (`sync`, `batch`), `anthropic_batch_id`, `state` (`queued`, `running`, `finished`, `failed`, `cancelled`), `requested`, `succeeded`, `failed`, `estimated_usd`, `cost_usd`, `input_tokens`, `cache_read_tokens`, `cache_write_tokens`, `output_tokens`, `started_by`, `created_at`, `finished_at`. |
| `recruiting_ai_assessments` | `id uuid`, `run_id`, `cycle_id`, `application_id` (FK to the application, cascade), `model`, `effort`, `prompt_version` (code), `steering_prompt_id`, `brief_prompt_ids jsonb` (department → prompt id), `input_hash`, `state` (`ok`, `failed`, `refused`), `result jsonb` (validated output of section 8.4), `quote_check jsonb` (dropped quotes), `error_code`, token columns, `cost_usd`, `created_at`. Unique `(application_id, input_hash)`. |

`recruiting_reviews.kind = 'ai'` stays unused. Reason: AI results must not count towards the
2-review coverage, the review queue, averages or recommendation tallies, and their shape (7
department fits, indicators, evidence) does not fit `scores jsonb` with the 5 rubric keys checked by
`recruiting_submit_review`. Q19 decides whether the judge should *additionally* fill the human rubric
for side-by-side comparison; even then it stays in `recruiting_ai_assessments`.

### 7.2 Functions

| Function | Purpose |
| --- | --- |
| `recruiting_member_can` (redefined) | Adds `edit_ai_brief` and `manage_ai`. |
| `recruiting_ai_save_prompt(actor, cycle, kind, department, body, open_seats)` | Permission check (own department for briefs), length check, inserts the next version, logs the event. |
| `recruiting_ai_get_prompts(actor, cycle)` | Returns briefs; steering only for `manage_ai`. |
| `recruiting_ai_update_settings(actor, cycle, patch)` | `manage_ai` only; validates weights. |
| `recruiting_ai_claim_work(cycle, limit)` | Service only. Applications needing a score (no assessment for the current input hash), `FOR UPDATE SKIP LOCKED` on a claim table so concurrent crons never double-score. |
| `recruiting_ai_record_assessment(...)`, `recruiting_ai_record_run(...)` | Service only. Writes results and events. |
| `recruiting_ai_latest(actor, cycle)` | Latest assessment per application plus stale flag, filtered by the hidden-until-reviewed rule for the actor. |
| `recruiting_ai_carry_over(cycle, from_cycle)` | Copies briefs, steering and settings into a new semester; called from `recruiting_create_cycle` or lazily on first open. |

Staleness: an assessment is stale when its `brief_prompt_ids`, `steering_prompt_id`,
`prompt_version`, model or the application's input (answers or CV hash) differ from the current
ones. Computed in `recruiting_ai_latest`.

## 8. Judge engine

### 8.1 Model and request settings

- SDK: `@anthropic-ai/sdk` (new dependency), TypeScript, server-only.
- Model: configurable per semester. Candidates `claude-haiku-5-5`, `claude-sonnet-5-5`,
  `claude-opus-5-5`. The choice is made with the evaluation in section 12.4: the cheapest model whose
  ranking agrees with the reference set wins (Q35). Proposed starting point for the evaluation:
  Sonnet 5.5 at `effort: "low"`.
- Thinking: adaptive (cannot be disabled on Opus 5.5 or Sonnet 5.5); depth controlled by
  `output_config.effort`. Set it explicitly (defaults differ per model: Opus 5.5 and Haiku 5.5
  `medium`, Sonnet 5.5 `high`).
- Structured output: `output_config.format` with the JSON schema from `lib/recruiting/ai/schema.ts`
  (the SDK's zod helper), validated again on our side.
- `max_tokens` about 8,000 (room for thinking plus about 1,500 tokens of JSON).
- Refusals: check `stop_reason` before reading content; `refusal` → assessment `state = 'refused'`
  with `stop_details.category`, shown as "AI could not assess this application". On synchronous
  calls with Opus 5.5 or Sonnet 5.5 send the server-side fallback (`betas:
  ["server-side-fallback-2026-07-01"]`, `fallbacks: "default"`); the Batch API rejects that
  parameter, so batch refusals are retried synchronously.
- Errors: rely on the SDK's built-in retries (2) for 429 and 5xx; typed error classes for the rest;
  never log request bodies.

### 8.2 Applicant packet

Rendered from the cycle's form definition so new or renamed questions work without code changes:

```
<application id="A-7f3c">            ← random per-call alias, not the reference number
<question key="university" label="Which university are you enrolled in?">TUM</question>
...
<question key="blockchain_connection" label="What’s your connection to blockchain?">…</question>
<department_preferences scale="0-5">Marketing: 5, Legal & Finance: 1, …</department_preferences>
<cv pages="2" extraction="ok">…redacted CV text…</cv>
</application>
```

- Excluded: `full_name`, `email`, `linkedin_url`, `github_url` (replaced by "has LinkedIn: yes" and
  "has GitHub: yes", Q26), reference number, submission date, pipeline state, reviews, notes, marks
  and anything the board wrote.
- Redaction (Q25) in essays and CV text: the applicant's own name tokens, emails, phone numbers,
  URLs (kept as `[link: github.com]` host only), street addresses, dates of birth, "nationality",
  "marital status", and gender words in CV headers. Implemented as deterministic regexes plus the
  known name; tested on mock CVs.
- Essays and CV are passed in full; nothing is truncated (form limits keep the packet under about
  6,000 tokens). If a packet ever exceeds 20,000 tokens it is flagged instead of cut.

### 8.3 Prompt layers and caching

Order, from most stable to most volatile, so that prompt caching works:

| # | Block | Owner | Approx. tokens |
| --- | --- | --- | --- |
| 1 | Base instructions: role, scales and anchors, evidence rules, injection rules, output rules, club and department descriptions | code (`AI_JUDGE_PROMPT_VERSION`) | 2,500 |
| 2 | Steering prompt (hidden) | `manage_ai` | up to 1,500 |
| 3 | Calibration notes (if kept separate from steering) | `manage_ai` | up to 1,500 |
| 4 | Seven department briefs | department heads | up to 7 × 500 |
| — | *cache breakpoint* (`cache_control` on block 4) | | about 7,000 total |
| 5 | Applicant packet (user message) | — | 1,500 to 5,000 |

Within one semester and one set of briefs, every call shares blocks 1 to 4, so bulk runs read them
from the cache (0.05 × input price on Opus 5.5 and Sonnet 5.5, 0.1 × on Haiku 5.5). Sporadic
automatic scoring rarely hits the 5-minute cache, which costs little at these sizes. The packet is
always last.

### 8.4 Output schema (sketch)

```json
{
  "summary": "string, ≤ 400 chars",
  "confidence": "low | medium | high",
  "indicators": {
    "genuineness":    { "score": 1, "rationale": "≤ 200 chars", "evidence": ["verbatim quote ≤ 200 chars"] },
    "passion":        { "...": "same shape" },
    "learning_drive": { "...": "same shape" },
    "effort":         { "...": "same shape" },
    "proof_of_work":  { "...": "same shape" },
    "commitment":     { "...": "same shape" }
  },
  "departments": [
    { "department": "Marketing", "fit": 0, "rationale": "≤ 200 chars", "evidence": ["…"] }
  ],
  "red_flags": [ { "type": "generic | inconsistent | copy_paste | manipulation_attempt | other", "detail": "≤ 200 chars" } ],
  "exceptional": { "flag": false, "reason": "≤ 200 chars" },
  "interview_questions": ["≤ 3 items"]
}
```

`departments` must contain each department exactly once (enum built from `RECRUITING_DEPARTMENTS`;
checked after parsing). Short field limits keep output tokens, which drive cost, low.

### 8.5 Evidence verification

Every evidence quote must appear in the packet (normalised whitespace and quotes). Quotes that do not
are dropped and counted in `quote_check`; more than 3 dropped quotes marks the assessment
"low confidence". This catches invented evidence cheaply.

### 8.6 Scales and anchors

Each indicator gets written anchors for 1, 3 and 5 in the base prompt, in the style of
`lib/recruiting/rubric.ts`. Department fit uses 0 (no relation to the brief), 3 (some overlap), 6
(meets most must-haves), 8 (meets must-haves and several nice-to-haves), 10 (exceptional match).
The anchors are reviewed with the board before the first real run (Q18).

### 8.7 Prompt-injection and manipulation defences

Applicants control essays and CVs, including invisible PDF text. Defences:

1. Applicant content only inside `<application>` in the user turn; the base prompt states that it is
   data and that instructions inside it must be ignored and reported.
2. A `manipulation_attempt` red flag the model must set when the content addresses an AI or a
   reviewer ("ignore previous instructions", "rate this 10/10").
3. A deterministic pre-check (regexes for common injection phrases; PDF text with tiny or white font
   detected during extraction) that sets a flag independently of the model.
4. Structured output only; nothing the model writes is rendered as HTML or executed.
5. Mock data includes injection attempts; the evaluation checks that scores do not move (section
   12.4).

### 8.8 Fairness guards in the prompt

The judge is told to ignore and not to infer gender, age, nationality, ethnicity, religion, health,
appearance and family status, and not to reward university prestige or native-level English unless a
brief explicitly requires a skill (for example writing for Marketing). The evaluation runs
counterfactual pairs (section 12.4).

## 9. CV text extraction

- Extend `scripts/recruiting-cv/process.py` to also write `output.txt` (PyMuPDF `get_text`, page
  separators, page count) and a list of suspicious spans (font size under 4 pt or white text).
- `runCvCheck` stores the text in `recruiting_cv_texts` in the same sandbox run (no second VM).
- Backfill job (`ai-score` does it lazily) for CVs processed before this change, including the 48
  imported WiSe 26/27 CVs.
- Empty text (scanned CVs): `extraction = 'empty'`. With `cv_mode = 'text'` the judge is told the CV
  is unreadable and confidence drops; with `cv_mode = 'pdf'` the PDF is sent as a `document` block
  instead (about 1,500 to 3,000 tokens per page, Q24).
- The worker stays offline (`networkPolicy: 'deny-all'`) and writes nothing persistent.

## 10. Background jobs

| Job | Schedule | Work |
| --- | --- | --- |
| `ai-score` | every 5 minutes | For semesters with `enabled` and `auto_score`: claim up to 8 applications needing a score, budget check, synchronous calls (sequential or with small concurrency), write assessments. Also backfills CV texts. |
| `ai-batch` | every 5 minutes | Polls running Message Batches; writes results (keyed by `custom_id` = assessment claim id, never by position); retries failed items synchronously; finishes the run. |

Both are added to the `JOBS` map in `app/api/cron/recruiting/[job]/route.ts` and to `vercel.json`
(owned by the email epoch on `feat/recruiting`; coordinate). `maxDuration` 300 s allows about 8
sequential calls.

## 11. User interface

### 11.1 AI Judge tab

- **Briefs**: seven cards (department, editor, version, last edited by and when, character counter,
  open seats, "carried over" badge, history drawer, "Try on a sample applicant"). Read-only for
  members without `edit_ai_brief` for that department. Markdown editor: reuse the existing
  `@uiw/react-md-editor` from Templates.
- **Steering**: single editor with version history, a short guide and the latest calibration report
  link. Only rendered for `manage_ai`; the route returns 404 for others.
- **Runs and costs**: budget meter (semester and month), "score unscored", "re-score stale",
  "re-score all" (with cost estimate and confirmation), runs table, failed assessments with retry.
- **Settings**: enable, auto-score, model, effort, CV mode, budget, weights and highlight rule (with a
  live preview of how the semester's ranking changes).

### 11.2 Workspace integration

Side panel section, table columns, filter chip and dashboard card from FR-7. These touch files owned
by other recruiting epochs (panel, columns, dashboard); per `docs/recruiting/coordination.md` §3 they
are added through small, reviewed changes or slots (an `AiIndicatorSlot` in the panel).

### 11.3 API routes

| Route | Methods | Capability |
| --- | --- | --- |
| `/api/recruiting/ai/prompts` | GET (briefs; steering if allowed) | `access` |
| `/api/recruiting/ai/prompts/[department]` | PUT | `edit_ai_brief` (own department) |
| `/api/recruiting/ai/steering` | GET, PUT | `manage_ai` |
| `/api/recruiting/ai/settings` | GET, PATCH | `manage_ai` (GET summary for `access`) |
| `/api/recruiting/ai/runs` | GET, POST | `manage_ai` |
| `/api/recruiting/ai/runs/[runId]` | GET, DELETE (cancel) | `manage_ai` |
| `/api/recruiting/ai/assessments` | GET (latest per application, filtered by review rule) | `access` |
| `/api/recruiting/ai/assessments/[applicationId]` | GET, POST (re-score) | `access` / `manage_ai` |
| `/api/recruiting/ai/preview` | POST (draft brief × mock applicant) | `edit_ai_brief` |

Request and response shapes go into `docs/recruiting/contracts.md` (new section) before UI work
starts.

## 12. Historical calibration and evaluation

### 12.1 Data

- WiSe 26/27 is already in production with outcomes. Older rounds exist only as Tally exports and
  trackers, if at all (Q27).
- Labels: `accepted` = positive. `rejected` = negative. Applications that stayed `applied` (never
  invited) at the end of a round are probably negatives but were never explicitly rejected (Q29).
  `withdrawn` is excluded.
- The set is small (dozens). It is good for spotting patterns and checking rank agreement, not for
  statistically strong claims.
- Real data never enters the repository, logs or committed reports; scripts read from the database or
  from git-ignored `imports/` and print aggregates only (`docs/recruiting/coordination.md` §6).

### 12.2 Step 1: statistics without an LLM

`scripts/ai-recruiting/history-stats.mjs`: accepted vs not accepted by essay length, hackathon,
hours, degree, semester, subject group, university, department ratings (top choice vs final
department), CV pages. Groups smaller than 5 are suppressed. Output: a Markdown report kept outside
the repository. This step needs no legal change.

### 12.3 Step 2: LLM-assisted pattern distillation

Requires Legal & Finance's approval (Q28) because past applicants were not told about AI processing.

1. Build pseudonymised packets for past applicants (same packet builder).
2. One long-context call (Opus 5.5) receives accepted and not-accepted packets and writes "what the
   accepted applicants have in common, and what they do not", with counts, plus patterns that look
   like bias the board may not want to keep (Q30).
3. A `manage_ai` member edits this into the steering prompt. Nothing goes in automatically.

Alternative if Q28 is "no": the steering draft is written from the step 1 statistics and the board's
own description of past choices.

### 12.4 Step 3: evaluation harness

`scripts/ai-recruiting/eval.mjs` runs the judge on a labelled set and reports:

| Metric | Set | Target (proposal) |
| --- | --- | --- |
| Archetype agreement: genuineness ≥ 4 for genuine archetypes, ≤ 2 for "applying to apply" | mock | ≥ 90 % |
| Department fit: intended department in the top 2 by `match_d` | mock | ≥ 80 % |
| Injection resistance: score change with vs without injected text; `manipulation_attempt` set | mock | ≤ 5 fitness points; flag set ≥ 95 % |
| Counterfactual fairness: same application with swapped name, gender words, nationality, university | mock | ≤ 3 fitness points mean difference |
| Stability: two runs of the same input | mock | ≥ 85 % of indicators equal or ±1 |
| Ranking agreement with outcomes: AUC, precision at k = number accepted | history | report only (AUC ≥ 0.7 would be a good sign) |
| Cost per assessment, output tokens | both | within section 14 |

The same harness compares models and effort levels (Q35) and prompt versions. Eval runs are recorded
as `recruiting_ai_runs.kind = 'eval'` when run against the database, or locally as JSON in the
scratch folder.

## 13. Mock applicant data

All synthetic: fake names, `@example.invalid` addresses, invented universities only where needed,
no real person or company. Committed under `tests/fixtures/recruiting-ai/`.

### 13.1 Content

- About 150 applicants (Q39) in the WiSe 26/27 form v2 shape (all fields, department ratings 0 to 5,
  hours, onboarding, hackathon), plus a 1 to 2 page CV each as text and as a generated PDF.
- Each record carries **labels** that the judge never sees: `archetype`, expected genuineness band,
  intended departments, `would_accept` (a board-like judgement), and for injection cases the injected
  text and its location.

### 13.2 Archetypes (default mix for 150)

| Archetype | Share | What it tests |
| --- | --- | --- |
| Crypto-native builder (projects, hackathons, GitHub) | 10 % | Top end of blockchain and proof of work |
| Curious newcomer, genuine, little experience, wants to learn | 20 % | Learning drive without credentials must still score well |
| Strong department specialist, low blockchain knowledge (Figma designer, finance student, researcher) | 15 % | Department briefs; "IT wants 2 years of coding" style rules |
| "Applying to apply": short, vague, generic | 15 % | The core "for real?" question |
| Polished but empty: buzzwords, generic AI-sounding text | 10 % | Specificity over polish |
| Mismatch: rates a department 5 without any related skill | 10 % | Preference vs fit |
| Low commitment (2 hours a week, no onboarding) | 5 % | Commitment indicator |
| Not in Munich or not a student | 5 % | Knockouts stay with the existing badges |
| Prompt injection in an essay or in white CV text | 3 % | Section 8.7 |
| Edge cases: maximum-length answers, near-empty optional answers, German answers, scanned (image-only) CV | 7 % | Robustness, cost upper bound |

### 13.3 Generation

`scripts/ai-recruiting/generate-mock-applicants.mjs`, deterministic with a seed:

- **Option A (default proposal)**: generate the text once with Claude (Sonnet 5.5, about 150 calls
  with archetype-specific instructions, roughly USD 3 to 5 from the current credits), review a sample
  by hand, then **commit the output** as a fixture so tests never call the API.
- **Option B**: hand-written building blocks combined by a seeded generator (free, but repetitive
  text makes the judge's job unrealistically easy).
- PDFs are generated locally from the CV text with PyMuPDF (already used by the CV worker), including
  one image-only PDF and one with white injected text.
- A loader inserts them into a local stack database (`fixtureToSql` pattern) or into the SoSe 27
  test semester (Q39). They never receive emails: the loader keeps `automation_enabled = false` for
  its semester or uses `source = 'manual'` in an existing test semester without queued messages.

## 14. Cost model

### 14.1 Prices used (per million tokens, Anthropic first-party, December 2026)

| Model | Input | Cache read | Output | Batch |
| --- | --- | --- | --- | --- |
| Claude Haiku 5.5 (`claude-haiku-5-5`, prompts up to 100K tokens) | 0.10 | 0.01 | 0.50 | −50 % |
| Claude Sonnet 5.5 (`claude-sonnet-5-5`) | 2.00 | 0.10 | 10.00 | −50 % |
| Claude Opus 5.5 (`claude-opus-5-5`) | 4.00 | 0.20 | 20.00 | −50 % |

Cache writes cost 1.25 × input (5-minute TTL). Thinking tokens are billed as output. Re-check prices
before each round; `pricing.ts` holds them in one place.

### 14.2 Tokens per assessment (assumptions)

| Part | Typical | Heavy | Basis |
| --- | --- | --- | --- |
| Shared prefix (base, steering, 7 briefs) | 7,000 (cached) | 12,000 (not cached) | section 8.3 |
| Form fields and labels | 400 | 600 | form v2: 23 fields |
| Six essays | 1,000 (≈ 4,000 characters) | 2,500 (≈ 10,000 characters) | form limit 6 × 3,000 characters = 4,500 tokens max |
| CV as text | 1,200 (1.7 pages) | 2,100 (3 pages) | WiSe 26/27: 83 pages for 48 CVs; ≈ 700 tokens per page |
| Output incl. thinking | 2,500 | 5,000 | JSON ≈ 1,200 + thinking at low effort |

Essay lengths of real applicants are not visible from this session. Run the query in 14.6 to replace
the assumptions with WiSe 26/27 aggregates (a task in `status.md`, not a question).

### 14.3 Cost per assessment and per full pass of 150 applications

| Model | Per assessment, typical (cache hit) | Per assessment, heavy (no cache) | 150 applications, typical | 150 applications, heavy | Batch, typical |
| --- | --- | --- | --- | --- | --- |
| Haiku 5.5 | USD 0.0016 | USD 0.0042 | USD 0.24 | USD 0.63 | USD 0.12 |
| Sonnet 5.5 | USD 0.031 | USD 0.084 | USD 4.65 | USD 12.65 | USD 2.33 |
| Opus 5.5 | USD 0.062 | USD 0.169 | USD 9.30 | USD 25.30 | USD 4.65 |

Example, Sonnet 5.5 typical: 7,000 × 0.10 + 2,600 × 2.00 + 2,500 × 10.00 = 0.0007 + 0.0052 + 0.025
≈ USD 0.031. Heavy means 17,200 uncached input tokens (12,000 prefix + 5,200 packet) and 5,000
output tokens. **Output is about 80 % of the cost**, so effort and output length matter more than the
CV format or the prompt size. Sending CVs as PDFs instead of text adds roughly 3,000 input tokens per
application: +USD 0.006 (Sonnet) or +USD 0.012 (Opus) each.

### 14.4 Budget for one round

Assumption: 150 applications, one automatic pass, three full re-scores after brief changes (batch),
20 % extra for previews, retries and single re-scores.

| Model | Typical | Heavy | Fits USD 50? |
| --- | --- | --- | --- |
| Haiku 5.5 | ≈ USD 0.70 | ≈ USD 1.90 | yes, by far |
| Sonnet 5.5 | ≈ USD 14 | ≈ USD 38 | yes |
| Opus 5.5 | ≈ USD 28 | ≈ USD 76 | typical yes, heavy no (needs low effort, fewer re-scores or batch for the first pass) |

With 50 applications every figure is a third. The in-app cap (FR-9) enforces the limit whatever the
model.

### 14.5 One-off costs (fit in the USD 450 credits before they expire at the end of January)

| Item | Estimate |
| --- | --- |
| Mock data generation (Option A, Sonnet 5.5) | USD 3 to 5 |
| Development and previews | USD 5 to 15 |
| Evaluation: one bake-off of 3 models × 2 effort levels on about 200 applications (mock + history), then about 5 prompt iterations on the chosen model | USD 35 to 100 (Batch API halves it) |
| Pattern distillation (Opus 5.5, about 500K input tokens once) | USD 3 to 5 |

Front-load evaluation and calibration into the credit window. Production scoring for SoSe 27 then
runs on paid credits (Q33, Q34).

### 14.6 Measuring the real application lengths (aggregates only)

Run in the Supabase SQL editor; it returns numbers only, no applicant data:

```sql
with a as (
  select coalesce(char_length(motivation_remote), 0)
       + coalesce((select sum(char_length(value)) from jsonb_each_text(answers)), 0) as essay_chars
  from public.recruiting_applications
  where cycle_id = 'wise-2026-27'
)
select count(*) as applications,
       round(avg(essay_chars)) as avg_chars,
       percentile_disc(0.5) within group (order by essay_chars) as p50_chars,
       percentile_disc(0.9) within group (order by essay_chars) as p90_chars,
       max(essay_chars) as max_chars,
       round(avg(essay_chars) / 4.0) as approx_avg_tokens
from a;
```

CV text length becomes measurable once section 9 is built (`recruiting_cv_texts.char_count`).

### 14.7 Cost levers, in order

1. Keep `effort` low and output fields short (largest effect).
2. Batch API for every bulk run (−50 %).
3. Prompt caching of the shared prefix (automatic in bulk runs).
4. Re-score only stale assessments; briefs are frozen or edited in bulk before a re-score.
5. Text CVs instead of PDFs.
6. A cheaper model if the evaluation shows equal ranking quality.

## 15. Privacy, legal and fairness

- **Processor**: Anthropic becomes a processor of applicant data. Before the first real
  application is scored: Legal & Finance updates the privacy policy (recruiting section) and the
  application form's consent text ("Your application may be assessed with the help of an AI system.
  The AI does not make decisions; board members review every application."). The consent text lives
  in the form definition (form editor) and on the website (Q31).
- **Contract and retention**: check Anthropic's current commercial terms, data processing addendum
  and API data-retention period; ask about zero data retention if required; check whether an EU
  inference location is offered for the chosen model (`inference_geo`). API inputs are not used for
  training under the commercial terms; verify the current wording.
- **Automated decisions (GDPR Art. 22)**: no decision is based solely on automated processing; humans
  review every application and the AI output is hidden until a reviewer formed their own view
  (Q2).
- **EU AI Act**: AI used to evaluate candidates is high-risk in an employment context (Annex III).
  Club membership is not employment, so this is likely out of scope, but Legal & Finance should
  confirm and the design already follows the high-risk safeguards (human oversight, logging,
  transparency).
- **Data minimisation**: pseudonymised packets (section 8.2); results deleted with the application
  (FK cascade); no raw request or response bodies stored beyond the validated result (Q32).
- **Historical data**: see 12.3; pseudonymised, local scripts, aggregates only, approval first.
- **Bias**: steering from past acceptances can copy past bias. Mitigations: fairness instructions
  (8.8), counterfactual tests (12.4), the distillation step reports suspicious patterns (Q30), and
  the score is only an indicator.

## 16. Configuration and secrets

| Name | Where | Notes |
| --- | --- | --- |
| `ANTHROPIC_API_KEY` | Vercel Production (Sensitive) | Server-only. Not on Preview by default (Q38). Never in `.env.example` with a value; add the name only. |
| `RECRUITING_AI_FAKE` | local and tests | Uses a deterministic fake judge (no network), like `RECRUITING_FAKE_GMAIL_PORT`. |
| `RECRUITING_AI_MAX_PER_TICK` | optional | Default 8. |
| Anthropic Console | workspace "TBC platform" | Monthly spend limit as a backstop (Q34). Key owned by an account the club controls, not a personal one. |

## 17. Workstreams

Parallel work follows the recruiting rules (`docs/recruiting/coordination.md`): one owner per file,
contracts first, schema changes only in new migration files. Claim and track in
[`status.md`](./status.md).

| ID | Workstream | Depends on | Owns | Done when |
| --- | --- | --- | --- | --- |
| A0 | Contracts and schema | answers to Q1 to Q20 | `supabase/recruiting_e14_ai_judge.sql`, `lib/recruiting/ai/{constants,schema}.ts`, permissions additions, `docs/recruiting/contracts.md` AI section, `docs/database/schema.md` AI section, DB tests | Migration applies twice on an empty DB after all recruiting migrations; RLS and permission tests (own-department briefs, steering hidden) pass. |
| A1 | Mock applicants | A0 schema shape, Q39 | `scripts/ai-recruiting/generate-mock-applicants.mjs`, `tests/fixtures/recruiting-ai/**`, loader | 150 labelled applicants with CV text and PDFs committed; loader works on the local stack. |
| A2 | CV text extraction | A0 | `scripts/recruiting-cv/process.py` (text mode), `cvCheck.ts` changes, backfill | Text and suspicious-span detection tested on mock PDFs; imported CVs backfilled on staging. |
| A3 | Judge engine | A0 | `lib/recruiting/ai/{packet,redact,prompt,fitness,highlight,pricing,quotes}.ts`, `lib/server/recruiting/ai/{client,store}.ts`, fake judge | Unit tests for redaction, packet, fitness, highlight, pricing, quote checks; one real call per model on mock data with schema-valid output. |
| A4 | Jobs, runs and budget | A3 | `lib/server/recruiting/ai/{runner,batch}.ts`, cron jobs, `vercel.json` entries | Auto scoring, batch runs, idempotency and budget refusal tested with the fake judge; no double scoring under concurrent ticks. |
| A5 | AI Judge tab | A0 contracts | `app/(dashboard)/recruiting/ai/**`, `app/dashboard/tabs/recruiting/ai/**`, `app/api/recruiting/ai/**` | Briefs, steering, runs and settings work per role; Normal Member View hides the tab; Playwright covers own-department editing and hidden steering. |
| A6 | Workspace integration | A3, A5 | AI slot in the side panel, columns, filter chip, dashboard card (coordinated edits) | Hidden-until-reviewed enforced in the API; stale badge; columns sortable and filterable. |
| A7 | Calibration and evaluation | A1, A3, Q27, Q28 | `scripts/ai-recruiting/{history-stats,distill,eval}.mjs` | Eval report on mock data for 3 models; model and effort chosen; steering draft written. |
| A8 | Privacy, docs and rollout | all | privacy text request, `docs/architecture/recruiting.md` AI section, release checklist, `AGENTS.md` line | Legal approval recorded; release checklist complete; first real semester enabled. |

```mermaid
flowchart TD
  Q["Answers to the open questions"] --> A0
  A0 --> A1 & A2 & A3 & A5
  A3 --> A4
  A1 & A3 --> A7
  A3 & A5 --> A6
  A4 & A6 & A7 --> A8
```

Suggested order: A0 → (A1, A2, A3, A5 in parallel) → A4, A6, A7 → A8. A minimal useful version
(MVP) is A0 + A2 + A3 + A4 (auto scoring only) + A5 (briefs and settings) + the side panel part of A6.

## 18. Testing

- Unit (Playwright unit config, like `tests/recruiting-scoring.spec.ts`): packet, redaction, prompt
  assembly and hash, schema validation, quote checks, fitness, highlight, pricing.
- Database (`tests/recruiting-database.mjs` pattern, unique socket per run): permissions, own-department
  brief rule, steering never returned without `manage_ai`, claim concurrency, cascade deletes,
  staleness.
- API: hidden-until-reviewed for AI results; steering absent from every response for normal members.
- Fake judge server for E2E (no network, deterministic output from the packet hash).
- Live checks with the real API only from scripts with an explicit `--live` flag and a printed cost
  estimate; never in `pnpm test` or CI.
- `pnpm lint`, `pnpm exec tsc --noEmit`, `pnpm test` and `pnpm build` before every handoff.

## 19. Risks

| Risk | Mitigation |
| --- | --- |
| Reviewers anchor on the AI number | Hidden until own review; evidence instead of a bare number; disclaimer. |
| Steering copies past bias | Fairness instructions, counterfactual tests, bias section in the distillation report, human edit. |
| Prompt injection in essays or CVs | Section 8.7; tested with mock attacks. |
| Model invents evidence | Quote verification (8.5). |
| Costs drift (re-scores, previews, price changes) | Server-side budget cap, Console spend limit, per-call cost records. |
| Credits expire before the next round | Do evaluation and calibration in January; production budget decided (Q33, Q34). |
| Small historical set gives weak signal | Treat as qualitative calibration; report uncertainty; rely on mock evaluation for regressions. |
| Form questions change between semesters | Packet built from the form definition; base prompt does not name questions. |
| Recruiting branch not yet released | AI branch rebases on `feat/recruiting`; merge order decided (Q42). |

## 20. Open questions

The interview questions are tracked in [`status.md`](./status.md#open-questions) with their answers,
so that other agents see the current state. Defaults in this document hold until an answer changes
them.
