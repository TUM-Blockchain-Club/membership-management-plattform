# Form editor: library research (December 2026)

Goal: let Board Members edit the recruiting application form (`recruiting_form_versions.definition`,
schema in `lib/recruiting/formDefinition.ts`, contract in `docs/recruiting/contracts.md` §5) with a
mature, well-tested open-source editor that feels like Tally/Typeform (drag questions, edit them in
place, see the result), instead of writing an editor from scratch.

## Hard constraints

1. **Fixed schema.** The website renders and the SQL validator (`recruiting_prepare_application`)
   checks exactly our definition. The editor must read and write it losslessly and must not be able
   to produce types/props the website or SQL do not understand.
2. **Restrictable.** Only our field types; core fields (typed columns, ratings, CV, consent) can be
   reworded but not deleted, retyped or re-mapped; the five step keys stay.
3. **License** usable in a closed internal app (MIT/Apache/BSD; no AGPL in the bundle, no paid seat
   licence for an experiment).
4. **React 19 / Next.js 16**, lazy-loadable on one route, styleable onto shadcn/Tailwind tokens.

## Candidates

| Library | License | Editor UX | React 19 | Activity / tests | Fit with our schema | Verdict |
| --- | --- | --- | --- | --- | --- | --- |
| **SurveyJS** Survey Creator (`survey-creator-react` 3.3) | Form Library MIT; **Creator is commercial** (`SEE LICENSE IN LICENSE`, developer licence from about 500 EUR) | Best-in-class Typeform-like creator | yes | very active, well tested | Own SurveyJS JSON; would need a two-way converter, plus hiding most of its property grid | Rejected: licence |
| **Form.io** `@formio/js` 5 + `@formio/react` 6 | MIT | Drag-and-drop builder with per-component edit dialogs | 6.1+ targets React 19 | active, large | Own component JSON (textfield, select, survey...); builder is imperative DOM (not React), Bootstrap markup and CSS, ~20 MB package; restricting edit forms to our props needs a large `editForm` override per component | Possible but heavy and visually foreign; rejected |
| **react-jsonschema-form** (`@rjsf/core` 6) | Apache-2.0 | Renderer only | yes | active | JSON Schema, not our format; no editor | Not an editor |
| Ginkgo `react-json-schema-form-builder` 4.2 | Apache-2.0 | Card-based builder for RJSF | yes (peer ^19) | small, sporadic | Edits JSON Schema + UI schema; our `maps_to`, `showIf`, steps, ratings have no clean home; reactstrap styling | Rejected: lossy mapping |
| **JSON Forms** (`@jsonforms/react` 3.9) | MIT | Renderer only (the old `jsonforms-editor` is unmaintained) | yes | active | JSON Schema + UI schema | Not an editor |
| **Formily** designer (`@designable/react`) | MIT | Full designer | **no** (peer React 16/17) | last release 2022 | Formily schema | Rejected: abandoned |
| **FormEngine** (`@react-form-builder/core`) | Core MIT, **designer commercial** | Drag-and-drop designer | yes | active | Own JSON | Rejected: licence |
| **OpnForm** | **AGPL-3.0** (+ enterprise) | Tally-like app | n/a (Laravel + Vue/Nuxt app) | active | Separate product, not an embeddable component | Rejected: AGPL, not embeddable |
| **Formbricks** | **AGPL-3.0** core + commercial `ee` | Survey app | n/a (app; `@formbricks/js` is only an SDK) | active | Separate product | Rejected: AGPL, not embeddable |
| **HeyForm** | **AGPL-3.0** | Typeform-like app | n/a (app) | moderate | Separate product | Rejected: AGPL, not embeddable |
| shadcn form builders (formcn, shadcn-builder, brijr/forms, ...) | mostly MIT | Drag-and-drop | yes | hobby-sized, few or no tests | Generate React/Zod code, not a runtime JSON definition | Rejected: not a runtime editor, not "well tested" |
| `@coltorapps/builder` | MIT | Headless (you build every pane) | yes | last release 2025 | Very flexible | Rejected: we would still write the editor UI |
| **Puck** (`@puckeditor/core`, formerly `@measured/puck`) | **MIT** | Visual drag-and-drop editor for *your own* React components: component drawer, outline, canvas, field panel, undo/redo | yes (peer `^18 \|\| ^19`) | ~14k stars, weekly releases, 69 Jest test files in `packages/core` | We define one Puck component per field type and one per step; Puck stores `{ type, props }` trees that map 1:1 onto our fields. Restrictable: per-component and per-instance permissions (`delete`, `duplicate`, `drag`, `insert`, `edit`), `resolveFields` per instance, slot `allow` lists, hidden drawer categories | **Recommended** |

## Recommendation: Puck

Puck is the only candidate that is MIT, React 19 native, actively maintained and tested, and
*schema-agnostic*: it edits a tree of components we define, so our definition stays the source of
truth and the adapter is a small pure function in both directions.

- **Lossless mapping.** `Step` components (fixed, not insertable/deletable/draggable) hold a slot of
  question components (`ShortText`, `LongText`, `SingleChoice`, `YesNo`, ...). Every definition
  property is a Puck prop; unknown/optional props are carried through untouched. v1 and v2 round-trip
  exactly (unit-tested).
- **Restriction.** The drawer only offers the types new questions may use; core fields get
  `resolvePermissions` → no delete/duplicate and `resolveFields` → only wording fields (label, help,
  placeholder, checkbox text, option labels with locked values, suggestions).
- **Preview for free.** The canvas renders our own components, so we reuse the platform's field
  rendering (`FormFieldControl`, extracted from the manual-add dialog).
- **Styling.** Puck's chrome uses semantic CSS variables (`--puck-color-surface`, `-text`, `-border`,
  `-interactive`, ...) that we map onto the shadcn tokens in one scoped CSS file; the canvas is our
  Tailwind. We import `no-external.css` (the default CSS pulls the Inter font from rsms.me).
- **Cost.** One dependency; Puck brings `@dnd-kit/*`, `zustand`, TipTap (rich-text field we do not
  use) and `happy-dom` (server-side rich-text rendering, not in our client bundle). Loaded with
  `next/dynamic` on `/recruiting/questions/edit` only; measured in the build (see
  `docs/recruiting/form-editor.md`).

Caveats found during the evaluation:

- **Pin the version.** `@puckeditor/core` 0.24.1–0.24.3 (Nov–Dec 2026) added a runtime dependency on
  `@puckeditor/cli` with the range `"latest"` (it currently resolves to a canary). That is a
  supply-chain risk for an app dependency, so we pin **0.24.0** exactly. Re-check before upgrading.
- Puck is still 0.x: the API changes between minors (slots replaced DropZones in 0.19). The adapter
  and the editor config are the only modules that import it.
- Data constraint, independent of the library: `recruiting_prepare_application` stores only *string*
  answers in `recruiting_applications.answers`. New questions can therefore only be text, link,
  email or single-choice; yes/no, checkbox, number and rating answers would be silently dropped
  unless they map to a typed column, which only core fields do. (A yes/no question can be a single
  choice with the options Yes/No.)

## Sources

- SurveyJS licensing: <https://surveyjs.io/Licenses>, <https://surveyjs.io/faq/licensing>,
  <https://github.com/surveyjs/survey-creator>; npm `survey-creator-react` licence field "SEE LICENSE IN LICENSE".
- Form.io React (version matrix, React 19 = 6.1.x): <https://github.com/formio/react>; Bootstrap
  templates: <https://socket.dev/npm/package/@formio/bootstrap/overview/3.0.0-dev.121.085d187>.
- FormEngine core MIT / designer commercial: <https://github.com/optimajet/formengine>.
- OpnForm AGPL: <https://github.com/OpnForm/OpnForm>; HeyForm AGPL: <https://docs.heyform.net/open-source/license>;
  Formbricks AGPL + Enterprise: <https://formbricks.com/docs/self-hosting/advanced/license>.
- Formily designer: npm `@designable/react` 1.0.0-beta.45 (2022, peer React 16/17).
- RJSF: npm `@rjsf/core` 6.11 (Apache-2.0); Ginkgo builder: npm `@ginkgo-bioworks/react-json-schema-form-builder` 4.2.
- JSON Forms: npm `@jsonforms/react` 3.9 (MIT).
- shadcn builders: <https://github.com/brijr/forms>, <https://github.com/hasanharman/form-builder>,
  <https://dev.to/iduspara/i-built-shadcn-builder-a-form-builder-for-shadcnui-131a>.
- Puck: <https://github.com/puckeditor/puck>, permissions <https://puckeditor.com/docs/api-reference/permissions>,
  component config (`resolveFields`, `resolvePermissions`, `resolveData`) <https://puckeditor.com/docs/api-reference/configuration/component-config>,
  slots <https://puckeditor.com/docs/api-reference/fields/slot>, `<Puck>` props <https://puckeditor.com/docs/api-reference/components/puck>;
  npm metadata for `@puckeditor/core` 0.24.0–0.24.3 (dependency lists, release dates).
