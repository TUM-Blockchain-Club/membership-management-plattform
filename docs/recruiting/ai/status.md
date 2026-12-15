# AI Judge: Status

Shared status for everyone (people and agents) working on the AI Judge. The design is in
[`plan.md`](./plan.md). Update this file in the same commit as the work it describes.

- **Branch**: `feat/ai-recruiting`, branched from `feat/recruiting` on 15 Dec 2026. Workstream
  branches: `feat/ai-recruiting-a<N>-<topic>`, merged back into `feat/ai-recruiting`.
- **Phase**: scoping. Waiting for answers to the open questions below. No code, migration or API key
  yet.
- **Last updated**: 15 Dec 2026.

## How to work on this

1. Read `plan.md`, `docs/recruiting/coordination.md` and `AGENTS.md`.
2. Claim a workstream: set its owner and status in the table below, push this file, then start.
3. Edit only the files your workstream owns (plan section 17). If you need a change elsewhere, write
   it under "Requests between workstreams".
4. Schema changes go into new `supabase/recruiting_e<N>_ai_*.sql` files only.
5. Never commit real applicant data or anything derived from it. Use the mock fixtures.
6. Never put an API key in a file. Live API calls only from scripts with `--live`, and write the cost
   in the log below.
7. Before handing off: `pnpm lint`, `pnpm exec tsc --noEmit`, `pnpm test`, `pnpm build`.
8. When you finish, update the workstream row, add a log entry and list follow-ups.

## Workstreams

Status values: `not started`, `in progress`, `blocked`, `in review`, `done`.

| ID | Workstream | Status | Owner | Blocked by | Notes |
| --- | --- | --- | --- | --- | --- |
| A0 | Contracts and schema | not started | — | Q1–Q20 | Migration number: check the latest `supabase/recruiting_e*.sql` first (e13 at branch time). |
| A1 | Mock applicants | not started | — | A0 shape, Q39 | Can start with the form v2 shape before A0 lands. |
| A2 | CV text extraction | not started | — | A0 | Extends the offline CV worker. |
| A3 | Judge engine | not started | — | A0, API key for live checks | Fake judge first; live check needs `ANTHROPIC_API_KEY`. |
| A4 | Jobs, runs and budget | not started | — | A3 | Coordinate `vercel.json` with the recruiting owner. |
| A5 | AI Judge tab | not started | — | A0 contracts | |
| A6 | Workspace integration | not started | — | A3, A5 | Touches files owned by recruiting epochs; small coordinated edits. |
| A7 | Calibration and evaluation | not started | — | A1, A3, Q27, Q28 | Spend the evaluation budget before the credits expire (end of January). |
| A8 | Privacy, docs and rollout | not started | — | all, Q31 | Legal & Finance approval needed before real data is scored. |

## Tasks that are not code

| Task | Who | Status |
| --- | --- | --- |
| Answer the open questions below | Board (you) | open |
| Steering lead fills in the steering questionnaire (a Claude doc kept by the board: who we are, who we look for, category ranking, outstanding, past rounds). Answers feed the base prompt anchors, indicator weights and the hidden steering prompt; never commit them. | Next round's steering lead | sent |
| Provide the Anthropic API key (Vercel Production, Sensitive; never in chat or files) | Board | open |
| Run the length query in plan §14.6 on WiSe 26/27 and paste the aggregate result here | someone with Supabase access | open |
| Provide older semesters' exports and outcomes, if any (kept outside the repo) | Board | open |
| Legal & Finance: AI processing in the privacy policy and the form's consent text | Legal & Finance | open |
| Set a monthly spend limit on the Anthropic Console workspace | key owner | open |

## Decisions

| Date | Decision | Source |
| --- | --- | --- |
| 15 Dec 2026 | The AI Judge is an indicator only; it never changes stage or outcome, sends email or counts as a review. | Board request |
| 15 Dec 2026 | Department heads write their own briefs; a hidden steering prompt directs the judge. | Board request |
| 15 Dec 2026 | Anthropic API; cost at most USD 50 per round of 50 to 150 applications; USD 450 credits until end of January. | Board request |
| 15 Dec 2026 | Development uses synthetic mock applicants only; real history is used later for calibration. | Board request |
| 15 Dec 2026 | AI results live in `recruiting_ai_assessments`, not in `recruiting_reviews.kind = 'ai'`. | Plan §7.1 (reason given there) |
| 15 Dec 2026 | Fitness, department weighting and highlights are computed in code from the model's per-criterion scores. | Plan §2 |

## Open questions

Answer by number. The default in brackets is what the plan assumes until you say otherwise.

### Who sees what

1. Who may see AI results: every member with recruiting access (Board and the delegated `recruiting`
   scope), or Board Members only? [everyone with access]
2. Should AI results stay hidden from a reviewer until they submit or skip their own review, like
   colleagues' reviews, so they are not anchored by the number? [yes]
3. May recruiters sort and filter the applications table by AI fitness, or should the score only be
   visible in the side panel (sorting makes it a de facto ranking)? [sorting allowed, columns hidden
   by default]
4. Should outstanding applicants appear on the dashboard and as an "AI outstanding" filter chip?
   [yes, both]

### Department briefs

5. Who counts as a department head: a Board Member whose profile department matches? Can they edit
   only their own department's brief, and can President and VP edit all? Can delegates edit? [own
   department only; President, VP and AI managers edit all; delegates read only]
6. Briefs per semester, pre-filled from the previous semester, or one permanent brief per department?
   [per semester, carried over and marked for review]
7. Can briefs change during screening? If so, should old scores be re-scored automatically or only
   marked stale until someone starts a re-score? [editable anytime; marked stale; manual re-score]
8. Can department heads read the other departments' briefs? [yes]
9. Maximum brief length? [2,000 characters]
10. Besides free text, do you want structured fields such as must-haves, nice-to-haves, deal-breakers
    and number of open seats? [free text with a template, plus open seats]
11. If a department writes no brief, should the judge still score fit for it from a generic
    department description, or skip that department? [generic description, labelled "no brief"]
12. Should the brief history (who changed what, when) be visible to all recruiters or only to managers?
    [visible to all]

### Hidden steering prompt

13. Who writes and reads the hidden steering prompt and controls settings and runs (`manage_ai`):
    President and VP, the Head of IT, you personally, or a list you maintain? Should department heads
    know that club-wide guidance exists? [a list maintained in settings, starting with President, VP
    and Head of IT; heads see that club-wide guidance exists, not its text]
14. What should the steering prompt push for beyond "people like those we accepted before"? For
    example: commitment over credentials, mix of disciplines, first-semester students, non-TUM
    students, women in tech. Will you write it, or should I draft it from the historical analysis for
    you to edit? [I draft, you edit]

### Scoring

15. Fitness scale: 0 to 100, 1 to 10, or letter grades? [0 to 100]
16. The form asks for department interest from **0** to 5 (not 1 to 5). How strongly should that
    preference count? Proposal: department match = AI fit × (0.5 + 0.1 × preference), and fitness =
    50 % general quality + 50 % best department match. [as proposed, tunable in settings]
17. Should the judge also score departments the applicant rated 0 or 1, to point out a "hidden fit"?
    [yes, shown separately]
18. General indicators: genuineness, passion, learning drive (blockchain), effort and specificity,
    proof of work, commitment. Anything to add, drop or weight more? Who reviews the scoring anchors
    before the first real run? [these six, equal weights; the board reviews the anchors]
19. Should the AI additionally fill in the existing human rubric (five criteria, 1 to 4, Strong No to
    Strong Yes) so humans and AI can be compared side by side? [no]
20. Rule for "outstanding": top 10 % fitness plus genuineness 4 or more, or the model's own
    "exceptional" flag; at most 10 per semester. Different threshold, top N, or no cap? [as proposed]
21. Do you want an explicit "probably written with ChatGPT" flag? Detection is unreliable and can
    wrongly accuse people, so the plan rates specificity and effort instead. [no explicit flag]
22. Munich presence and student status already produce knockout badges. Should the AI score ignore
    them, or should commitment (hours, onboarding, Munich) lower the score? [commitment counts hours
    and onboarding; Munich and student status stay with the badges only]
23. Do you also want a short written summary and up to three suggested interview questions per
    applicant? [yes; they cost little]

### CVs and inputs

24. CVs as extracted text only (cheaper, no photo, loses layout), or as the full PDF (layout and
    images, about twice the input cost)? [text, PDF only for scanned CVs]
25. Remove the name, contact data, photo, date of birth, nationality and similar details before
    anything is sent to the AI? [yes]
26. The AI cannot open LinkedIn or GitHub links. Should it only know whether they exist, or should we
    later fetch public GitHub statistics (repositories, recent activity) as extra input? [existence
    only in v1]
27. Which past semesters exist with outcomes: only WiSe 26/27 (48 applications, already imported), or
    older Tally exports and trackers too? In what format, and were decisions made consistently enough
    that "accepted" means "the kind of person we want"? [WiSe 26/27 only until you say otherwise]
28. Past applicants were not told about AI processing. May pseudonymised past applications be sent
    to Anthropic for calibration (needs Legal & Finance), or should calibration use only local
    statistics without an LLM? [statistics only until Legal & Finance approves]
29. How should applications be labelled that were never invited and never explicitly rejected, or
    are still pending? [never invited at the end of the round = not accepted; pending and withdrawn
    excluded]
30. Should the historical analysis also report patterns you may not want to keep (for example a
    preference for one university, subject or gender)? [yes]

### Privacy and legal

31. Has Legal & Finance agreed to name Anthropic as a processor in the privacy policy and to add an
    AI notice to the application form before the next intake? Should applicants be able to opt out
    of AI assessment? [notice required before scoring real data; no opt-out]
32. Should AI results be deleted together with the application, and should anything beyond the
    validated result (raw model responses) be stored? [deleted with the application; validated result
    only]

### Operations and cost

33. When does the next intake (SoSe 27) open and close? The credits expire at the end of January, so
    production scoring will probably run on paid credits.
34. Who owns the Anthropic account and key after the credits expire, who pays, and may I assume a
    Console spend limit of USD 50 per month? Who may see the costs page (managers only, or every Board
    Member)? [club-owned account; USD 50 limit; every Board Member can read costs]
35. Model choice: should I run a bake-off of Haiku 5.5, Sonnet 5.5 and Opus 5.5 on mock and historical
    data and pick the cheapest that ranks as well as the best, or do you already prefer one? [bake-off,
    then you decide]
36. When should scoring run: automatically a few minutes after each application, in a nightly batch
    (half price, results the next morning), or only when someone presses a button? [automatically, plus
    batch for re-scores]
37. What happens when the semester budget is reached: stop scoring until a manager raises it, or keep
    going and notify? [stop until raised; default budget USD 50 per semester]
38. Preview deployments share the production database. Should Preview call the real API (costs and
    real data), or use the fake judge only? [fake judge only]

### Mock data and delivery

39. Mock data: how many applicants (default 150), is the archetype mix in plan §13.2 right, may I
    spend about USD 3 to 5 of the credits to generate realistic text with Claude, and should the mock
    applicants be loaded into the SoSe 27 test semester or only into local databases? [150; mix as
    proposed; Claude-generated and committed; local plus the SoSe 27 test semester]
40. Are all applications in English, or should the judge handle German answers and CVs? [both; output
    in English]
41. Deadline: must the AI Judge be live for the SoSe 27 intake? Is the MVP in plan §17 (automatic
    scoring, briefs, settings, side panel) the right first cut? [yes and yes]
42. Merge path: should `feat/ai-recruiting` merge into `feat/recruiting` before recruiting is
    released, or wait and go to `main` (Preview) after recruiting is in `Prod`? [wait; release
    recruiting first]

## Requests between workstreams

None yet.

## Log

### 15 Dec 2026: scoping

- Read `feat/recruiting`: plan, coordination rules, contracts, release checklist, go-live log,
  schema (`recruiting_reviews.kind` reserves `'ai'`), form v2, rubric, permissions, CV worker and cron
  jobs. The only existing AI item was "AI screening score as a third review", listed as out of scope.
- Created `feat/ai-recruiting`, `docs/recruiting/ai/plan.md` (requirements, architecture, data model,
  prompts, cost model, privacy, workstreams) and this file.
- No real applicant data was read; essay lengths in the cost model are assumptions until the §14.6
  query is run. CV figures (48 CVs, 83 pages) come from the go-live log.
- No API calls, no spend.
