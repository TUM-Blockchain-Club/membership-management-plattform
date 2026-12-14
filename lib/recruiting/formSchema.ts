// Structural validation of an application form definition, used by the form editor before a new
// `recruiting_form_versions` row is published. Pure and I/O-free (browser, route and tests).
//
// The definition is a fixed contract with the website renderer and with the SQL validator
// `recruiting_prepare_application` (supabase/recruiting.sql). This module only lets through
// definitions both of them already understand, and protects the "core" questions other code
// depends on. `recruiting_check_form_definition` in supabase/recruiting_e11_form_editor.sql
// re-checks the same rules in the database.
import {
  RECRUITING_FORM_STEPS,
  type RecruitingFieldType,
  type RecruitingFormDefinition,
  type RecruitingFormField,
} from './formDefinition'

export const RECRUITING_FIELD_TYPES: readonly RecruitingFieldType[] = [
  'short_text', 'long_text', 'email', 'url', 'select', 'yes_no', 'checkbox', 'number', 'rating_group', 'file', 'consent',
]

/**
 * Types a new (non-core) question may have. New questions map to `recruiting_applications.answers`,
 * and `recruiting_prepare_application` keeps only string answers there: yes/no, checkbox, number
 * and rating answers would be dropped silently, so those types stay reserved for core fields.
 */
export const RECRUITING_NEW_QUESTION_TYPES = ['short_text', 'long_text', 'select', 'url', 'email'] as const
export type RecruitingNewQuestionType = (typeof RECRUITING_NEW_QUESTION_TYPES)[number]

/** Types a `showIf` condition may point at (the editor offers exactly these). */
export const RECRUITING_SHOW_IF_SOURCE_TYPES: readonly RecruitingFieldType[] = ['yes_no', 'checkbox', 'select']

/** Every form needs these `maps_to` targets: the insert, the website and the CV check rely on them. */
export const RECRUITING_REQUIRED_MAPS_TO = ['full_name', 'email', 'cv_path', 'privacy_consent_at'] as const

/** Properties of a core field the editor may change. Everything else is locked. */
export const RECRUITING_CORE_EDITABLE_PROPS = ['label', 'help', 'placeholder', 'checkboxLabel', 'suggestions', 'step'] as const

export const RECRUITING_FORM_LIMITS = {
  titleMaxLength: 120,
  stepTitleMaxLength: 80,
  labelMaxLength: 500,
  helpMaxLength: 1000,
  placeholderMaxLength: 200,
  checkboxLabelMaxLength: 500,
  optionLabelMaxLength: 200,
  optionValueMaxLength: 100,
  selectOptionsMin: 2,
  selectOptionsMax: 50,
  suggestionsMax: 50,
  suggestionMaxLength: 100,
  fieldsMax: 80,
  textMaxLengthMax: 10000,
  /** Keys: snake_case, 2–63 characters (they become JSON keys in `answers`). */
  keyPattern: /^[a-z][a-z0-9_]{1,62}$/,
} as const

/** Default `maxLength` for new questions, by type. */
export const RECRUITING_NEW_QUESTION_MAX_LENGTH: Record<RecruitingNewQuestionType, number | undefined> = {
  short_text: 300,
  long_text: 3000,
  url: 300,
  email: 254,
  select: undefined,
}

const TEXT_TYPES = new Set<RecruitingFieldType>(['short_text', 'long_text', 'email', 'url'])
const PLACEHOLDER_TYPES = new Set<RecruitingFieldType>(['short_text', 'long_text', 'email', 'url', 'number'])
const CHECKBOX_LABEL_TYPES = new Set<RecruitingFieldType>(['checkbox', 'consent'])
const OPTION_TYPES = new Set<RecruitingFieldType>(['select', 'rating_group'])
const RANGE_TYPES = new Set<RecruitingFieldType>(['number', 'rating_group'])

/** A core field feeds a typed column, the ratings, the CV or the consent; other code reads it. */
export function isCoreField(field: Pick<RecruitingFormField, 'maps_to'>): boolean {
  return field.maps_to !== 'answers'
}

export type RecruitingFormIssue = {
  /** Field key the issue belongs to, if any. */
  field?: string
  message: string
}

export type RecruitingFormValidationResult =
  | { ok: true; definition: RecruitingFormDefinition }
  | { ok: false; issues: RecruitingFormIssue[] }

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const isInteger = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value)

/** JSON with sorted object keys, so equal values compare equal whatever their key order. */
export function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`
  if (isObject(value)) {
    return `{${Object.keys(value).filter((key) => value[key] !== undefined).sort().map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`
  }
  return JSON.stringify(value)
}

/** The locked part of a core field: everything except the editable wording and the option labels. */
export function lockedCoreShape(field: RecruitingFormField): string {
  const locked: Record<string, unknown> = { ...field }
  for (const prop of RECRUITING_CORE_EDITABLE_PROPS) delete locked[prop]
  if (field.options) locked.options = field.options.map((option) => option.value)
  return stableStringify(locked)
}

/**
 * Validates and normalizes a candidate definition. With `base` (the definition the editor started
 * from), every core field of `base` must still exist with only its wording changed.
 * The result contains only known properties, trimmed, with `help: null` for empty help.
 */
export function validateFormDefinition(
  candidate: unknown,
  options: { base?: RecruitingFormDefinition | null; version?: number } = {},
): RecruitingFormValidationResult {
  const issues: RecruitingFormIssue[] = []
  const issue = (message: string, field?: string) => issues.push(field ? { field, message } : { message })
  const L = RECRUITING_FORM_LIMITS

  if (!isObject(candidate)) return { ok: false, issues: [{ message: 'The form must be a JSON object.' }] }

  const version = options.version ?? candidate.version
  if (!isInteger(version) || version < 1) issue('The form version must be a positive whole number.')

  const title = typeof candidate.title === 'string' ? candidate.title.trim() : ''
  if (!title || title.length > L.titleMaxLength) issue(`The form title must be 1–${L.titleMaxLength} characters.`)

  // Steps: exactly the website's five step keys, in order.
  const steps: RecruitingFormDefinition['steps'] = []
  if (!Array.isArray(candidate.steps) || candidate.steps.length !== RECRUITING_FORM_STEPS.length) {
    issue(`The form must have exactly the ${RECRUITING_FORM_STEPS.length} steps ${RECRUITING_FORM_STEPS.join(', ')}.`)
  } else {
    candidate.steps.forEach((step, index) => {
      const expected = RECRUITING_FORM_STEPS[index]
      if (!isObject(step) || step.key !== expected) {
        issue(`Step ${index + 1} must be "${expected}"; steps cannot be added, removed or reordered.`)
        return
      }
      const stepTitle = typeof step.title === 'string' ? step.title.trim() : ''
      if (!stepTitle || stepTitle.length > L.stepTitleMaxLength) issue(`The title of step ${index + 1} must be 1–${L.stepTitleMaxLength} characters.`)
      steps.push({ key: expected, title: stepTitle })
    })
  }

  if (!Array.isArray(candidate.fields) || candidate.fields.length === 0) {
    issue('The form needs at least one question.')
    return { ok: false, issues }
  }
  if (candidate.fields.length > L.fieldsMax) issue(`The form can have at most ${L.fieldsMax} questions.`)

  const fields: RecruitingFormField[] = []
  const seenKeys = new Set<string>()
  const seenColumns = new Set<string>()
  let lastStepIndex = 0

  candidate.fields.forEach((raw, index) => {
    if (!isObject(raw)) {
      issue(`Question ${index + 1} is not an object.`)
      return
    }
    const key = typeof raw.key === 'string' ? raw.key : ''
    const name = key || `question ${index + 1}`
    const fieldIssue = (message: string) => issue(message, key || undefined)
    const label = typeof raw.label === 'string' ? raw.label.trim() : ''
    const shown = label ? `“${label.length > 60 ? `${label.slice(0, 57)}…` : label}”` : name

    if (!L.keyPattern.test(key)) fieldIssue(`Question ${index + 1} has an invalid key "${key}" (snake_case, 2–63 characters).`)
    else if (seenKeys.has(key)) fieldIssue(`Two questions use the key "${key}".`)
    seenKeys.add(key)

    const type = raw.type as RecruitingFieldType
    if (!RECRUITING_FIELD_TYPES.includes(type)) {
      fieldIssue(`${shown} has an unknown type "${String(raw.type)}".`)
      return
    }
    const stepIndex = RECRUITING_FORM_STEPS.indexOf(raw.step as (typeof RECRUITING_FORM_STEPS)[number])
    if (stepIndex === -1) fieldIssue(`${shown} is not in one of the form's steps.`)
    else if (stepIndex < lastStepIndex) fieldIssue(`${shown} is out of order: questions must be listed step by step.`)
    else lastStepIndex = stepIndex

    if (!label || label.length > L.labelMaxLength) fieldIssue(`${shown}: the question text must be 1–${L.labelMaxLength} characters.`)
    let help: string | null = null
    if (raw.help !== null && raw.help !== undefined) {
      if (typeof raw.help !== 'string') fieldIssue(`${shown}: the help text must be text.`)
      else {
        help = raw.help.trim() || null
        if (help && help.length > L.helpMaxLength) fieldIssue(`${shown}: the help text can be at most ${L.helpMaxLength} characters.`)
      }
    }
    if (typeof raw.required !== 'boolean') fieldIssue(`${shown}: "required" must be true or false.`)
    const mapsTo = typeof raw.maps_to === 'string' ? raw.maps_to : ''
    if (!mapsTo) fieldIssue(`${shown} has no storage target (maps_to).`)
    else if (mapsTo !== 'answers') {
      if (seenColumns.has(mapsTo)) fieldIssue(`Two questions store their answer in "${mapsTo}".`)
      seenColumns.add(mapsTo)
    }

    const field: RecruitingFormField = {
      key,
      step: RECRUITING_FORM_STEPS[Math.max(stepIndex, 0)],
      label,
      help,
      type,
      required: raw.required === true,
      maps_to: mapsTo,
    }

    // Options (single choice, rating group).
    if (OPTION_TYPES.has(type)) {
      if (!Array.isArray(raw.options)) fieldIssue(`${shown} needs options.`)
      else {
        const values = new Set<string>()
        const min = type === 'select' ? L.selectOptionsMin : 1
        if (raw.options.length < min || raw.options.length > L.selectOptionsMax) fieldIssue(`${shown} needs ${min}–${L.selectOptionsMax} options.`)
        field.options = raw.options.map((option, optionIndex) => {
          const value = isObject(option) && typeof option.value === 'string' ? option.value.trim() : ''
          const optionLabel = isObject(option) && typeof option.label === 'string' ? option.label.trim() : ''
          if (!value || value.length > L.optionValueMaxLength) fieldIssue(`${shown}: option ${optionIndex + 1} needs a stored value of 1–${L.optionValueMaxLength} characters.`)
          else if (values.has(value)) fieldIssue(`${shown}: two options store the same value "${value}".`)
          values.add(value)
          if (!optionLabel || optionLabel.length > L.optionLabelMaxLength) fieldIssue(`${shown}: option ${optionIndex + 1} needs a label of 1–${L.optionLabelMaxLength} characters.`)
          return { value, label: optionLabel }
        })
      }
    } else if (raw.options !== undefined) fieldIssue(`${shown}: only single-choice and rating questions have options.`)

    // Ranges (number, rating group).
    for (const prop of ['min', 'max'] as const) {
      if (raw[prop] === undefined) continue
      if (!RANGE_TYPES.has(type)) fieldIssue(`${shown}: only number and rating questions have a ${prop}.`)
      else if (!isInteger(raw[prop])) fieldIssue(`${shown}: ${prop} must be a whole number.`)
      else field[prop] = raw[prop] as number
    }
    if (field.min !== undefined && field.max !== undefined && field.min > field.max) fieldIssue(`${shown}: min is larger than max.`)
    if (type === 'rating_group' && (field.min === undefined || field.max === undefined)) fieldIssue(`${shown} needs a min and max rating.`)

    // Text limits.
    if (raw.maxLength !== undefined) {
      if (!TEXT_TYPES.has(type)) fieldIssue(`${shown}: only text questions have a character limit.`)
      else if (!isInteger(raw.maxLength) || raw.maxLength < 1 || raw.maxLength > L.textMaxLengthMax) fieldIssue(`${shown}: the character limit must be 1–${L.textMaxLengthMax}.`)
      else field.maxLength = raw.maxLength
    }
    if (raw.placeholder !== undefined && raw.placeholder !== '') {
      if (!PLACEHOLDER_TYPES.has(type) || typeof raw.placeholder !== 'string') fieldIssue(`${shown}: this question type has no placeholder.`)
      else if (raw.placeholder.trim().length > L.placeholderMaxLength) fieldIssue(`${shown}: the placeholder can be at most ${L.placeholderMaxLength} characters.`)
      else if (raw.placeholder.trim()) field.placeholder = raw.placeholder.trim()
    }
    if (raw.suggestions !== undefined) {
      if (type !== 'short_text' || !Array.isArray(raw.suggestions)) fieldIssue(`${shown}: only short text questions have suggestions.`)
      else {
        const suggestions = raw.suggestions.map((item) => (typeof item === 'string' ? item.trim() : '')).filter(Boolean)
        if (suggestions.length !== raw.suggestions.length) fieldIssue(`${shown}: suggestions must be non-empty text.`)
        if (suggestions.length > L.suggestionsMax || suggestions.some((item) => item.length > L.suggestionMaxLength)) {
          fieldIssue(`${shown}: at most ${L.suggestionsMax} suggestions of up to ${L.suggestionMaxLength} characters.`)
        }
        if (suggestions.length) field.suggestions = suggestions
      }
    }
    if (raw.checkboxLabel !== undefined && raw.checkboxLabel !== '') {
      if (!CHECKBOX_LABEL_TYPES.has(type) || typeof raw.checkboxLabel !== 'string') fieldIssue(`${shown}: only checkbox questions have a checkbox text.`)
      else if (raw.checkboxLabel.trim().length > L.checkboxLabelMaxLength) fieldIssue(`${shown}: the checkbox text can be at most ${L.checkboxLabelMaxLength} characters.`)
      else if (raw.checkboxLabel.trim()) field.checkboxLabel = raw.checkboxLabel.trim()
    }
    if (raw.accept !== undefined || raw.maxBytes !== undefined) {
      if (type !== 'file') fieldIssue(`${shown}: only file uploads have accepted types and a size limit.`)
      else {
        if (typeof raw.accept === 'string') field.accept = raw.accept
        if (isInteger(raw.maxBytes)) field.maxBytes = raw.maxBytes
      }
    }

    // Conditions: the source must come earlier (SQL and the website evaluate in order).
    if (raw.showIf !== undefined) {
      const showIf = raw.showIf
      const source = isObject(showIf) && typeof showIf.field === 'string' ? fields.find((item) => item.key === showIf.field) : undefined
      if (!isObject(showIf) || !source) fieldIssue(`${shown} is shown only after a question that does not come before it.`)
      else if (!RECRUITING_SHOW_IF_SOURCE_TYPES.includes(source.type)) fieldIssue(`${shown}: conditions can only depend on yes/no, checkbox or single-choice questions.`)
      else {
        const equals = showIf.equals
        const valid = source.type === 'select'
          ? typeof equals === 'string' && (source.options ?? []).some((option) => option.value === equals)
          : typeof equals === 'boolean'
        if (!valid) fieldIssue(`${shown}: the condition value does not match the answers of “${source.label}”.`)
        else field.showIf = { field: source.key, equals: equals as string | boolean }
      }
    }

    // New and other non-core questions store their (string) answer in `answers`.
    if (mapsTo === 'answers' && !(RECRUITING_NEW_QUESTION_TYPES as readonly string[]).includes(type)) {
      fieldIssue(`${shown}: questions stored in "answers" can only be short text, long text, link, email or single choice.`)
    }
    if (mapsTo === 'answers' && TEXT_TYPES.has(type) && field.maxLength === undefined) fieldIssue(`${shown} needs a character limit.`)

    fields.push(field)
  })

  const stepsWithFields = new Set(fields.map((field) => field.step))
  for (const step of steps) {
    if (!stepsWithFields.has(step.key)) issue(`Step “${step.title}” has no questions.`)
  }
  for (const target of RECRUITING_REQUIRED_MAPS_TO) {
    if (!fields.some((field) => field.maps_to === target)) issue(`The form must keep the question stored in "${target}".`)
  }

  // Core fields of the version being edited: present, same type, mapping, options and limits.
  if (options.base) {
    const byKey = new Map(fields.map((field) => [field.key, field]))
    const baseCoreKeys = new Set<string>()
    for (const baseField of options.base.fields) {
      if (!isCoreField(baseField)) continue
      baseCoreKeys.add(baseField.key)
      const next = byKey.get(baseField.key)
      if (!next) {
        issue(`The core question “${baseField.label}” (${baseField.key}) cannot be removed.`, baseField.key)
        continue
      }
      if (next.type !== baseField.type || next.maps_to !== baseField.maps_to) {
        issue(`The core question “${baseField.label}” cannot change its type or where its answer is stored.`, baseField.key)
      } else if (lockedCoreShape(next) !== lockedCoreShape(baseField)) {
        issue(`The core question “${baseField.label}” can only be reworded (text, help, option labels); its key, required flag, options, limits and conditions are locked.`, baseField.key)
      }
    }
    for (const field of fields) {
      if (isCoreField(field) && !baseCoreKeys.has(field.key)) {
        issue(`“${field.label}” cannot store its answer in "${field.maps_to}"; new questions are stored in "answers".`, field.key)
      }
    }
  }

  if (issues.length) return { ok: false, issues }
  return { ok: true, definition: { version: version as number, title, steps, fields } }
}
