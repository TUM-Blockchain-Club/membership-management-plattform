// Validates application answers against a form definition. Mirrors `recruiting_prepare_application`
// in `supabase/recruiting.sql` rule for rule; the database is the final authority.
import { isExpectedUrlHost, normalizeDepartmentName } from './constants'
import type {
  RecruitingAnswers,
  RecruitingFormDefinition,
  RecruitingFormField,
  RecruitingFormStepKey,
} from './formDefinition'

export type RecruitingFieldErrorReason =
  | 'required'
  | 'type'
  | 'too_long'
  | 'option'
  | 'range'
  | 'format'
  | 'consent'

export type RecruitingFieldError = { field: string; reason: RecruitingFieldErrorReason }

export type RecruitingNormalizedValue = string | number | boolean | Record<string, number> | null

export type RecruitingValidationResult =
  | { ok: true; values: Record<string, RecruitingNormalizedValue> }
  | { ok: false; error: 'invalid_field'; field: string; reason: RecruitingFieldErrorReason }

export type RecruitingAllValidationResult =
  | { ok: true; values: Record<string, RecruitingNormalizedValue> }
  | {
      ok: false
      error: 'invalid_field'
      errors: RecruitingFieldError[]
      field: string
      reason: RecruitingFieldErrorReason
    }

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const URL_PATTERN = /^https?:\/\/[^\s/]+\.\S+$/i
const BARE_DOMAIN_PATTERN = /^[^\s/:]+\.[^\s]+$/

/** Character count as Postgres `char_length` sees it (code points, not UTF-16 units). */
export const charLength = (value: string) => [...value].length

/** Adds `https://` to bare links such as `linkedin.com/in/x`, like the database does. */
export function normalizeUrl(value: string): string {
  const trimmed = value.trim()
  if (/^https?:\/\//i.test(trimmed)) return trimmed
  return BARE_DOMAIN_PATTERN.test(trimmed) ? `https://${trimmed}` : trimmed
}

function isMissing(value: unknown): boolean {
  if (value === undefined || value === null) return true
  if (typeof value === 'string') return value.trim() === ''
  if (typeof value === 'object' && !Array.isArray(value)) return Object.keys(value as object).length === 0
  return false
}

export function isFieldVisible(
  field: RecruitingFormField,
  values: Record<string, RecruitingNormalizedValue | undefined>,
): boolean {
  if (!field.showIf) return true
  const dependency = values[field.showIf.field]
  return dependency !== undefined && dependency !== null && dependency === field.showIf.equals
}

type FieldCheck = { ok: true; value: RecruitingNormalizedValue } | { ok: false; reason: RecruitingFieldErrorReason }

function checkField(field: RecruitingFormField, raw: unknown): FieldCheck {
  if (isMissing(raw)) return field.required ? { ok: false, reason: 'required' } : { ok: true, value: null }
  const tooLong = (value: string) => field.maxLength !== undefined && charLength(value) > field.maxLength

  switch (field.type) {
    case 'short_text':
    case 'long_text': {
      if (typeof raw !== 'string') return { ok: false, reason: 'type' }
      const value = raw.trim()
      return tooLong(value) ? { ok: false, reason: 'too_long' } : { ok: true, value }
    }
    case 'email': {
      if (typeof raw !== 'string') return { ok: false, reason: 'type' }
      const value = raw.trim()
      if (tooLong(value)) return { ok: false, reason: 'too_long' }
      return EMAIL_PATTERN.test(value) ? { ok: true, value } : { ok: false, reason: 'format' }
    }
    case 'url': {
      if (typeof raw !== 'string') return { ok: false, reason: 'type' }
      const value = normalizeUrl(raw)
      if (tooLong(value)) return { ok: false, reason: 'too_long' }
      if (!URL_PATTERN.test(value)) return { ok: false, reason: 'format' }
      if (field.key === 'linkedin_url' && !isExpectedUrlHost(value, 'linkedin.com')) {
        return { ok: false, reason: 'format' }
      }
      if (field.key === 'github_url' && !isExpectedUrlHost(value, 'github.com')) {
        return { ok: false, reason: 'format' }
      }
      return { ok: true, value }
    }
    case 'select': {
      if (typeof raw !== 'string') return { ok: false, reason: 'type' }
      const value = raw.trim()
      return field.options?.some((option) => option.value === value)
        ? { ok: true, value }
        : { ok: false, reason: 'option' }
    }
    case 'yes_no':
    case 'checkbox':
      return typeof raw === 'boolean' ? { ok: true, value: raw } : { ok: false, reason: 'type' }
    case 'consent':
      if (typeof raw !== 'boolean') return { ok: false, reason: 'type' }
      return raw ? { ok: true, value: true } : { ok: false, reason: field.required ? 'consent' : 'type' }
    case 'number': {
      if (typeof raw !== 'number' || !Number.isInteger(raw)) return { ok: false, reason: 'type' }
      if ((field.min !== undefined && raw < field.min) || (field.max !== undefined && raw > field.max)) {
        return { ok: false, reason: 'range' }
      }
      return { ok: true, value: raw }
    }
    case 'rating_group': {
      if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return { ok: false, reason: 'type' }
      const rawRatings = raw as Record<string, unknown>
      const keys = (field.options ?? []).map((option) => option.value)
      const mapLegacyDepartments = keys.includes('External Relations') && !keys.includes('External Affairs')
      const ratings: Record<string, unknown> = {}
      for (const [k, v] of Object.entries(rawRatings)) {
        const mappedKey = mapLegacyDepartments ? (normalizeDepartmentName(k) ?? k) : k
        if (mappedKey === k) {
          ratings[mappedKey] = v
        } else if (rawRatings[mappedKey] === undefined || rawRatings[mappedKey] === null) {
          ratings[mappedKey] = v
        }
      }
      if (Object.keys(ratings).some((key) => !keys.includes(key))) return { ok: false, reason: 'option' }
      const value: Record<string, number> = {}
      for (const key of keys) {
        const rating = ratings[key]
        if (rating === undefined || rating === null) return { ok: false, reason: 'required' }
        if (typeof rating !== 'number' || !Number.isInteger(rating)) return { ok: false, reason: 'type' }
        if ((field.min !== undefined && rating < field.min) || (field.max !== undefined && rating > field.max)) {
          return { ok: false, reason: 'range' }
        }
        value[key] = rating
      }
      return { ok: true, value }
    }
    case 'file':
      return { ok: true, value: null }
  }
}

/**
 * Validates and normalizes every field (except `file`, which travels as `cv_path`).
 * Hidden conditional fields are ignored and returned as `null`.
 */
export function validateApplicationAnswers(
  definition: RecruitingFormDefinition,
  answers: RecruitingAnswers,
  options: { step?: RecruitingFormStepKey } = {},
): RecruitingValidationResult {
  const values: Record<string, RecruitingNormalizedValue> = {}
  for (const field of definition.fields) {
    if (field.type === 'file') continue
    if (!isFieldVisible(field, values)) {
      values[field.key] = null
      continue
    }
    const result = checkField(field, answers[field.key])
    if (!result.ok) {
      if (options.step && field.step !== options.step) {
        values[field.key] = null
        continue
      }
      return { ok: false, error: 'invalid_field', field: field.key, reason: result.reason }
    }
    values[field.key] = result.value
  }
  return { ok: true, values }
}

/**
 * Validates and normalizes every visible field, collecting all field errors rather than stopping
 * at the first one. Hidden conditional fields are ignored and returned as `null`.
 */
export function validateAllApplicationAnswers(
  definition: RecruitingFormDefinition,
  answers: RecruitingAnswers,
  options: { step?: RecruitingFormStepKey } = {},
): RecruitingAllValidationResult {
  const values: Record<string, RecruitingNormalizedValue> = {}
  const errors: RecruitingFieldError[] = []
  for (const field of definition.fields) {
    if (field.type === 'file') continue
    if (!isFieldVisible(field, values)) {
      values[field.key] = null
      continue
    }
    const result = checkField(field, answers[field.key])
    if (!result.ok) {
      values[field.key] = null
      if (options.step && field.step !== options.step) {
        continue
      }
      errors.push({ field: field.key, reason: result.reason })
      continue
    }
    values[field.key] = result.value
  }
  if (errors.length > 0) {
    return {
      ok: false,
      error: 'invalid_field',
      errors,
      field: errors[0].field,
      reason: errors[0].reason,
    }
  }
  return { ok: true, values }
}

/** Validates only one step of the multi-step form (earlier answers still drive `showIf`). */
export function validateFormStep(
  definition: RecruitingFormDefinition,
  step: RecruitingFormStepKey,
  answers: RecruitingAnswers,
): RecruitingValidationResult {
  return validateApplicationAnswers(definition, answers, { step })
}

/** How normalized values land in `recruiting_applications`, mirroring the SQL mapping. */
export function mapAnswersToColumns(
  definition: RecruitingFormDefinition,
  values: Record<string, RecruitingNormalizedValue>,
): { columns: Record<string, string | number | boolean | null>; answers: Record<string, string>; department_ratings: Record<string, number>; privacy_consent: boolean } {
  const columns: Record<string, string | number | boolean | null> = {}
  const answers: Record<string, string> = {}
  let departmentRatings: Record<string, number> = {}
  let privacyConsent = false
  for (const field of definition.fields) {
    const value = values[field.key]
    if (field.type === 'file') continue
    if (field.maps_to === 'answers') {
      if (typeof value === 'string') answers[field.key] = value
    } else if (field.maps_to === 'department_ratings') {
      if (value && typeof value === 'object') departmentRatings = value
    } else if (field.maps_to === 'privacy_consent_at') {
      privacyConsent = value === true
    } else {
      columns[field.maps_to] = value === undefined || (typeof value === 'object' && value !== null) ? null : value
    }
  }
  return { columns, answers, department_ratings: departmentRatings, privacy_consent: privacyConsent }
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase()
}
