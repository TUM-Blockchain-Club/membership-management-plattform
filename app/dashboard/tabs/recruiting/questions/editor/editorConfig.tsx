'use client'

// Puck configuration for the application form editor: one component per field type, one fixed
// `Step` component per website step, and a root whose only slot holds the steps. The data shape is
// defined in lib/recruiting/formEditorAdapter.ts; this module only adds the editing UI:
//   - the drawer offers just the types new questions may have (RECRUITING_NEW_QUESTION_TYPES);
//   - core questions (maps_to other than 'answers') cannot be deleted or duplicated and show only
//     their wording fields; option values, key, type, required flag, limits and conditions stay locked;
//   - steps cannot be added, removed, duplicated or reordered.
// lib/recruiting/formSchema.ts and the database re-check all of it when the form is saved.
import type { ComponentConfig, Config, Field, Fields, SlotComponent } from '@puckeditor/core'
import { LockIcon, SplitIcon } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { RECRUITING_FORM_STEPS, type RecruitingFieldType, type RecruitingFormStepKey } from '@/lib/recruiting/formDefinition'
import {
  EDITOR_COMPONENT_BY_TYPE,
  EDITOR_QUESTION_COMPONENTS,
  EDITOR_STEP_COMPONENT,
  EDITOR_TYPE_BY_COMPONENT,
  effectiveQuestionKeys,
  emptyQuestionProps,
  keyFromEditorId,
  listEditorQuestions,
  questionToField,
  type EditorData,
  type EditorQuestionProps,
} from '@/lib/recruiting/formEditorAdapter'
import {
  RECRUITING_FORM_LIMITS,
  RECRUITING_NEW_QUESTION_MAX_LENGTH,
  RECRUITING_NEW_QUESTION_TYPES,
  RECRUITING_SHOW_IF_SOURCE_TYPES,
  isCoreField,
} from '@/lib/recruiting/formSchema'
import { FormFieldControl } from '../../manual/FormFieldControl'
import { FIELD_TYPE_LABELS } from '../describeField'

const TEXT_TYPES = new Set<RecruitingFieldType>(['short_text', 'long_text', 'email', 'url'])
const PLACEHOLDER_TYPES = new Set<RecruitingFieldType>(['short_text', 'long_text', 'email', 'url', 'number'])
const CHECKBOX_TYPES = new Set<RecruitingFieldType>(['checkbox', 'consent'])

const shorten = (text: string, length = 48) => (text.length > length ? `${text.slice(0, length - 1)}…` : text)

function Note({ children }: { children: React.ReactNode }) {
  return <p className="text-xs leading-relaxed text-muted-foreground">{children}</p>
}

/**
 * A read-only line in the field panel. Puck renders no label for custom fields and may keep a custom
 * field's first render function, so the text is read from the `field` argument (its label is
 * refreshed by every resolveFields call), never from a closure.
 */
function infoField(label: string, note?: string): Field {
  return {
    type: 'custom',
    label,
    render: ({ field }: { field: { label?: string } }) => (
      <Note><span className="font-medium text-foreground">{field.label}</span>{note ? <><br />{note}</> : null}</Note>
    ),
  }
}

/** The fields shown for one question, depending on its type, whether it is core, and the questions before it. */
function questionFields(type: RecruitingFieldType, props: EditorQuestionProps, data: EditorData | undefined): Fields {
  const core = isCoreField(props)
  const questions = data ? listEditorQuestions(data) : []
  const keys = data ? effectiveQuestionKeys(data) : new Map<string, string>()
  const fields: Record<string, Field> = {
    // Rendered from the field's value (see infoField).
    fieldKey: {
      type: 'custom',
      label: 'Answer key',
      render: ({ value }: { value: string }) => (
        <Note>
          Answer key <code className="font-mono text-foreground" data-testid="editor-answer-key">{value || 'assigned on save'}</code>
        </Note>
      ),
    },
  }
  if (core) {
    fields.locked = infoField(
      `Core question, stored in “${props.maps_to}”`,
      'Used by screening, knockouts or the dashboard. You can reword it; its type, key, required flag, option values, limits and conditions are locked, and it cannot be deleted.',
    )
  }
  fields.label = { type: 'textarea', label: 'Question' }
  fields.help = { type: 'textarea', label: 'Help text' }
  if (!core) {
    fields.required = { type: 'radio', label: 'Answer', options: [{ label: 'Required', value: true }, { label: 'Optional', value: false }] }
  }
  if (PLACEHOLDER_TYPES.has(type)) fields.placeholder = { type: 'text', label: 'Placeholder' }
  if (CHECKBOX_TYPES.has(type)) fields.checkboxLabel = { type: 'textarea', label: 'Checkbox text' }
  if (!core && TEXT_TYPES.has(type)) fields.maxLength = { type: 'number', label: 'Character limit', min: 1, max: RECRUITING_FORM_LIMITS.textMaxLengthMax }
  if (type === 'short_text') {
    fields.suggestions = {
      type: 'array',
      label: 'Suggestions (applicants can still type anything)',
      arrayFields: { value: { type: 'text', label: 'Suggestion' } },
      defaultItemProps: { value: '' },
      getItemSummary: (item: { value?: string }) => item.value || 'New suggestion',
      max: RECRUITING_FORM_LIMITS.suggestionsMax,
    }
  }
  if (type === 'select' || type === 'rating_group') {
    const count = props.options?.length ?? 0
    fields.options = core
      ? {
          type: 'array',
          label: type === 'rating_group' ? 'Rated items (labels only)' : 'Options (labels only)',
          arrayFields: {
            label: { type: 'text', label: 'Label' },
            value: { type: 'custom', label: 'Stored value (locked)', render: ({ value }: { value: string }) => <code className="font-mono text-xs text-muted-foreground">{value}</code> },
          },
          getItemSummary: (item: { label?: string }) => item.label || 'Option',
          min: count,
          max: count,
        }
      : {
          type: 'array',
          label: 'Options',
          arrayFields: {
            label: { type: 'text', label: 'Label' },
            value: { type: 'text', label: 'Stored value (empty = the label)' },
          },
          defaultItemProps: { label: 'Option', value: '' },
          getItemSummary: (item: { label?: string }) => item.label || 'Option',
          min: RECRUITING_FORM_LIMITS.selectOptionsMin,
          max: RECRUITING_FORM_LIMITS.selectOptionsMax,
        }
  }
  if (core) {
    if (props.showIfField) {
      const source = questions.find(({ item }) => keys.get(item.props.id) === props.showIfField)
      const answer = props.showIfEquals === 'true' ? 'Yes' : props.showIfEquals === 'false' ? 'No' : `“${props.showIfEquals}”`
      fields.condition = infoField(`Shown only when “${shorten(source?.item.props.label ?? props.showIfField)}” is ${answer} (locked)`)
    }
    return fields
  }

  // Conditions: only earlier yes/no, checkbox or single-choice questions.
  const position = questions.findIndex(({ item }) => item.props.id === props.id)
  const sources = questions
    .slice(0, position === -1 ? questions.length : position)
    .filter(({ item }) => RECRUITING_SHOW_IF_SOURCE_TYPES.includes(EDITOR_TYPE_BY_COMPONENT[item.type]))
  fields.showIfField = {
    type: 'select',
    label: 'Show this question',
    options: [
      { label: 'Always', value: '' },
      ...sources.map(({ item }) => ({ label: `Only if: ${shorten(item.props.label || 'Untitled')}`, value: keys.get(item.props.id)! })),
    ],
  }
  const source = sources.find(({ item }) => keys.get(item.props.id) === props.showIfField)
  if (source) {
    const sourceType = EDITOR_TYPE_BY_COMPONENT[source.item.type]
    fields.showIfEquals = {
      type: 'select',
      label: 'is answered with',
      options: [
        { label: 'Choose…', value: '' },
        ...(sourceType === 'select'
          ? source.item.props.options.map((option) => ({ label: option.label, value: option.value || option.label }))
          : [{ label: 'Yes', value: 'true' }, { label: 'No', value: 'false' }]),
      ],
    }
  }
  return fields
}

function QuestionCanvas({ type, props }: { type: RecruitingFieldType; props: EditorQuestionProps }) {
  const core = isCoreField(props)
  const field = questionToField(type, props, 'about_you', props.fieldKey || keyFromEditorId(props.id || type))
  return (
    <div className="flex flex-col gap-2 rounded-lg border border-border bg-card px-4 py-3" data-testid="editor-question" data-key={props.fieldKey}>
      <div className="flex flex-wrap items-start gap-2">
        <p className="min-w-0 flex-1 font-medium text-foreground">
          {props.label || <span className="text-muted-foreground italic">Untitled question</span>}
          {props.required && <span className="text-destructive" aria-hidden> *</span>}
        </p>
        <div className="flex shrink-0 flex-wrap gap-1">
          <Badge variant="secondary">{FIELD_TYPE_LABELS[type]}</Badge>
          {core && <Badge variant="outline"><LockIcon data-icon="inline-start" />Core</Badge>}
          {props.showIfField && <Badge variant="outline"><SplitIcon data-icon="inline-start" />Conditional</Badge>}
        </div>
      </div>
      {props.help && <p className="text-sm text-muted-foreground">{props.help}</p>}
      {/* Inert: in the editor a click selects the question instead of answering it. */}
      <div inert className="pointer-events-none">
        <FormFieldControl idPrefix={`editor-${props.id}`} field={field} value={undefined} onChange={() => undefined} onFile={() => undefined} invalid={false} />
      </div>
    </div>
  )
}

function questionComponent(type: RecruitingFieldType): ComponentConfig {
  const isNew = (RECRUITING_NEW_QUESTION_TYPES as readonly string[]).includes(type)
  return {
    label: FIELD_TYPE_LABELS[type],
    defaultProps: emptyQuestionProps({
      label: 'New question',
      ...(isNew ? { maxLength: RECRUITING_NEW_QUESTION_MAX_LENGTH[type as keyof typeof RECRUITING_NEW_QUESTION_MAX_LENGTH] } : {}),
      ...(type === 'select' ? { options: [{ label: 'Option 1', value: '' }, { label: 'Option 2', value: '' }] } : {}),
    }),
    // A new question gets its answer key as soon as it is placed.
    resolveData: (data) => (data.props.fieldKey ? data : { ...data, props: { ...data.props, fieldKey: keyFromEditorId(data.props.id) } }),
    resolvePermissions: (data) => (isCoreField(data.props as EditorQuestionProps) ? { delete: false, duplicate: false } : {}),
    resolveFields: (data, { appState }) => questionFields(type, data.props as EditorQuestionProps, appState.data as unknown as EditorData),
    fields: questionFields(type, emptyQuestionProps(), undefined),
    render: (props) => <QuestionCanvas type={type} props={props as unknown as EditorQuestionProps} />,
  }
}

type StepRenderProps = { title: string; stepKey: RecruitingFormStepKey; questions: SlotComponent }
type RootRenderProps = { title: string; steps: SlotComponent }

function StepCanvas({ title, stepKey, questions: Questions }: StepRenderProps) {
  return (
    <section className="flex flex-col gap-3 rounded-xl border border-border bg-background/60 p-4" data-testid="editor-step" data-step={stepKey}>
      <h3 className="text-sm font-semibold text-foreground">
        <span className="mr-2 text-muted-foreground">Step {RECRUITING_FORM_STEPS.indexOf(stepKey) + 1}</span>{title}
      </h3>
      <Questions className="flex flex-col gap-3" minEmptyHeight={72} />
    </section>
  )
}

function RootCanvas({ title, steps: Steps }: RootRenderProps) {
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 p-4 sm:p-6">
      <h2 className="text-xl font-semibold text-foreground">{title}</h2>
      <Steps className="flex flex-col gap-4" />
    </div>
  )
}

export const formEditorConfig: Config = {
  categories: {
    questions: { title: 'Add a question', components: RECRUITING_NEW_QUESTION_TYPES.map((type) => EDITOR_COMPONENT_BY_TYPE[type]) },
    core: { components: EDITOR_QUESTION_COMPONENTS.filter((name) => !(RECRUITING_NEW_QUESTION_TYPES as readonly string[]).includes(EDITOR_TYPE_BY_COMPONENT[name])), visible: false },
    structure: { components: [EDITOR_STEP_COMPONENT], visible: false },
  },
  components: {
    ...Object.fromEntries(EDITOR_QUESTION_COMPONENTS.map((name) => [name, questionComponent(EDITOR_TYPE_BY_COMPONENT[name])])),
    [EDITOR_STEP_COMPONENT]: {
      label: 'Step',
      fields: {
        title: { type: 'text', label: 'Step title' },
        questions: { type: 'slot', allow: EDITOR_QUESTION_COMPONENTS },
      },
      permissions: { delete: false, duplicate: false, drag: false },
      render: (props) => <StepCanvas {...(props as unknown as StepRenderProps)} />,
    },
  },
  root: {
    fields: {
      title: { type: 'text', label: 'Form title' },
      steps: { type: 'slot', allow: [EDITOR_STEP_COMPONENT] },
    },
    render: (props: object) => <RootCanvas {...(props as RootRenderProps)} />,
  },
}
