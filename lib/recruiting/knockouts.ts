// Knockout warnings and informational badges (plan 9, coordination §1.4). Warnings are only shown;
// nobody is ever rejected automatically.

export type RecruitingWarningKey =
  | 'not_in_munich'
  | 'possibly_not_student'
  | 'low_hours'
  | 'no_onboarding'
  | 'duplicate_name'

export type RecruitingWarningSeverity = 'knockout' | 'info'

export type RecruitingWarning = {
  key: RecruitingWarningKey
  severity: RecruitingWarningSeverity
  label: string
  detail: string
}

export type RecruitingKnockoutInput = {
  id?: string
  full_name?: string | null
  in_munich: boolean | null
  degree: string | null
  semester: string | null
  hours_per_week: number | null
  onboarding_available: boolean | null
}

/** Hours below this get the informational "low hours" badge. */
export const LOW_HOURS_THRESHOLD = 5

// Free-text semester answers (imports) and the form's `not_enrolled` option that suggest the
// applicant is not currently a student.
const NOT_A_STUDENT_SEMESTER = /(not[\s_-]*enrolled|complet|graduat|finished|alumn|\bn\s*\/\s*a\b|^\s*na\s*$|^\s*none\s*$|^\s*-+\s*$)/i

export function looksLikeNotAStudent(input: Pick<RecruitingKnockoutInput, 'degree' | 'semester'>): boolean {
  if (input.degree?.trim().toLowerCase() === 'other') return true
  return input.semester ? NOT_A_STUDENT_SEMESTER.test(input.semester) : false
}

export const RECRUITING_WARNING_LABELS: Record<RecruitingWarningKey, { severity: RecruitingWarningSeverity; label: string }> = {
  not_in_munich: { severity: 'knockout', label: 'Not in Munich' },
  possibly_not_student: { severity: 'knockout', label: 'Possibly not a student' },
  low_hours: { severity: 'info', label: 'Few hours' },
  no_onboarding: { severity: 'info', label: 'Misses onboarding' },
  duplicate_name: { severity: 'info', label: 'Duplicate name' },
}

function warning(key: RecruitingWarningKey, detail: string): RecruitingWarning {
  return { key, ...RECRUITING_WARNING_LABELS[key], detail }
}

/**
 * Warnings for one application. Pass `duplicateNameIds` from `findDuplicateNameIds` to include the
 * duplicate-name badge.
 */
export function getRecruitingWarnings(
  application: RecruitingKnockoutInput,
  options: { duplicateNameIds?: ReadonlySet<string> } = {},
): RecruitingWarning[] {
  const warnings: RecruitingWarning[] = []
  if (application.in_munich === false) {
    warnings.push(warning('not_in_munich', 'Answered "No" to being in Munich next semester. Check their motivation answer.'))
  }
  if (looksLikeNotAStudent(application)) {
    warnings.push(warning('possibly_not_student', 'Degree "Other" or a semester answer that suggests they are not enrolled.'))
  }
  if (application.hours_per_week !== null && application.hours_per_week < LOW_HOURS_THRESHOLD) {
    warnings.push(warning('low_hours', `Can commit ${application.hours_per_week} hours per week.`))
  }
  if (application.onboarding_available === false) {
    warnings.push(warning('no_onboarding', 'Not available for the onboarding weekend.'))
  }
  if (application.id && options.duplicateNameIds?.has(application.id)) {
    warnings.push(warning('duplicate_name', 'Another application in this semester has the same name.'))
  }
  return warnings
}

export function hasKnockoutWarning(warnings: RecruitingWarning[]): boolean {
  return warnings.some((item) => item.severity === 'knockout')
}

export function normalizeName(name: string): string {
  return name.normalize('NFKD').replace(/[̀-ͯ]/g, '').trim().toLowerCase().replace(/\s+/g, ' ')
}

/** Ids of applications whose normalized full name appears more than once. */
export function findDuplicateNameIds(items: { id: string; full_name: string }[]): Set<string> {
  const byName = new Map<string, string[]>()
  for (const item of items) {
    const key = normalizeName(item.full_name)
    if (!key) continue
    byName.set(key, [...(byName.get(key) ?? []), item.id])
  }
  return new Set([...byName.values()].filter((ids) => ids.length > 1).flat())
}
