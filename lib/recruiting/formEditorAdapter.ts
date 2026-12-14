// Converts an application form definition to the data tree of the visual form editor (Puck,
// `@puckeditor/core`) and back. Pure and I/O-free; it only shares the data *shape* with Puck, so
// tests and the server can use it without loading the editor.
//
// Editor tree:
//   root.props = { title, steps: [Step, ...] }               (steps is a slot that only allows Step)
//   Step.props = { id, stepKey, title, questions: [...] }    (one fixed Step per website step)
//   <Question>.props = { id, fieldKey, label, help, required, maps_to, ... }   (component name = type)
//
// Every definition property has a prop, so a definition survives toEditorData → fromEditorData
// unchanged (tests/recruiting-form-editor.spec.ts checks versions 1 and 2).
import {
  RECRUITING_FORM_STEPS,
  type RecruitingFieldType,
  type RecruitingFormDefinition,
  type RecruitingFormField,
  type RecruitingFormStepKey,
} from './formDefinition'

export const EDITOR_STEP_COMPONENT = 'Step'

/** Puck component name per field type. */
export const EDITOR_COMPONENT_BY_TYPE = {
  short_text: 'ShortText',
  long_text: 'LongText',
  email: 'Email',
  url: 'Link',
  select: 'SingleChoice',
  yes_no: 'YesNo',
  checkbox: 'Checkbox',
  number: 'Number',
  rating_group: 'RatingGroup',
  file: 'FileUpload',
  consent: 'Consent',
} as const satisfies Record<RecruitingFieldType, string>

export type EditorQuestionComponent = (typeof EDITOR_COMPONENT_BY_TYPE)[RecruitingFieldType]

export const EDITOR_TYPE_BY_COMPONENT = Object.fromEntries(
  Object.entries(EDITOR_COMPONENT_BY_TYPE).map(([type, component]) => [component, type]),
) as Record<EditorQuestionComponent, RecruitingFieldType>

export const EDITOR_QUESTION_COMPONENTS = Object.values(EDITOR_COMPONENT_BY_TYPE) as EditorQuestionComponent[]

export type EditorOption = { value: string; label: string }

/** Props of every question component. Empty strings/arrays stand for "not set". */
export type EditorQuestionProps = {
  id: string
  /** The field `key` (named differently because Puck spreads props into JSX, where `key` is reserved). */
  fieldKey: string
  label: string
  help: string
  required: boolean
  maps_to: string
  placeholder: string
  checkboxLabel: string
  options: EditorOption[]
  suggestions: { value: string }[]
  /** Key of the question this one depends on ('' = always shown). */
  showIfField: string
  /** The answer that shows it, as text: 'true'/'false' for yes/no and checkbox, the option value for single choice. */
  showIfEquals: string
  maxLength?: number
  min?: number
  max?: number
  accept?: string
  maxBytes?: number
}

export type EditorQuestionItem = { type: EditorQuestionComponent; props: EditorQuestionProps }
export type EditorStepProps = { id: string; stepKey: RecruitingFormStepKey; title: string; questions: EditorQuestionItem[] }
export type EditorStepItem = { type: typeof EDITOR_STEP_COMPONENT; props: EditorStepProps }
export type EditorRootProps = { title: string; steps: EditorStepItem[] }
/** Structurally a Puck `Data` value. */
export type EditorData = { root: { props: EditorRootProps }; content: never[]; zones?: Record<string, never[]> }

export const editorIdForKey = (key: string) => `field-${key}`

/** The answer key a new question gets: stable per editor item, `q_` + 8 characters of its id. */
export function keyFromEditorId(id: string): string {
  const compact = id.toLowerCase().replace(/[^a-z0-9]/g, '')
  return `q_${compact.slice(-8).padStart(8, '0')}`
}

export function emptyQuestionProps(overrides: Partial<EditorQuestionProps> = {}): EditorQuestionProps {
  return {
    id: '',
    fieldKey: '',
    label: '',
    help: '',
    required: false,
    maps_to: 'answers',
    placeholder: '',
    checkboxLabel: '',
    options: [],
    suggestions: [],
    showIfField: '',
    showIfEquals: '',
    ...overrides,
  }
}

export function fieldToQuestionProps(field: RecruitingFormField): EditorQuestionProps {
  return emptyQuestionProps({
    id: editorIdForKey(field.key),
    fieldKey: field.key,
    label: field.label,
    help: field.help ?? '',
    required: field.required,
    maps_to: field.maps_to,
    placeholder: field.placeholder ?? '',
    checkboxLabel: field.checkboxLabel ?? '',
    options: field.options?.map((option) => ({ value: option.value, label: option.label })) ?? [],
    suggestions: field.suggestions?.map((value) => ({ value })) ?? [],
    showIfField: field.showIf?.field ?? '',
    showIfEquals: field.showIf ? String(field.showIf.equals) : '',
    ...(field.maxLength !== undefined ? { maxLength: field.maxLength } : {}),
    ...(field.min !== undefined ? { min: field.min } : {}),
    ...(field.max !== undefined ? { max: field.max } : {}),
    ...(field.accept !== undefined ? { accept: field.accept } : {}),
    ...(field.maxBytes !== undefined ? { maxBytes: field.maxBytes } : {}),
  })
}

export function toEditorData(definition: RecruitingFormDefinition): EditorData {
  const titles = new Map(definition.steps.map((step) => [step.key, step.title]))
  return {
    root: {
      props: {
        title: definition.title,
        steps: RECRUITING_FORM_STEPS.map((stepKey) => ({
          type: EDITOR_STEP_COMPONENT,
          props: {
            id: `step-${stepKey}`,
            stepKey,
            title: titles.get(stepKey) ?? stepKey,
            questions: definition.fields
              .filter((field) => field.step === stepKey)
              .map((field) => ({ type: EDITOR_COMPONENT_BY_TYPE[field.type], props: fieldToQuestionProps(field) })),
          },
        })),
      },
    },
    content: [],
  }
}

const isQuestion = (item: { type: string }): item is EditorQuestionItem => item.type in EDITOR_TYPE_BY_COMPONENT

/** All questions in form order with their step. */
export function listEditorQuestions(data: Pick<EditorData, 'root'>): { item: EditorQuestionItem; stepKey: RecruitingFormStepKey }[] {
  const steps = (data.root?.props?.steps ?? []) as EditorStepItem[]
  return steps.flatMap((step) => (step.props.questions ?? []).filter(isQuestion).map((item) => ({ item, stepKey: step.props.stepKey })))
}

/**
 * The answer key of every question (by editor id): its own key, or one derived from the editor id
 * for a new question and for a duplicate whose key is already taken earlier in the form.
 */
export function effectiveQuestionKeys(data: Pick<EditorData, 'root'>): Map<string, string> {
  const keys = new Map<string, string>()
  const used = new Set<string>()
  for (const { item } of listEditorQuestions(data)) {
    let key = item.props.fieldKey?.trim() ?? ''
    if (!key || used.has(key)) {
      const base = keyFromEditorId(item.props.id)
      key = base
      for (let suffix = 2; used.has(key); suffix++) key = `${base}_${suffix}`
    }
    used.add(key)
    keys.set(item.props.id, key)
  }
  return keys
}

const finite = (value: unknown): number | undefined => (typeof value === 'number' && Number.isFinite(value) ? value : undefined)

function decodeShowIfEquals(sourceType: RecruitingFieldType | undefined, value: string): string | number | boolean {
  if (sourceType === 'yes_no' || sourceType === 'checkbox') return value === 'true'
  if (sourceType === 'number') return Number(value)
  return value
}

/** One question back to a field, keeping only the properties its type uses. */
export function questionToField(
  type: RecruitingFieldType,
  props: EditorQuestionProps,
  stepKey: RecruitingFormStepKey,
  key: string,
  sourceTypes: Map<string, RecruitingFieldType> = new Map(),
): RecruitingFormField {
  const field: RecruitingFormField = {
    key,
    step: stepKey,
    label: (props.label ?? '').trim(),
    help: (props.help ?? '').trim() || null,
    type,
    required: props.required === true,
    maps_to: props.maps_to || 'answers',
  }
  if (type === 'select' || type === 'rating_group') {
    field.options = (props.options ?? []).map((option) => {
      const label = (option.label ?? '').trim()
      // A new option without a stored value stores its label.
      return { value: (option.value ?? '').trim() || label, label }
    })
  }
  const suggestions = (props.suggestions ?? []).map((item) => (item.value ?? '').trim()).filter(Boolean)
  if (suggestions.length) field.suggestions = suggestions
  const min = finite(props.min)
  const max = finite(props.max)
  const maxLength = finite(props.maxLength)
  const maxBytes = finite(props.maxBytes)
  if (min !== undefined) field.min = min
  if (max !== undefined) field.max = max
  if (maxLength !== undefined) field.maxLength = maxLength
  if (props.showIfField) field.showIf = { field: props.showIfField, equals: decodeShowIfEquals(sourceTypes.get(props.showIfField), props.showIfEquals ?? '') }
  if (props.placeholder?.trim()) field.placeholder = props.placeholder.trim()
  if (props.checkboxLabel?.trim()) field.checkboxLabel = props.checkboxLabel.trim()
  if (props.accept !== undefined) field.accept = props.accept
  if (maxBytes !== undefined) field.maxBytes = maxBytes
  return field
}

/** The editor tree back to a definition (not yet validated: see `validateFormDefinition`). */
export function fromEditorData(data: Pick<EditorData, 'root'>, options: { version: number }): RecruitingFormDefinition {
  const steps = (data.root?.props?.steps ?? []) as EditorStepItem[]
  const keys = effectiveQuestionKeys(data)
  const questions = listEditorQuestions(data)
  const sourceTypes = new Map(questions.map(({ item }) => [keys.get(item.props.id)!, EDITOR_TYPE_BY_COMPONENT[item.type]]))
  return {
    version: options.version,
    title: (data.root?.props?.title ?? '').trim(),
    steps: steps.map((step) => ({ key: step.props.stepKey, title: (step.props.title ?? '').trim() })),
    fields: questions.map(({ item, stepKey }) =>
      questionToField(EDITOR_TYPE_BY_COMPONENT[item.type], item.props, stepKey, keys.get(item.props.id)!, sourceTypes)),
  }
}
