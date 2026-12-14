// Maps the WiSe 2026/27 Tally export ("Apply to be a TBC Member", 34 columns) onto form v1 keys
// (`lib/recruiting/form-v1.json`): typed columns, `answers` and `department_ratings`.
import {
  DEPARTMENTS,
  normalizeDepartment,
  normalizeDegree,
  normalizeEmail,
  normalizeHours,
  normalizeRating,
  normalizeSemester,
  normalizeUniversity,
  parseLocalDateTime,
  text,
  url,
  yesNo,
} from './normalize.mjs'

/** Header text → comparable key (case, whitespace, curly quotes and Tally's typos do not matter). */
export function headerKey(header) {
  return String(header ?? '')
    .replace(/^﻿/, '')
    .replace(/[’‘]/g, "'")
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
}

/**
 * Tally columns in export order. `match` is tested against `headerKey(header)`; `key` is the internal
 * name. Department rating columns are matched by their exact department name.
 */
export const TALLY_COLUMNS = [
  { key: 'submission_id', match: (h) => h === 'submission id' },
  { key: 'respondent_id', match: (h) => h === 'respondent id' },
  { key: 'submitted_at', match: (h) => h === 'submitted at' },
  { key: 'full_name', match: (h) => h.startsWith('what is your full name') },
  { key: 'email', match: (h) => h.startsWith('what is your email') },
  { key: 'linkedin_url', match: (h) => h.startsWith('what is your linkedin') },
  { key: 'github_url', match: (h) => h.startsWith('what is your github') },
  { key: 'in_munich', match: (h) => h.startsWith('are you located in munich') },
  { key: 'motivation_remote', match: (h) => h.startsWith('we are a club located in munich') },
  { key: 'university', match: (h) => h.startsWith('which university are you enrolled in') },
  { key: 'university_other', match: (h) => h === 'university name' },
  { key: 'subject', match: (h) => h.startsWith('what subject do you study') },
  { key: 'degree', match: (h) => h.startsWith('which degree are you currently pursuing') },
  { key: 'degree_other', match: (h) => h === 'please specify' },
  { key: 'semester', match: (h) => h.startsWith('which semester are you in') },
  { key: 'blockchain_connection', match: (h) => h.startsWith("what's your connection to blockchain") },
  { key: 'proud_projects', match: (h) => h.startsWith('what projects are you most proud of') },
  { key: 'stand_out', match: (h) => h.startsWith('what makes you stand out') },
  { key: 'cv_link', match: (h) => h.startsWith('please upload your cv') },
  { key: 'hackathon_before', match: (h) => h.startsWith('have you ever taken part in a hackathon') },
  { key: 'hackathon_experience', match: (h) => h.startsWith('what was your experience like') },
  { key: 'own_initiative', match: (h) => h === 'own initiative!' || h === 'own initiative' },
  ...DEPARTMENTS.map((department) => ({ key: `rating:${department}`, match: (h) => normalizeDepartment(h) === department })),
  { key: 'hours_per_week', match: (h) => h.startsWith('how many hours per week') },
  { key: 'onboarding_choice', match: (h) => h === 'onboarding availability' },
  { key: 'onboarding_checkbox', match: (h) => h.startsWith('onboarding availability (') },
  { key: 'privacy_choice', match: (h) => h === 'untitled checkboxes field' || h === 'privacy policy' },
  { key: 'privacy_checkbox', match: (h) => (h.startsWith('untitled checkboxes field (') || h.startsWith('privacy policy (')) && h.includes('privacy policy') },
]

const REQUIRED_COLUMNS = ['submission_id', 'submitted_at', 'full_name', 'email']

/** Resolves header positions. Throws when a required column is missing; lists unknown headers. */
export function resolveTallyColumns(headers) {
  const keys = headers.map(headerKey)
  const positions = {}
  const used = new Set()
  for (const column of TALLY_COLUMNS) {
    const index = keys.findIndex((key, position) => !used.has(position) && column.match(key))
    if (index >= 0) {
      positions[column.key] = index
      used.add(index)
    }
  }
  const missingRequired = REQUIRED_COLUMNS.filter((key) => positions[key] === undefined)
  if (missingRequired.length > 0) throw new Error(`Tally CSV is missing required columns: ${missingRequired.join(', ')}`)
  const missing = TALLY_COLUMNS.map((column) => column.key).filter((key) => positions[key] === undefined)
  const unknown = headers.filter((_, index) => !used.has(index)).length
  return { positions, missing, unknown }
}

/**
 * One Tally row → application parts. Returns
 * `{ submissionId, respondentId, emailNormalized, submittedAt, columns, answers, departmentRatings, hasCvLink, warnings }`.
 * `warnings` are codes; the caller attaches the row reference.
 */
export function mapTallyRecord(record, positions, { timeZone = 'UTC' } = {}) {
  const get = (key) => (positions[key] === undefined ? '' : record[positions[key]] ?? '')
  const warnings = []
  const warn = (code) => code && warnings.push(code)
  const answers = {}
  const keepRaw = (key, original, result) => {
    warn(result.warning)
    if (result.changed && text(original) !== null) answers[`${key}_raw`] = text(original)
  }

  const submissionId = text(get('submission_id'))
  const respondentId = text(get('respondent_id'))
  const submittedAt = parseLocalDateTime(get('submitted_at'), timeZone)
  if (!submittedAt) warn('submitted_at_invalid')

  const email = text(get('email'))
  const emailNormalized = normalizeEmail(email)
  if (!emailNormalized || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailNormalized)) warn('email_invalid')
  const fullName = text(get('full_name'))?.replace(/\s+/g, ' ') ?? null
  if (!fullName) warn('name_missing')

  const linkedin = url(get('linkedin_url'))
  keepRaw('linkedin_url', get('linkedin_url'), linkedin)
  if (!linkedin.value && !linkedin.warning) warn('linkedin_missing')
  const github = url(get('github_url'))
  keepRaw('github_url', get('github_url'), github)

  const inMunich = yesNo(get('in_munich'))
  if (inMunich === null) warn('in_munich_unknown')
  const university = normalizeUniversity(get('university'), get('university_other'))
  keepRaw('university', get('university'), university)
  const degree = normalizeDegree(get('degree'), get('degree_other'))
  keepRaw('degree', get('degree'), degree)
  const semester = normalizeSemester(get('semester'))
  keepRaw('semester', get('semester'), semester)
  const hours = normalizeHours(get('hours_per_week'))
  keepRaw('hours_per_week', get('hours_per_week'), hours)
  const hackathonBefore = yesNo(get('hackathon_before'))
  if (hackathonBefore === null) warn('hackathon_unknown')

  const onboardingCheckbox = yesNo(get('onboarding_checkbox'))
  const onboardingAvailable = onboardingCheckbox === true || text(get('onboarding_choice')) !== null
  const privacyConsent = yesNo(get('privacy_checkbox')) === true || text(get('privacy_choice')) !== null
  if (!privacyConsent) warn('consent_missing')

  const departmentRatings = {}
  for (const department of DEPARTMENTS) {
    const rating = normalizeRating(get(`rating:${department}`))
    warn(rating.warning)
    if (rating.value !== null) departmentRatings[department] = rating.value
  }

  for (const key of ['blockchain_connection', 'proud_projects', 'stand_out', 'own_initiative']) {
    const value = text(get(key))
    if (value !== null) answers[key] = value
  }
  const hackathonExperience = text(get('hackathon_experience'))
  if (hackathonExperience !== null) answers.hackathon_experience = hackathonExperience
  if (submissionId) answers.tally_submission_id = submissionId
  if (respondentId) answers.tally_respondent_id = respondentId

  const columns = {
    full_name: fullName,
    email,
    email_normalized: emailNormalized,
    linkedin_url: linkedin.value,
    github_url: github.value,
    in_munich: inMunich,
    motivation_remote: text(get('motivation_remote')),
    university: university.value,
    university_other: university.value === 'Other' ? university.other : null,
    subject: text(get('subject'))?.replace(/\s+/g, ' ') ?? null,
    degree: degree.value,
    degree_other: degree.value === 'Other' ? degree.other : null,
    semester: semester.value,
    hours_per_week: hours.value,
    hackathon_before: hackathonBefore,
    onboarding_available: onboardingAvailable,
    privacy_consent_at: privacyConsent ? submittedAt : null,
    submitted_at: submittedAt,
  }

  return {
    submissionId,
    respondentId,
    emailNormalized,
    submittedAt,
    columns,
    answers,
    departmentRatings,
    hasCvLink: text(get('cv_link')) !== null,
    warnings,
  }
}
