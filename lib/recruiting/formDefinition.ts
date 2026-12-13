// Application form definitions. Version 1 is the WiSe 2026/27 Tally form, kept word for word
// (decision C1), with better inputs (selects, number ranges, conditional questions).
//
// Single source of truth: `form-v1.json`. `supabase/recruiting.sql` seeds the identical JSON into
// `recruiting_form_versions` and `tests/recruiting-domain.spec.ts` checks that both match.
import formV1 from './form-v1.json'
import formV2 from './form-v2.json'

export const RECRUITING_FORM_STEPS = ['about_you', 'studies', 'your_story', 'departments', 'cv_consent'] as const
export type RecruitingFormStepKey = (typeof RECRUITING_FORM_STEPS)[number]

export type RecruitingFieldType =
  | 'short_text'
  | 'long_text'
  | 'email'
  | 'url'
  | 'select'
  | 'yes_no'
  | 'checkbox'
  | 'number'
  | 'rating_group'
  | 'file'
  | 'consent'

export type RecruitingFieldOption = { value: string; label: string }

/** Show the field only when another field's (normalized) answer equals `equals`. */
export type RecruitingShowIf = { field: string; equals: string | number | boolean }

/**
 * Where an answer is stored:
 * - a typed `recruiting_applications` column (`full_name`, `in_munich`, ...),
 * - `answers` → `recruiting_applications.answers[key]`,
 * - `department_ratings` → the jsonb column with one 0–5 rating per department,
 * - `cv_path` → the uploaded CV object path (not part of the answers payload),
 * - `privacy_consent_at` → the consent time (the answer must be `true`).
 */
export type RecruitingMapsTo = string

export type RecruitingFormField = {
  key: string
  step: RecruitingFormStepKey
  label: string
  help: string | null
  type: RecruitingFieldType
  required: boolean
  maps_to: RecruitingMapsTo
  options?: RecruitingFieldOption[]
  /** Free-text suggestions (datalist), not a closed list. */
  suggestions?: string[]
  min?: number
  max?: number
  maxLength?: number
  showIf?: RecruitingShowIf
  placeholder?: string
  /** Text next to a checkbox (`checkbox`, `consent`). */
  checkboxLabel?: string
  /** File fields: accepted MIME type and size limit. */
  accept?: string
  maxBytes?: number
}

export type RecruitingFormDefinition = {
  version: number
  title: string
  steps: { key: RecruitingFormStepKey; title: string }[]
  fields: RecruitingFormField[]
}

/** The answers payload sent to `recruiting_submit_application` (CV path goes separately). */
export type RecruitingAnswerValue = string | number | boolean | Record<string, number> | null
export type RecruitingAnswers = Record<string, RecruitingAnswerValue | undefined>

export const RECRUITING_FORM_V1 = formV1 as RecruitingFormDefinition
/** Version 2: version 1 with a date-independent onboarding question (`supabase/recruiting_e0_form_v2.sql`). */
export const RECRUITING_FORM_V2 = formV2 as RecruitingFormDefinition

export const RECRUITING_FORM_DEFINITIONS: Record<number, RecruitingFormDefinition> = {
  1: RECRUITING_FORM_V1,
  2: RECRUITING_FORM_V2,
}

export const RECRUITING_CURRENT_FORM_VERSION = 2

export function getFormDefinition(version: number): RecruitingFormDefinition | null {
  return RECRUITING_FORM_DEFINITIONS[version] ?? null
}

export function getFormField(definition: RecruitingFormDefinition, key: string): RecruitingFormField | null {
  return definition.fields.find((field) => field.key === key) ?? null
}

export function getStepFields(definition: RecruitingFormDefinition, step: RecruitingFormStepKey): RecruitingFormField[] {
  return definition.fields.filter((field) => field.step === step)
}

/** Fields whose answers live in `recruiting_applications.answers` (the long essays). */
export function getAnswerFields(definition: RecruitingFormDefinition): RecruitingFormField[] {
  return definition.fields.filter((field) => field.maps_to === 'answers')
}
