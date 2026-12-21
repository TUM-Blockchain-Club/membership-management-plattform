import { expect, test } from '@playwright/test'

import { buildRows, topDepartment, type RecruitingViewContext } from '../app/dashboard/tabs/recruiting/views/rowModel'
import { filterRows, matchesGroup, sanitizeFilter, type FilterGroup } from '../app/dashboard/tabs/recruiting/views/filters'
import { groupRows, sortRows } from '../app/dashboard/tabs/recruiting/views/process'
import {
  BUILTIN_VIEWS,
  baseStateForView,
  configToViewState,
  decodeViewState,
  DEFAULT_VIEW_STATE,
  encodeViewState,
  moveColumn,
  sanitizeViewState,
  viewStateToConfig,
} from '../app/dashboard/tabs/recruiting/views/viewState'
import { buildCsv, csvCell } from '../app/dashboard/tabs/recruiting/views/csv'
import { isValidBookingUrl, normalizeBookingUrl } from '../app/dashboard/tabs/recruiting/booking-link/bookingUrl'
import { RECRUITING_COLUMNS, getColumn } from '../app/dashboard/tabs/recruiting/views/columns'
import { FIELD_ERROR_TEXT, getFieldErrorText } from '../app/dashboard/tabs/recruiting/manual/FormFieldControl'
import type { RecruitingApplicationListItem } from '../lib/recruiting/types'

const NOW = new Date('2027-04-20T12:00:00Z')
const ME = 990001
const context: RecruitingViewContext = {
  viewerId: ME,
  now: NOW,
  members: { 990001: { id: 990001, name: 'Pat Fixture', department: 'President', picture_url: null }, 990002: { id: 990002, name: 'Vic Fixture', department: null, picture_url: null } },
}

let counter = 0
function item(overrides: Partial<RecruitingApplicationListItem> = {}): RecruitingApplicationListItem {
  counter += 1
  return {
    id: `00000000-0000-4000-8000-${String(counter).padStart(12, '0')}`, cycle_id: 'sose-2027', reference: `TBC-S27-${counter}`,
    submitted_at: '2027-04-01T10:00:00Z', source: 'website', full_name: `Applicant ${counter}`, email: `a${counter}@example.invalid`,
    linkedin_url: null, github_url: null, in_munich: true, university: 'TUM', university_other: null, subject: 'Informatics',
    degree: 'Bachelor', degree_other: null, semester: '3', hours_per_week: 10, hackathon_before: false, onboarding_available: true,
    department_ratings: { Marketing: 1, Research: 4 }, cv_status: 'ok', stage: 'applied', outcome: null, outcome_at: null,
    final_department: null, owner_member_id: null, co_interviewer_member_ids: [], interview_at: null, gmail_thread_id: null,
    last_outbound_at: null, last_inbound_at: null, follow_up_count: 0, next_follow_up_at: null, unresponsive_at: null,
    updated_at: '2027-04-01T10:00:00Z', review_count: 0, my_review_state: null, average_score: null, recommendation_tally: null,
    potential_mark_member_ids: [], pending_message_state: null, duplicate_name: false,
    ...overrides,
  }
}

const items = [
  item({ full_name: 'Zoe Zed', review_count: 2, my_review_state: 'submitted', average_score: 3.4, potential_mark_member_ids: [ME, 990002] }),
  item({ full_name: 'Adam Alpha', in_munich: false, submitted_at: '2027-04-10T10:00:00Z' }),
  item({ full_name: 'Mia Middle', stage: 'invited', owner_member_id: ME, last_outbound_at: '2027-04-12T10:00:00Z', review_count: 2, average_score: 2.1, my_review_state: 'skipped' }),
  item({ full_name: 'Ola Out', outcome: 'rejected', stage: 'applied', degree: 'Other', review_count: 3 }),
  item({ full_name: 'Bea Beta', stage: 'scheduled', interview_at: '2027-04-25T09:00:00Z', owner_member_id: 990002, hours_per_week: null }),
]
const rows = buildRows(items, NOW)
const names = (list: typeof rows) => list.map((row) => row.item.full_name)

test('rows carry computed status, knockout warnings and top department', () => {
  expect(rows.map((row) => row.indicators.status)).toEqual(['reviewed', 'needs_review', 'invited', 'rejected', 'scheduled'])
  expect(rows[1].knockout).toBe(true)
  expect(rows[3].knockout).toBe(true)
  expect(topDepartment({ Marketing: 2, Research: 2 })).toBe('Marketing, Research')
  expect(topDepartment({ 'External Affairs': 5, Research: 2 })).toBe('External Relations')
  expect(topDepartment({})).toBeNull()
})

test('department normalization and tied top_department filtering (R1 & R16)', () => {
  const tied = buildRows([
    item({ full_name: 'Tied Two', department_ratings: { Marketing: 5, Research: 5, Industry: 2 } }),
    item({ full_name: 'Legacy External', department_ratings: { 'External Affairs': 4, Marketing: 1 }, final_department: 'External Affairs' }),
    item({ full_name: 'Zero Ratings', department_ratings: { Marketing: 0, Research: 0 } }),
  ], NOW)

  expect(tied[0].topDepartments).toEqual(['Marketing', 'Research'])
  expect(tied[0].topDepartment).toBe('Marketing, Research')
  expect(tied[1].topDepartments).toEqual(['External Relations'])
  expect(tied[1].topDepartment).toBe('External Relations')
  expect(tied[1].finalDepartment).toBe('External Relations')
  expect(getColumn('dept:External Relations')!.value(tied[1], context)).toBe(4)
  expect(getColumn('final_department')!.value(tied[1], context)).toBe('External Relations')
  expect(tied[2].topDepartments).toEqual([])
  expect(tied[2].topDepartment).toBeNull()

  // Tied applicant appears under BOTH Marketing and Research.
  const isMarketing: FilterGroup = { kind: 'group', conjunction: 'and', children: [{ kind: 'rule', column: 'top_department', operator: 'is', value: 'Marketing' }] }
  const isResearch: FilterGroup = { kind: 'group', conjunction: 'and', children: [{ kind: 'rule', column: 'top_department', operator: 'is', value: 'Research' }] }
  const isExternal: FilterGroup = { kind: 'group', conjunction: 'and', children: [{ kind: 'rule', column: 'top_department', operator: 'is', value: 'External Relations' }] }
  const isLegacyExternal: FilterGroup = { kind: 'group', conjunction: 'and', children: [{ kind: 'rule', column: 'final_department', operator: 'is', value: 'External Affairs' }] }
  const legacyDeptRating: FilterGroup = { kind: 'group', conjunction: 'and', children: [{ kind: 'rule', column: 'dept:External Affairs', operator: 'gte', value: 4 }] }

  expect(names(tied.filter((row) => matchesGroup(row, isMarketing, context)))).toEqual(['Tied Two'])
  expect(names(tied.filter((row) => matchesGroup(row, isResearch, context)))).toEqual(['Tied Two'])
  expect(names(tied.filter((row) => matchesGroup(row, isExternal, context)))).toEqual(['Legacy External'])
  expect(names(tied.filter((row) => matchesGroup(row, isLegacyExternal, context)))).toEqual(['Legacy External'])
  expect(names(tied.filter((row) => matchesGroup(row, legacyDeptRating, context)))).toEqual(['Legacy External'])

  // sanitizeFilter and sanitizeViewState normalize legacy External Affairs references.
  const sanitizedFilter = sanitizeFilter({
    conjunction: 'and',
    children: [
      { kind: 'rule', column: 'dept:External Affairs', operator: 'gte', value: 3 },
      { kind: 'rule', column: 'top_department', operator: 'is', value: 'External Affairs' },
    ],
  })
  expect(sanitizedFilter.children).toEqual([
    { kind: 'rule', column: 'dept:External Relations', operator: 'gte', value: 3 },
    { kind: 'rule', column: 'top_department', operator: 'is', value: 'External Relations' },
  ])
  const sanitizedView = sanitizeViewState({ columns: ['name', 'dept:External Affairs'] })
  expect(sanitizedView.columns).toEqual(['name', 'dept:External Relations'])
})

test('test records (is_test) are excluded by default and included when opted in', () => {
  const withTests = buildRows([
    item({ full_name: 'Real Applicant', is_test: false }),
    item({ full_name: 'Test Applicant', is_test: true }),
  ], NOW)
  const base = { filter: DEFAULT_VIEW_STATE.filter, chips: [], search: '' }
  expect(names(filterRows(withTests, base, context))).toEqual(['Real Applicant'])
  expect(names(filterRows(withTests, { ...base, includeTests: false }, context))).toEqual(['Real Applicant'])
  expect(names(filterRows(withTests, { ...base, includeTests: true }, context))).toEqual(['Real Applicant', 'Test Applicant'])
})

test('host-specific URL error text for LinkedIn and GitHub', () => {
  expect(FIELD_ERROR_TEXT.linkedin_url).toBe('Enter a valid LinkedIn URL (linkedin.com).')
  expect(FIELD_ERROR_TEXT.github_url).toBe('Enter a valid GitHub URL (github.com).')
  expect(getFieldErrorText('linkedin_url', 'format')).toBe('Enter a valid LinkedIn URL (linkedin.com).')
  expect(getFieldErrorText('github_url', 'format')).toBe('Enter a valid GitHub URL (github.com).')
  expect(getFieldErrorText('email', 'format')).toBe(FIELD_ERROR_TEXT.format)
  expect(getFieldErrorText('linkedin_url', 'required')).toBe(FIELD_ERROR_TEXT.required)
})

test('AND/OR filter groups with type-aware operators', () => {
  const or: FilterGroup = { kind: 'group', conjunction: 'or', children: [
    { kind: 'rule', column: 'knockout', operator: 'is_true' },
    { kind: 'rule', column: 'owner', operator: 'is_me' },
  ] }
  expect(names(rows.filter((row) => matchesGroup(row, or, context)))).toEqual(['Adam Alpha', 'Mia Middle', 'Ola Out'])
  const and: FilterGroup = { kind: 'group', conjunction: 'and', children: [
    { kind: 'rule', column: 'reviews', operator: 'gte', value: 2 },
    { kind: 'group', conjunction: 'or', children: [
      { kind: 'rule', column: 'average_score', operator: 'gte', value: 3 },
      { kind: 'rule', column: 'status', operator: 'is_any_of', value: ['rejected'] },
    ] },
  ] }
  expect(names(rows.filter((row) => matchesGroup(row, and, context)))).toEqual(['Zoe Zed', 'Ola Out'])
  const text = (operator: 'contains' | 'is', value: string): FilterGroup => ({ kind: 'group', conjunction: 'and', children: [{ kind: 'rule', column: 'name', operator, value }] })
  expect(names(rows.filter((row) => matchesGroup(row, text('contains', 'ALPHA'), context)))).toEqual(['Adam Alpha'])
  expect(names(rows.filter((row) => matchesGroup(row, text('is', 'bea beta'), context)))).toEqual(['Bea Beta'])
  const dates: FilterGroup = { kind: 'group', conjunction: 'and', children: [{ kind: 'rule', column: 'submitted_at', operator: 'after', value: '2027-04-05' }] }
  expect(names(rows.filter((row) => matchesGroup(row, dates, context)))).toEqual(['Adam Alpha'])
  const empty: FilterGroup = { kind: 'group', conjunction: 'and', children: [{ kind: 'rule', column: 'hours_per_week', operator: 'is_empty' }] }
  expect(names(rows.filter((row) => matchesGroup(row, empty, context)))).toEqual(['Bea Beta'])
  const potential: FilterGroup = { kind: 'group', conjunction: 'and', children: [{ kind: 'rule', column: 'potential', operator: 'count_gte', value: 2 }] }
  expect(names(rows.filter((row) => matchesGroup(row, potential, context)))).toEqual(['Zoe Zed'])
  // A rule still being edited (no value yet) does not hide anything.
  const pending: FilterGroup = { kind: 'group', conjunction: 'and', children: [{ kind: 'rule', column: 'subject', operator: 'contains', value: '' }] }
  expect(rows.filter((row) => matchesGroup(row, pending, context))).toHaveLength(rows.length)
})

test('quick chips and search combine with the filter', () => {
  const base = { filter: DEFAULT_VIEW_STATE.filter, search: '' }
  expect(names(filterRows(rows, { ...base, chips: ['needs_my_review'] }, context))).toEqual(['Adam Alpha'])
  expect(names(filterRows(rows, { ...base, chips: ['potential_2'] }, context))).toEqual(['Zoe Zed'])
  expect(names(filterRows(rows, { ...base, chips: ['owner_me'] }, context))).toEqual(['Mia Middle'])
  expect(names(filterRows(rows, { ...base, chips: ['knockout', 'under_2_reviews'] }, context))).toEqual(['Adam Alpha'])
  expect(names(filterRows(rows, { ...base, chips: [], search: 'tbc-s27' }, context))).toHaveLength(5)
})

test('multi-sort keeps empty values last in both directions', () => {
  expect(names(sortRows(rows, [{ id: 'average_score', desc: true }], context))).toEqual(['Zoe Zed', 'Mia Middle', 'Adam Alpha', 'Ola Out', 'Bea Beta'])
  expect(names(sortRows(rows, [{ id: 'average_score', desc: false }], context)).slice(0, 2)).toEqual(['Mia Middle', 'Zoe Zed'])
  expect(names(sortRows(rows, [{ id: 'reviews', desc: true }, { id: 'name', desc: false }], context))).toEqual(['Ola Out', 'Mia Middle', 'Zoe Zed', 'Adam Alpha', 'Bea Beta'])
  expect(names(sortRows(rows, [{ id: 'owner', desc: false }], context)).slice(0, 2)).toEqual(['Mia Middle', 'Bea Beta'])
})

test('group by status follows the pipeline order and booleans put yes first', () => {
  expect(groupRows(rows, 'status', context).map((group) => group.label)).toEqual(['Needs review', 'Reviewed', 'Invited', 'Scheduled', 'Rejected'])
  expect(groupRows(rows, 'in_munich', context).map((group) => [group.label, group.rows.length])).toEqual([['Yes', 4], ['No', 1]])
  expect(groupRows(rows, null, context)).toHaveLength(1)
})

test('view state round-trips through the URL and saved configs', () => {
  const base = baseStateForView('needs-review', [])
  expect(encodeViewState(base, base)).toBeNull()
  const changed = { ...base, type: 'board' as const, chips: ['knockout'], search: 'Zoë', widths: { name: 260 }, groupBy: 'degree' }
  const encoded = encodeViewState(changed, base)!
  expect(encoded).toMatch(/^[A-Za-z0-9_-]+$/)
  expect(decodeViewState(encoded, base)).toEqual(changed)
  expect(decodeViewState('not-json!!', base)).toEqual(base)
  expect(configToViewState(viewStateToConfig(changed))).toEqual(changed)
  const saved = [{ id: 'v1', owner_member_id: ME, name: 'Mine', shared: false, position: 0, config: viewStateToConfig(changed), created_at: '', updated_at: '' }]
  expect(baseStateForView('v1', saved)).toEqual(changed)
  expect(baseStateForView('missing', saved)).toEqual(BUILTIN_VIEWS[0].state)
})

test('untrusted view state is sanitised', () => {
  const state = sanitizeViewState({
    type: 'kanban', columns: ['status', 'bogus', 'status'], widths: { name: 5000, nope: 10 }, sorts: [{ id: 'bogus' }, { id: 'name', desc: 1 }],
    chips: ['nope', 'knockout'], groupBy: 'email', density: 'huge',
    filter: { conjunction: 'or', children: [{ kind: 'rule', column: 'name', operator: 'gte', value: 1 }, { kind: 'rule', column: 'reviews', operator: 'gte', value: 2 }] },
  })
  expect(state.type).toBe('table')
  expect(state.columns).toEqual(['name', 'status'])
  expect(state.widths).toEqual({ name: 800 })
  expect(state.sorts).toEqual([{ id: 'name', desc: true }])
  expect(state.chips).toEqual(['knockout'])
  expect(state.groupBy).toBeNull()
  expect(state.filter).toEqual({ kind: 'group', conjunction: 'or', children: [{ kind: 'rule', column: 'reviews', operator: 'gte', value: 2 }] })
  expect(sanitizeFilter(null).children).toEqual([])
  expect(moveColumn(['a', 'b', 'c'], 'c', -1)).toEqual(['a', 'c', 'b'])
  expect(moveColumn(['a', 'b'], 'a', -1)).toEqual(['a', 'b'])
})

test('every built-in view is valid and every column can be formatted', () => {
  expect(BUILTIN_VIEWS.map((view) => view.name)).toEqual(['All', 'Needs review', 'Potential', 'Knockout warnings', 'Invited', 'Interviews', 'Waiting on us', 'Decided'])
  for (const view of BUILTIN_VIEWS) expect(sanitizeViewState(view.state)).toEqual(view.state)
  const csv = buildCsv(rows, RECRUITING_COLUMNS.map((column) => column.id), context)
  expect(csv.split('\r\n')).toHaveLength(rows.length + 2)
})

test('CSV escapes quotes, commas and spreadsheet formulas', () => {
  expect(csvCell('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`)
  expect(csvCell('a,b')).toBe('"a,b"')
  expect(csvCell('-5')).toBe("'-5")
  expect(csvCell(null)).toBe('')
  const csv = buildCsv([buildRows([item({ full_name: '@evil, "quoted"' })], NOW)[0]], ['name', 'reviews'], context)
  expect(csv).toBe(`﻿Name,Reviews\r\n"'@evil, ""quoted""",0/2\r\n`)
})

test('booking links must be https with a host', () => {
  expect(isValidBookingUrl('https://calendly.com/pat')).toBe(true)
  expect(isValidBookingUrl('http://calendly.com/pat')).toBe(false)
  expect(isValidBookingUrl('https://localhost')).toBe(false)
  expect(isValidBookingUrl('https://cal.com/a b')).toBe(false)
  expect(normalizeBookingUrl(' cal.com/pat ')).toBe('https://cal.com/pat')
})
