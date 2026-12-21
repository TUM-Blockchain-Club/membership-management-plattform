import { readFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'

import {
  DEPARTMENT_ALIASES,
  RECRUITING_CAPABILITIES,
  RECRUITING_DEPARTMENTS,
  RECRUITING_TEMPLATE_KEYS,
  formatExternalLinkLabel,
  formatRecruitingDeadline,
  isExpectedUrlHost,
  isRecruitingCycleId,
  normalizeDepartmentName,
  normalizeDepartmentRatings,
  recruitingPartitionName,
  topDepartments,
} from '../lib/recruiting/constants'
import { RECRUITING_FORM_V1, RECRUITING_FORM_V2, getStepFields, RECRUITING_FORM_STEPS } from '../lib/recruiting/formDefinition'
import { findDuplicateNameIds, getRecruitingWarnings, hasKnockoutWarning, looksLikeNotAStudent } from '../lib/recruiting/knockouts'
import { getRecruitingIndicators, getRecruitingStatus, getWaitingTone } from '../lib/recruiting/indicators'
import { getRecruitingCapabilities, canShowRecruitingWorkspace } from '../lib/recruiting/permissions'
import {
  applyTransition,
  getActionForBoardMove,
  getAvailableActions,
  isTransitionAllowed,
  RECRUITING_ACTION_DEFINITIONS,
  RECRUITING_ACTIONS,
} from '../lib/recruiting/pipeline'
import { RECRUITING_RUBRIC, RUBRIC_KEYS, isCompleteRubricScores, reviewAverage } from '../lib/recruiting/rubric'
import { findMissingRequiredVariables, RECRUITING_SAMPLE_VARIABLES, RECRUITING_TEMPLATE_DEFINITIONS } from '../lib/recruiting/templateDefinitions'
import { renderEmail } from '../lib/recruiting/templates'
import {
  mapAnswersToColumns,
  normalizeUrl,
  validateAllApplicationAnswers,
  validateApplicationAnswers,
  validateFormStep,
} from '../lib/recruiting/validate'
import type { RecruitingAnswers } from '../lib/recruiting/formDefinition'

const sql = readFileSync('supabase/recruiting.sql', 'utf8')
const ratings = Object.fromEntries(RECRUITING_DEPARTMENTS.map((department, index) => [department, index % 6]))
const answers = (overrides: RecruitingAnswers = {}): RecruitingAnswers => ({
  full_name: ' Alex Example ', email: 'alex@example.invalid', linkedin_url: 'linkedin.com/in/alex', in_munich: true,
  university: 'TUM', subject: 'Informatics', degree: 'Bachelor', semester: '3', blockchain_connection: 'a',
  proud_projects: 'b', stand_out: 'c', hackathon_before: false, department_ratings: ratings, hours_per_week: 10,
  privacy_consent: true, ...overrides,
})

test('accepted department names match the rest of recruiting', () => {
  const golive = readFileSync('supabase/recruiting_e9_golive.sql', 'utf8')
  const list = RECRUITING_DEPARTMENTS.map((department) => `'${department}'`).join(',')
  expect(golive).toContain(`(${list})`)
})

test('form v2 in SQL equals lib/recruiting/form-v2.json and only changes the onboarding question', () => {
  const v2Sql = readFileSync('supabase/recruiting_e0_form_v2.sql', 'utf8')
  const seeded = v2Sql.match(/\$form_v2\$\n([\s\S]*?)\n\$form_v2\$/)
  expect(seeded).not.toBeNull()
  expect(JSON.parse(seeded![1])).toEqual(RECRUITING_FORM_V2)
  expect(RECRUITING_FORM_V2.version).toBe(2)
  expect(RECRUITING_FORM_V2.fields.map((field) => field.key)).toEqual(RECRUITING_FORM_V1.fields.map((field) => field.key))
  const changed = RECRUITING_FORM_V2.fields.filter((field, index) => JSON.stringify(field) !== JSON.stringify(RECRUITING_FORM_V1.fields[index]))
  expect(changed.map((field) => field.key)).toEqual(['onboarding_available'])
  expect(JSON.stringify(RECRUITING_FORM_V2)).not.toMatch(/2026/)
})

test('form v1 in SQL equals lib/recruiting/form-v1.json', () => {
  const seeded = sql.match(/\$form_v1\$\n([\s\S]*?)\n\$form_v1\$/)
  expect(seeded).not.toBeNull()
  expect(JSON.parse(seeded![1])).toEqual(RECRUITING_FORM_V1)
})

test('form v1 has unique keys, valid steps and known column mappings', () => {
  const keys = RECRUITING_FORM_V1.fields.map((field) => field.key)
  expect(new Set(keys).size).toBe(keys.length)
  for (const step of RECRUITING_FORM_STEPS) expect(getStepFields(RECRUITING_FORM_V1, step).length).toBeGreaterThan(0)
  const columns = new Set(['full_name', 'email', 'linkedin_url', 'github_url', 'in_munich', 'motivation_remote', 'university', 'university_other',
    'subject', 'degree', 'degree_other', 'semester', 'hours_per_week', 'hackathon_before', 'onboarding_available', 'answers',
    'department_ratings', 'cv_path', 'privacy_consent_at'])
  for (const field of RECRUITING_FORM_V1.fields) {
    expect(columns.has(field.maps_to), field.key).toBe(true)
    if (field.showIf) expect(keys.indexOf(field.showIf.field)).toBeLessThan(keys.indexOf(field.key))
  }
  const departments = RECRUITING_FORM_V1.fields.find((field) => field.type === 'rating_group')!
  expect(departments.options!.map((option) => option.value)).toEqual([...RECRUITING_DEPARTMENTS])
})

test('constants match the SQL lists', () => {
  for (const key of RECRUITING_TEMPLATE_KEYS) expect(sql).toContain(`('${key}',`)
  expect(sql).toContain(`array['${RUBRIC_KEYS.join("','")}']`)
  expect(sql).toContain(`('${RECRUITING_DEPARTMENTS.join("','")}')`)
  expect(isRecruitingCycleId('wise-2026-27')).toBe(true)
  expect(isRecruitingCycleId('sose-2027')).toBe(true)
  expect(isRecruitingCycleId('winter-2027')).toBe(false)
  expect(recruitingPartitionName('wise-2026-27')).toBe('recruiting_applications_wise_2026_27')
})

test('validation normalizes answers and drops hidden conditional fields', () => {
  const result = validateApplicationAnswers(RECRUITING_FORM_V1, answers({ motivation_remote: 'ignored' }))
  expect(result.ok).toBe(true)
  if (!result.ok) return
  expect(result.values.full_name).toBe('Alex Example')
  expect(result.values.linkedin_url).toBe('https://linkedin.com/in/alex')
  expect(result.values.motivation_remote).toBeNull()
  const mapped = mapAnswersToColumns(RECRUITING_FORM_V1, result.values)
  expect(mapped.columns.full_name).toBe('Alex Example')
  expect(mapped.answers).toEqual({ blockchain_connection: 'a', proud_projects: 'b', stand_out: 'c' })
  expect(mapped.department_ratings).toEqual(ratings)
  expect(mapped.privacy_consent).toBe(true)
  expect(normalizeUrl('https://x.example')).toBe('https://x.example')
})

test('validation errors match the SQL reasons', () => {
  const cases: [RecruitingAnswers, string, string][] = [
    [{ full_name: ' ' }, 'full_name', 'required'],
    [{ email: 'nope' }, 'email', 'format'],
    [{ linkedin_url: 'linkedin' }, 'linkedin_url', 'format'],
    [{ in_munich: false }, 'motivation_remote', 'required'],
    [{ university: 'MIT' }, 'university', 'option'],
    [{ university: 'Other' }, 'university_other', 'required'],
    [{ hackathon_before: true }, 'hackathon_experience', 'required'],
    [{ hours_per_week: 0 }, 'hours_per_week', 'range'],
    [{ hours_per_week: 1.5 }, 'hours_per_week', 'type'],
    [{ department_ratings: { ...ratings, Sales: 1 } }, 'department_ratings', 'option'],
    [{ department_ratings: { ...ratings, Research: 9 } }, 'department_ratings', 'range'],
    [{ privacy_consent: false }, 'privacy_consent', 'consent'],
    [{ blockchain_connection: '😀'.repeat(3001) }, 'blockchain_connection', 'too_long'],
  ]
  for (const [overrides, field, reason] of cases) {
    expect(validateApplicationAnswers(RECRUITING_FORM_V1, answers(overrides)), field).toEqual({ ok: false, error: 'invalid_field', field, reason })
  }
  // Emoji count as one character each, like Postgres char_length.
  expect(validateApplicationAnswers(RECRUITING_FORM_V1, answers({ blockchain_connection: '😀'.repeat(3000) })).ok).toBe(true)
  // Step validation ignores later steps.
  expect(validateFormStep(RECRUITING_FORM_V1, 'about_you', { full_name: 'A', email: 'a@example.invalid', linkedin_url: 'https://linkedin.com/in/a', in_munich: true }).ok).toBe(true)
  expect(validateFormStep(RECRUITING_FORM_V1, 'about_you', { full_name: 'A' }).ok).toBe(false)
})

test('pipeline table follows plan 5.2', () => {
  const allowedFrom = (action: (typeof RECRUITING_ACTIONS)[number]) =>
    (['applied', 'invited', 'scheduled', 'interviewed'] as const).filter((stage) => isTransitionAllowed({ stage, outcome: null }, action))
  expect(allowedFrom('invite')).toEqual(['applied'])
  expect(allowedFrom('schedule')).toEqual(['invited', 'scheduled'])
  expect(allowedFrom('mark_interviewed')).toEqual(['scheduled'])
  expect(allowedFrom('accept')).toHaveLength(4)
  expect(allowedFrom('reopen')).toEqual([])
  expect(isTransitionAllowed({ stage: 'invited', outcome: 'accepted' }, 'reopen')).toBe(true)
  expect(isTransitionAllowed({ stage: 'invited', outcome: 'accepted' }, 'reject')).toBe(false)
  expect(applyTransition({ stage: 'scheduled', outcome: 'rejected' }, 'reopen')).toEqual({ stage: 'scheduled', outcome: null })
  expect(RECRUITING_ACTION_DEFINITIONS.accept.needsConfirmation && RECRUITING_ACTION_DEFINITIONS.reject.needsConfirmation).toBe(true)
  expect(RECRUITING_ACTION_DEFINITIONS.invite.needsConfirmation).toBe(false)

  const delegate = getRecruitingCapabilities({ Role: 'Core Member' }, true)
  const board = getRecruitingCapabilities({ Role: 'Board Member', Department: 'Marketing' }, false)
  expect(getAvailableActions({ stage: 'applied', outcome: null }, delegate).map((item) => item.action)).toEqual(['invite', 'accept', 'reject', 'withdraw'])
  expect(getAvailableActions({ stage: 'applied', outcome: 'rejected' }, delegate)).toEqual([])
  expect(getAvailableActions({ stage: 'applied', outcome: 'rejected' }, board).map((item) => item.action)).toEqual(['reopen'])
  const noLink = getAvailableActions({ stage: 'applied', outcome: null }, delegate, { hasBookingLink: false })
  expect(noLink.find((item) => item.action === 'invite')).toMatchObject({ enabled: false, reason: 'missing_booking_link' })
  expect(noLink.find((item) => item.action === 'reject')!.enabled).toBe(true)

  expect(getActionForBoardMove({ stage: 'applied', outcome: null }, { stage: 'invited' })).toBe('invite')
  expect(getActionForBoardMove({ stage: 'applied', outcome: null }, { stage: 'scheduled' })).toBeNull()
  expect(getActionForBoardMove({ stage: 'scheduled', outcome: null }, { outcome: 'accepted' })).toBe('accept')
  expect(getActionForBoardMove({ stage: 'scheduled', outcome: 'accepted' }, { outcome: 'rejected' })).toBeNull()
})

test('permissions mirror recruiting_member_can and Normal Member View', () => {
  expect(getRecruitingCapabilities({ Role: 'Core Member' }, false)).toEqual({ access: false, edit_templates: false, manage_cycles: false })
  expect(getRecruitingCapabilities({ Role: 'Board Member', Department: 'IT & Development' }, false)).toEqual({ access: true, edit_templates: true, manage_cycles: true })
  expect(getRecruitingCapabilities({ Role: 'Board Member', Department: 'Vice President' }, false)).toEqual({ access: true, edit_templates: true, manage_cycles: true })
  expect(getRecruitingCapabilities({ Role: 'Board Member', Department: null }, false).manage_cycles).toBe(true)
  expect(getRecruitingCapabilities({ Role: 'Core Member', Department: 'President' }, true).manage_cycles).toBe(false)
  // The non-board `recruiting` scope gives access, but not semester management.
  expect(getRecruitingCapabilities({ Role: 'Core Member', Department: 'Research' }, true)).toEqual({ access: true, edit_templates: false, manage_cycles: false })
  expect(getRecruitingCapabilities({ Role: ' Board Member ', Department: 'Marketing' }, false).manage_cycles).toBe(true)
  expect(getRecruitingCapabilities(null, true).access).toBe(false)
  // The e10 migration redefines recruiting_member_can with every TS capability; manage_cycles is Board Member only.
  const e10 = readFileSync('supabase/recruiting_e10_board_manage_cycles.sql', 'utf8')
  for (const capability of RECRUITING_CAPABILITIES) expect(e10).toContain(`when '${capability}' then`)
  expect(e10).toContain(`when 'manage_cycles' then btrim(coalesce(m."Role",''))='Board Member'\n`)
  expect(e10).not.toContain('m."Department"')
  expect(e10).not.toContain('create_cycles')
  // Only recruiting_member_can is redefined; create, update-dates and reopen already check manage_cycles.
  expect(e10.match(/create or replace function public\.\w+/g)).toEqual(['create or replace function public.recruiting_member_can'])
  expect(canShowRecruitingWorkspace({ isBoardMember: true, hasRecruitingScope: false, forceMemberView: true })).toBe(false)
  expect(canShowRecruitingWorkspace({ isBoardMember: false, hasRecruitingScope: true, forceMemberView: false })).toBe(true)
})

test('knockout and info warnings', () => {
  const base = { id: 'a', in_munich: true, degree: 'Master', semester: '2', hours_per_week: 10, onboarding_available: true }
  expect(getRecruitingWarnings(base)).toEqual([])
  const warnings = getRecruitingWarnings({ ...base, in_munich: false, degree: 'Other', hours_per_week: 3, onboarding_available: false }, { duplicateNameIds: new Set(['a']) })
  expect(warnings.map((item) => item.key)).toEqual(['not_in_munich', 'possibly_not_student', 'low_hours', 'no_onboarding', 'duplicate_name'])
  expect(hasKnockoutWarning(warnings)).toBe(true)
  expect(hasKnockoutWarning(getRecruitingWarnings({ ...base, hours_per_week: 2 }))).toBe(false)
  for (const semester of ['not_enrolled', 'Completed', 'graduated 2025', 'N/A', 'n / a', '-']) {
    expect(looksLikeNotAStudent({ degree: 'Bachelor', semester }), semester).toBe(true)
  }
  for (const semester of ['1', '11+', '5th', null]) expect(looksLikeNotAStudent({ degree: 'Bachelor', semester }), String(semester)).toBe(false)
  expect([...findDuplicateNameIds([{ id: '1', full_name: 'Alex  Example' }, { id: '2', full_name: 'alex example' }, { id: '3', full_name: 'Sam' }])]).toEqual(['1', '2'])
})

test('status and waiting indicators', () => {
  const now = new Date('2027-01-20T12:00:00Z')
  const base = { stage: 'applied' as const, outcome: null, review_count: 0, submitted_at: '2027-01-10T12:00:00Z', interview_at: null,
    last_outbound_at: null, last_inbound_at: null, unresponsive_at: null }
  expect(getRecruitingStatus(base)).toBe('needs_review')
  expect(getRecruitingStatus({ ...base, review_count: 2 })).toBe('reviewed')
  expect(getRecruitingStatus({ ...base, stage: 'invited', outcome: 'withdrawn' })).toBe('withdrawn')
  const applied = getRecruitingIndicators(base, now)
  expect([applied.waitingOn, applied.daysWaiting, applied.tone, applied.daysSinceApplied]).toEqual(['board', 10, 'red', 10])
  const invited = getRecruitingIndicators({ ...base, stage: 'invited', last_outbound_at: '2027-01-16T12:00:00Z', unresponsive_at: '2027-01-19T00:00:00Z' }, now)
  expect([invited.waitingOn, invited.daysWaiting, invited.tone, invited.unresponsive]).toEqual(['applicant', 4, 'amber', true])
  const replied = getRecruitingIndicators({ ...base, stage: 'invited', last_outbound_at: '2027-01-16T12:00:00Z', last_inbound_at: '2027-01-19T12:00:00Z' }, now)
  expect([replied.waitingOn, replied.daysWaiting, replied.tone, replied.daysSinceLastReply]).toEqual(['board', 1, 'green', 1])
  expect(getRecruitingIndicators({ ...base, stage: 'scheduled', interview_at: '2027-01-25T10:00:00Z' }, now).waitingOn).toBeNull()
  expect(getRecruitingIndicators({ ...base, stage: 'scheduled', interview_at: '2027-01-15T10:00:00Z' }, now).daysWaiting).toBe(5)
  expect(getRecruitingIndicators({ ...base, outcome: 'rejected' }, now).waitingOn).toBeNull()
  expect(getRecruitingIndicators({ ...base, outcome: 'accepted', last_outbound_at: '2027-01-19T12:00:00Z' }, now).waitingOn).toBe('applicant')
  expect([getWaitingTone(2), getWaitingTone(3), getWaitingTone(6), getWaitingTone(7)]).toEqual(['green', 'amber', 'amber', 'red'])
})

test('rubric and templates', () => {
  expect(RECRUITING_RUBRIC).toHaveLength(5)
  for (const criterion of RECRUITING_RUBRIC) expect(Object.keys(criterion.anchors)).toEqual(['1', '2', '3', '4'])
  const scores = Object.fromEntries(RUBRIC_KEYS.map((key) => [key, 3]))
  expect(isCompleteRubricScores(scores)).toBe(true)
  expect(isCompleteRubricScores({ ...scores, motivation: 5 })).toBe(false)
  expect(reviewAverage({ ...scores, motivation: 1 })).toBeCloseTo(2.6)
  expect(Object.keys(RECRUITING_TEMPLATE_DEFINITIONS)).toEqual([...RECRUITING_TEMPLATE_KEYS])
  expect(findMissingRequiredVariables('interview_invite', 'Hi', 'Book: {{ booking_link }}')).toEqual([])
  expect(findMissingRequiredVariables('application_received', 'Hi', 'No link')).toEqual(['withdraw_link'])
  const email = renderEmail({ subject: 'Hi {{first_name}}', body_md: 'Hello <b>{{ full_name }}</b>\n\nBook {{booking_link}}' },
    { ...RECRUITING_SAMPLE_VARIABLES, full_name: '<script>x</script>' })
  expect(email.subject).toBe('Hi Alex')
  expect(email.html).not.toContain('<script>')
  expect(email.html).not.toContain('<b>')
  expect(email.text).toContain('<script>x</script>')
})

test('department normalization, ratings migration and topDepartments', () => {
  expect(DEPARTMENT_ALIASES).toEqual({ 'External Affairs': 'External Relations' })
  expect(normalizeDepartmentName(' External Affairs ')).toBe('External Relations')
  expect(normalizeDepartmentName(' Research ')).toBe('Research')
  expect(normalizeDepartmentName('   ')).toBeNull()
  expect(normalizeDepartmentName(null)).toBeNull()
  expect(normalizeDepartmentName(undefined)).toBeNull()

  expect(normalizeDepartmentRatings({ 'External Affairs': 4, Marketing: 2 })).toEqual({
    'External Relations': 4,
    Marketing: 2,
  })
  // Non-zero canonical rating is preferred over alias.
  expect(normalizeDepartmentRatings({ 'External Relations': 3, 'External Affairs': 5 })).toEqual({
    'External Relations': 3,
  })
  // Zero canonical rating falls back to positive alias rating.
  expect(normalizeDepartmentRatings({ 'External Relations': 0, 'External Affairs': 4 })).toEqual({
    'External Relations': 4,
  })
  expect(normalizeDepartmentRatings(null)).toEqual({})

  // topDepartments returns all tied departments in RECRUITING_DEPARTMENTS order.
  expect(topDepartments({ Research: 5, 'External Affairs': 5, Marketing: 3 })).toEqual([
    'External Relations',
    'Research',
  ])
  expect(topDepartments({ Marketing: 0, Research: 0 })).toEqual([])
  expect(topDepartments(undefined)).toEqual([])
})

test('external link host checks and label formatting', () => {
  expect(isExpectedUrlHost('linkedin.com/in/alice', 'linkedin.com')).toBe(true)
  expect(isExpectedUrlHost('https://de.linkedin.com/in/alice', 'linkedin.com')).toBe(true)
  expect(isExpectedUrlHost('https://evil-linkedin.com/in/alice', 'linkedin.com')).toBe(false)
  expect(isExpectedUrlHost('https://github.com/alice', 'github.com')).toBe(true)
  expect(isExpectedUrlHost('https://gitlab.com/alice', 'github.com')).toBe(false)

  expect(formatExternalLinkLabel('https://www.linkedin.com/in/alice', 'linkedin.com', 'LinkedIn')).toEqual({
    label: 'LinkedIn',
    host: 'linkedin.com',
    isExpectedHost: true,
  })
  expect(formatExternalLinkLabel('https://www.portfolio.dev/alice', 'github.com', 'GitHub')).toEqual({
    label: 'portfolio.dev',
    host: 'portfolio.dev',
    isExpectedHost: false,
  })
})

test('formatRecruitingDeadline uses Europe/Berlin calendar days', () => {
  // 2027-01-20 12:00 CET = 2027-01-20T11:00:00Z
  const now = new Date('2027-01-20T11:00:00Z')
  expect(formatRecruitingDeadline('2027-01-20T18:00:00Z', now)).toEqual({
    relative: 'today',
    isPast: false,
    days: 0,
  })
  expect(formatRecruitingDeadline('2027-01-20T08:00:00Z', now)).toEqual({
    relative: 'earlier today',
    isPast: true,
    days: 0,
  })
  expect(formatRecruitingDeadline('2027-01-21T11:00:00Z', now)).toEqual({
    relative: 'tomorrow',
    isPast: false,
    days: 1,
  })
  expect(formatRecruitingDeadline('2027-01-25T11:00:00Z', now)).toEqual({
    relative: 'in 5 days',
    isPast: false,
    days: 5,
  })
  expect(formatRecruitingDeadline('2027-01-19T11:00:00Z', now)).toEqual({
    relative: '1 day ago',
    isPast: true,
    days: -1,
  })
  expect(formatRecruitingDeadline('2027-01-17T11:00:00Z', now)).toEqual({
    relative: '3 days ago',
    isPast: true,
    days: -3,
  })
  // Berlin midnight boundary: 2027-01-20T22:30:00Z is 23:30 CET (Jan 20);
  // 2027-01-20T23:30:00Z is 00:30 CET (Jan 21) -> tomorrow!
  expect(formatRecruitingDeadline('2027-01-20T23:30:00Z', new Date('2027-01-20T22:30:00Z'))).toEqual({
    relative: 'tomorrow',
    isPast: false,
    days: 1,
  })
})

test('validateAllApplicationAnswers, URL host enforcement and legacy External Affairs key', () => {
  // Wrong host for linkedin_url / github_url fails with format.
  expect(validateApplicationAnswers(RECRUITING_FORM_V1, answers({ linkedin_url: 'https://example.com/alex' }))).toEqual({
    ok: false,
    error: 'invalid_field',
    field: 'linkedin_url',
    reason: 'format',
  })
  expect(validateApplicationAnswers(RECRUITING_FORM_V1, answers({ github_url: 'https://gitlab.com/alex' }))).toEqual({
    ok: false,
    error: 'invalid_field',
    field: 'github_url',
    reason: 'format',
  })
  expect(validateApplicationAnswers(RECRUITING_FORM_V1, answers({ github_url: 'github.com/alex' })).ok).toBe(true)

  // Legacy External Affairs key in department_ratings validates cleanly and normalizes to External Relations.
  const legacyRatings: Record<string, number> = { ...ratings }
  delete legacyRatings['External Relations']
  legacyRatings['External Affairs'] = 4
  const legacyResult = validateApplicationAnswers(RECRUITING_FORM_V1, answers({ department_ratings: legacyRatings }))
  expect(legacyResult.ok).toBe(true)
  if (legacyResult.ok) {
    expect((legacyResult.values.department_ratings as Record<string, number>)['External Relations']).toBe(4)
  }

  // validateAllApplicationAnswers collects every visible field error.
  const allResult = validateAllApplicationAnswers(
    RECRUITING_FORM_V1,
    answers({ full_name: '', email: 'bad', linkedin_url: 'https://example.com/a', hours_per_week: 0 }),
  )
  expect(allResult.ok).toBe(false)
  if (!allResult.ok) {
    expect(allResult.field).toBe('full_name')
    expect(allResult.reason).toBe('required')
    expect(allResult.errors).toEqual([
      { field: 'full_name', reason: 'required' },
      { field: 'email', reason: 'format' },
      { field: 'linkedin_url', reason: 'format' },
      { field: 'hours_per_week', reason: 'range' },
    ])
  }
})

test('interviewed waiting indicator uses interviewed_at and guards future/stale interview_at', () => {
  const now = new Date('2027-01-20T12:00:00Z')
  const base = {
    stage: 'interviewed' as const,
    outcome: null,
    review_count: 2,
    submitted_at: '2027-01-10T12:00:00Z',
    interview_at: null,
    last_outbound_at: null,
    last_inbound_at: null,
    unresponsive_at: null,
  }
  // Prefers interviewed_at over interview_at.
  const withInterviewedAt = getRecruitingIndicators(
    { ...base, interview_at: '2027-01-12T12:00:00Z', interviewed_at: '2027-01-18T12:00:00Z' },
    now,
  )
  expect([withInterviewedAt.waitingOn, withInterviewedAt.waitingSince, withInterviewedAt.daysWaiting]).toEqual([
    'board',
    '2027-01-18T12:00:00Z',
    2,
  ])
  // Future interview_at without interviewed_at does not produce a future waitingSince.
  const withFutureInterview = getRecruitingIndicators({ ...base, interview_at: '2027-01-25T12:00:00Z' }, now)
  expect([withFutureInterview.waitingSince, withFutureInterview.daysWaiting]).toEqual(['2027-01-10T12:00:00Z', 10])
  // Historical interview_at earlier than submitted_at never inflates waiting days past submitted_at.
  const withHistoricalInterview = getRecruitingIndicators({ ...base, interview_at: '2027-01-01T12:00:00Z' }, now)
  expect([withHistoricalInterview.waitingSince, withHistoricalInterview.daysWaiting]).toEqual(['2027-01-10T12:00:00Z', 10])
})
