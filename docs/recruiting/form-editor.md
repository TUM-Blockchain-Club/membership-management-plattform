# Application form editor (experiment)

Status: experiment, December 2026. Library choice and alternatives: `form-editor-research.md`.

Board Members can edit a copy of a semester's application form in a drag-and-drop editor built on
[Puck](https://puckeditor.com) (`@puckeditor/core`, MIT, pinned to 0.24.0) and publish it as a new
form version. Before this, the questions could only change through a hand-written SQL seed.

## Using it

1. **Recruiting → Questions**, pick the semester, **Edit form** (Board Members only; hidden in Normal
   Member View; disabled with an explanation once the semester has an application).
2. `/recruiting/questions/edit?cycle=<id>`: the left panel lists the question types you can add
   (**Add a question**) and an **Outline**; the middle shows the form step by step, rendered with the
   platform's own inputs; the right panel edits the selected question. Drag questions within or between
   steps. Undo/redo are in the editor header.
3. **Preview** walks through the form like an applicant: conditional questions appear as you answer,
   **Next** checks each step with the same rules as the database. Nothing is sent.
4. The toolbar shows **N problems** (click for the list) or **Ready to save**. **Save as new version**
   asks for confirmation, publishes, and returns to the Questions page, which then shows the new
   version number. The website picks it up within about a minute (its pages are cached for 60 s).

## What can change

| | Core questions (lock icon) | Other questions |
| --- | --- | --- |
| Which | Every question whose answer is stored in a typed column (`full_name`, `email`, `in_munich`, `university`, `degree`, `semester`, `hours_per_week`, `onboarding_available`, ...), the department ratings, the CV and the privacy consent: `maps_to` other than `answers`. Knockouts, indicators, the dashboard, filters/columns, the importer and the website rely on them. | The essays (`blockchain_connection`, `proud_projects`, `stand_out`, `hackathon_experience`, `own_initiative`) and every new question; stored in `recruiting_applications.answers`. |
| Reword question, help text, placeholder, checkbox text | yes | yes |
| Option labels | yes (stored values locked, no adding/removing) | yes, plus add/remove/reorder options |
| Move to another step | yes | yes |
| Delete, duplicate | no | yes |
| Required/optional, character limit, condition | no (locked) | yes |
| Type, answer key, storage target | no | fixed once created |

- **New questions** can be *short text, long text, single choice, link* or *email*. They are stored in
  `answers` under a generated key `q_` + 8 characters (shown in the right panel). Yes/no, checkbox,
  number and rating answers cannot be added: `recruiting_prepare_application` keeps only *string*
  answers in `answers`, so they would be dropped silently. Use a single choice with the options Yes/No
  instead.
- **Conditions** ("Show this question only if ...") can point at an earlier yes/no, checkbox or single
  choice question.
- **Steps**: the website's five steps (`about_you`, `studies`, `your_story`, `departments`,
  `cv_consent`) stay, in this order; their titles can change; each needs at least one question.
- New answers show up automatically in the side panel, the review queue and the Questions page (they
  render from the definition). They are **not** table columns, filters, dashboard metrics or scoring
  inputs: those read typed columns only.

## Rules and where they are enforced

1. **Editor** (`app/dashboard/tabs/recruiting/questions/editor/editorConfig.tsx`): drawer limited to
   the new-question types; core questions have no delete/duplicate action and only wording fields;
   steps cannot be added, removed or moved.
2. **Validator** (`lib/recruiting/formSchema.ts`, `validateFormDefinition`): runs live in the browser
   and again in the API route against the semester's *current* definition (core questions = its fields
   with `maps_to` other than `answers`). It also guarantees that the result only uses field types and
   properties the website renderer and `recruiting_prepare_application` already understand.
3. **API** `PUT /api/recruiting/cycles/[cycleId]/form` `{ base_version, definition }`:
   `edit_templates` capability (Board Member), `409 conflict` when the semester's form changed since
   the editor opened, `409 form_frozen` once it has an application, `400 invalid_payload` with
   `issues[]` from the validator.
4. **Database** `recruiting_publish_form_version` (`supabase/recruiting_e11_form_editor.sql`): repeats
   the permission, conflict and frozen checks under a lock that holds back concurrent submissions, and
   `recruiting_check_form_definition` repeats the structural and core-question rules. Versions are
   immutable; the new one gets `max(version) + 1`, at least **100**, and the semester points at it.

The adapter (`lib/recruiting/formEditorAdapter.ts`) converts a definition to Puck's data tree and back;
versions 1 and 2 round-trip unchanged (tests). Puck itself is imported only by
`questions/editor/FormEditor.tsx`, loaded with `next/dynamic`.

## Deploying

1. Apply `supabase/recruiting_e11_form_editor.sql` in the Supabase SQL editor **before** deploying
   (idempotent; adds two functions, no tables, changes no data).
2. Deploy. No new environment variables. The website needs no change.

Bundle: Puck adds one lazily loaded chunk of about 513 KB (133 KB gzip) of JavaScript and 100 KB
(15 KB gzip) of CSS, referenced only by `/recruiting/questions/edit`. `pnpm add` brought 63 packages
(dnd-kit, zustand, TipTap for Puck's unused rich-text field, happy-dom for its server-side rich text).

## Rolling back

- **A semester's form**: while it has no applications, either open the editor and save the old wording
  again (creates another version), or point it back in the SQL editor:

  ```sql
  -- versions and when each was published for this semester
  select payload, created_at from public.recruiting_events
  where cycle_id = '<cycle id>' and type = 'form_version_published' order by created_at;
  update public.recruiting_cycles set form_version = <previous version> where id = '<cycle id>'
    and not exists (select 1 from public.recruiting_applications where cycle_id = '<cycle id>');
  ```

  Once applications exist, do not change `form_version`: their answers belong to that version.
- **The feature**: revert the platform commits. Editor-made versions stay in `recruiting_form_versions`
  and keep working (they are ordinary definitions served from the table); the two functions can stay or
  be dropped (`drop function public.recruiting_publish_form_version(bigint, text, integer, jsonb);
  drop function public.recruiting_check_form_definition(jsonb, jsonb);`).

## Limits and known issues

- Experimental: Puck is 0.x; upgrade deliberately. 0.24.1–0.24.3 depend on `@puckeditor/cli` with the
  range `"latest"`; do not upgrade into those (see the research doc).
- The website keeps an applicant's draft answers in the browser; after a form change, drafts keep
  answers for keys that no longer exist (ignored by the database) and miss new questions (validated on
  the next step). Edit before a semester opens where possible.
- A future hand-written form version (form-v3.json + seed) must take a number below 100 and must not
  overwrite existing rows (`on conflict do nothing`); `getCycleFormDefinition` serves the versions in
  `RECRUITING_FORM_DEFINITIONS` from code before the table.
- During a drag Puck logs a harmless React warning (`NaN` is an invalid value for the `height` style
  property) from its own drag preview.

## Tests

- `tests/recruiting-form-editor.spec.ts` (`pnpm test`): adapter round trips (v1, v2), a typical edit
  (`tests/fixtures/recruiting-form-edit.mjs`), every core-question protection, new-question types,
  conditions, steps, and that the SQL migration encodes the same lists.
- `tests/recruiting-database.mjs` (`pnpm test:recruiting:db`): both functions on PostgreSQL;
  rejections agree with the TS validator; publish, conflict, frozen, permissions; answers to the edited
  form pass `recruiting_prepare_application` and land in `answers`.
- `tests/recruiting-e2e/form-editor.e2e.ts` (`pnpm test:recruiting:e2e`, local stack, President via
  `DEV_AUTH_BYPASS`): reword a core question, drag in a new one, preview, publish, API refusals, frozen
  after the first application.
