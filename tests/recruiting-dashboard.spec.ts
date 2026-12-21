import { expect, test } from '@playwright/test'

import { topDepartments } from '../lib/recruiting/constants'
import {
  applicationHref,
  attentionGroupHref,
  berlinDay,
  computeDashboardMetrics,
  departmentAcceptedHref,
  departmentHighRatedHref,
  departmentTopChoiceHref,
  nextDay,
  ownerHref,
  withReviewCounts,
  type DashboardApplication,
  type DashboardEvent,
  type DashboardMessage,
  type DashboardReview,
  type RecruitingDashboardMetrics,
} from '../app/dashboard/tabs/recruiting/dashboard/metrics'
import { deadlineTiles, decisionEmailsDetail } from '../app/dashboard/tabs/recruiting/dashboard/format'
import { buildRecruitingFixture } from './fixtures/recruiting.mjs'

// A small synthetic cycle whose every dashboard number is computed by hand in the comments below.
// now = 20 Apr 2027 10:00 UTC; window 1 Apr 10:00 to 15 Apr 23:59 Berlin time.
const NOW = new Date('2027-04-20T10:00:00Z')
const CYCLE = { opens_at: '2027-04-01T08:00:00Z', closes_at: '2027-04-15T21:59:00Z', screening_due_at: '2027-04-30T21:59:00Z' }

type Raw = Omit<DashboardApplication, 'review_count' | 'potential_mark_member_ids'>
const app = (id: string, submitted_at: string, overrides: Partial<Raw> = {}): Raw => ({
  id, full_name: `Applicant ${id}`, submitted_at, in_munich: true, degree: 'Bachelor', semester: '3', hours_per_week: 10,
  onboarding_available: true, department_ratings: {}, stage: 'applied', outcome: null, final_department: null, owner_member_id: null,
  interview_at: null, last_outbound_at: null, last_inbound_at: null, unresponsive_at: null, ...overrides,
})

const RAW: Raw[] = [
  // A: needs review, 18 days waiting on us (red), 0 reviews, not in Munich (knockout).
  app('A', '2027-04-02T10:00:00Z', { in_munich: false, department_ratings: { Marketing: 5, Research: 3 } }),
  // B: reviewed, 6 days waiting (amber), failed confirmation email; IT and Research tie at 4 → IT is top.
  app('B', '2027-04-14T10:00:00Z', { department_ratings: { 'IT & Development': 4, Research: 4 } }),
  // C: invited 10 days ago by member 1, no reply, 1 review (+1 skip).
  app('C', '2027-04-03T09:00:00Z', { stage: 'invited', owner_member_id: 1, last_outbound_at: '2027-04-10T09:00:00Z', department_ratings: { Marketing: 2 } }),
  // D: invited by member 2, unresponsive after two follow-ups (8 days waiting on the applicant).
  app('D', '2027-04-05T12:00:00Z', { stage: 'invited', owner_member_id: 2, last_outbound_at: '2027-04-12T00:00:00Z', unresponsive_at: '2027-04-19T00:00:00Z' }),
  // E: scheduled (interview ahead), degree Other (knockout), misses onboarding.
  app('E', '2027-04-06T08:00:00Z', { stage: 'scheduled', owner_member_id: 1, interview_at: '2027-04-22T10:00:00Z', degree: 'Other', onboarding_available: false, department_ratings: { Industry: 1 } }),
  // F: accepted into Marketing by member 1; replied after the acceptance → waiting on us for 1 day.
  app('F', '2027-04-07T08:00:00Z', {
    stage: 'interviewed', outcome: 'accepted', final_department: 'Marketing', owner_member_id: 1, interview_at: '2027-04-12T10:00:00Z',
    last_outbound_at: '2027-04-18T10:00:00Z', last_inbound_at: '2027-04-19T10:00:00Z', department_ratings: { Marketing: 4 },
  }),
  // G: added after the deadline, rejected without a rejection email yet.
  app('G', '2027-04-16T08:00:00Z', { outcome: 'rejected', department_ratings: { Marketing: 0 } }),
  // H: invited by member 2, then withdrew.
  app('H', '2027-04-08T08:00:00Z', { stage: 'invited', outcome: 'withdrawn', owner_member_id: 2 }),
]

const review = (application_id: string, reviewer_member_id: number, state: 'submitted' | 'skipped' = 'submitted'): DashboardReview =>
  ({ application_id, reviewer_member_id, kind: 'board', state })
const REVIEWS: DashboardReview[] = [
  review('B', 1), review('B', 2), review('C', 1), review('C', 2, 'skipped'), review('D', 2), review('D', 3),
  review('E', 1), review('E', 3), review('F', 1), review('F', 2), review('G', 1), review('G', 3),
]
const MARKS = [{ application_id: 'A', member_id: 1 }, { application_id: 'A', member_id: 2 }, { application_id: 'B', member_id: 3 }]
const MESSAGES: DashboardMessage[] = [
  { application_id: 'B', direction: 'out', template_key: 'application_received', state: 'failed', created_at: '2027-04-14T10:05:00Z' },
  { application_id: 'C', direction: 'out', template_key: 'interview_invite', state: 'sent', created_at: '2027-04-10T09:00:00Z' },
  { application_id: 'F', direction: 'out', template_key: 'acceptance', state: 'sent', created_at: '2027-04-18T10:00:00Z' },
]
const EVENTS: DashboardEvent[] = [
  { application_id: 'C', type: 'invited', created_at: '2027-04-10T09:00:00Z' },
  { application_id: 'D', type: 'invited', created_at: '2027-04-12T00:00:00Z' },
]
const MEMBERS = {
  1: { id: 1, name: 'Pia President', picture_url: null },
  2: { id: 2, name: 'Vic Vice', picture_url: null },
  3: { id: 3, name: 'Bo Board', picture_url: null },
}

function compute(): RecruitingDashboardMetrics {
  return computeDashboardMetrics({
    cycle: CYCLE, applications: withReviewCounts(RAW, REVIEWS, MARKS), reviews: REVIEWS, messages: MESSAGES, events: EVENTS, members: MEMBERS, now: NOW,
  })
}
const group = (metrics: RecruitingDashboardMetrics, key: string) => metrics.attention.find((entry) => entry.key === key)!
const pick = <T extends Record<string, unknown>>(items: T[], keys: (keyof T)[]) =>
  items.map((entry) => Object.fromEntries(keys.map((key) => [key, entry[key]])))

test.describe('recruiting dashboard metrics', () => {
  test('key numbers', () => {
    expect(compute().totals).toEqual({
      applications: 8, active: 5, new_last_7_days: 2, latest_submitted_at: '2027-04-16T08:00:00Z',
      decided: 3, accepted: 1, rejected: 1, withdrawn: 1, decision_emails_sent: 1, decisions_not_emailed: 1,
      potential_marked: 2, potential_two_plus: 1,
    })
  })

  test('needs attention groups', () => {
    const metrics = compute()
    expect(metrics.attention.map((entry) => entry.key)).toEqual([
      'waiting_red', 'waiting_amber', 'few_reviews', 'unresponsive', 'failed_emails', 'knockouts', 'invited_not_scheduled',
    ])
    expect(pick(group(metrics, 'waiting_red').items, ['id', 'days'])).toEqual([{ id: 'A', days: 18 }])
    expect(pick(group(metrics, 'waiting_amber').items, ['id', 'days'])).toEqual([{ id: 'B', days: 6 }])
    expect(pick(group(metrics, 'few_reviews').items, ['id', 'days', 'detail'])).toEqual([
      { id: 'A', days: 18, detail: '0/2 reviews' },
      { id: 'C', days: 17, detail: '1/2 reviews' },
    ])
    expect(pick(group(metrics, 'unresponsive').items, ['id', 'days'])).toEqual([{ id: 'D', days: 8 }])
    expect(pick(group(metrics, 'failed_emails').items, ['id', 'days', 'detail'])).toEqual([{ id: 'B', days: 5, detail: 'Application received' }])
    expect(pick(group(metrics, 'knockouts').items, ['id', 'detail'])).toEqual([
      { id: 'A', detail: 'Not in Munich' },
      { id: 'E', detail: 'Possibly not a student' },
    ])
    // D is unresponsive (listed above), H withdrew.
    expect(pick(group(metrics, 'invited_not_scheduled').items, ['id', 'days', 'detail'])).toEqual([{ id: 'C', days: 10, detail: 'No reply yet' }])
    for (const entry of metrics.attention) expect(entry.count).toBe(entry.items.length)
    expect(group(metrics, 'waiting_red').items[0]).toMatchObject({ name: 'Applicant A', status: 'needs_review' })
  })

  test('funnel with conversion between steps', () => {
    expect(pick(compute().funnel, ['status', 'count', 'reached', 'conversion'])).toEqual([
      { status: 'needs_review', count: 1, reached: 8, conversion: null },
      { status: 'reviewed', count: 1, reached: 7, conversion: 7 / 8 },
      { status: 'invited', count: 2, reached: 5, conversion: 5 / 7 },
      { status: 'scheduled', count: 1, reached: 2, conversion: 2 / 5 },
      { status: 'interviewed', count: 0, reached: 1, conversion: 1 / 2 },
      { status: 'accepted', count: 1, reached: 1, conversion: 1 },
      { status: 'rejected', count: 1, reached: null, conversion: null },
      { status: 'withdrawn', count: 1, reached: null, conversion: null },
    ])
  })

  test('review coverage and reviewers', () => {
    const { coverage } = compute()
    expect(coverage).toMatchObject({ active: 5, by_count: [1, 1, 3], missing_reviews: 3 })
    expect(pick(coverage.reviewers, ['member_id', 'name', 'reviewed', 'skipped'])).toEqual([
      { member_id: 1, name: 'Pia President', reviewed: 5, skipped: 0 },
      { member_id: 2, name: 'Vic Vice', reviewed: 3, skipped: 1 },
      { member_id: 3, name: 'Bo Board', reviewed: 3, skipped: 0 },
    ])
  })

  test('departments', () => {
    const rows = Object.fromEntries(compute().departments.map((row) => [row.department, row]))
    expect(rows.Marketing).toEqual({ department: 'Marketing', average_interest: 2.75, rated_high: 2, top_choice: 3, accepted: 1 })
    // B ties IT & Development and Research at 4 → both count as top_choice.
    expect(rows.Research).toEqual({ department: 'Research', average_interest: 3.5, rated_high: 1, top_choice: 1, accepted: 0 })
    expect(rows['IT & Development']).toEqual({ department: 'IT & Development', average_interest: 4, rated_high: 1, top_choice: 1, accepted: 0 })
    expect(rows.Industry).toEqual({ department: 'Industry', average_interest: 1, rated_high: 0, top_choice: 1, accepted: 0 })
    expect(rows['Legal & Finance']).toEqual({ department: 'Legal & Finance', average_interest: null, rated_high: 0, top_choice: 0, accepted: 0 })
    expect(compute().departments.map((row) => row.department)[0]).toBe('Marketing')
  })

  test('department normalization merges legacy External Affairs into External Relations', () => {
    const legacyApps = withReviewCounts([
      app('L1', '2027-04-02T10:00:00Z', {
        stage: 'interviewed',
        outcome: 'accepted',
        final_department: 'External Affairs',
        department_ratings: { 'External Affairs': 5, Research: 2 },
      }),
    ], [], [])
    const metrics = computeDashboardMetrics({
      cycle: CYCLE, applications: legacyApps, reviews: [], messages: [], events: [], members: MEMBERS, now: NOW,
    })
    const extRel = metrics.departments.find((row) => row.department === 'External Relations')!
    expect(extRel).toEqual({ department: 'External Relations', average_interest: 5, rated_high: 1, top_choice: 1, accepted: 1 })
  })

  test('funnel conversion excludes direct offers from interviewee-to-offer rate and tracks inferred reviews', () => {
    const directApps = withReviewCounts([
      // Interviewed and accepted
      app('I1', '2027-04-02T10:00:00Z', { stage: 'interviewed', outcome: 'accepted' }),
      // Interviewed and still open (no offer)
      app('I2', '2027-04-02T10:00:00Z', { stage: 'interviewed', outcome: null }),
      // Direct offer without interview (stage: applied, 0 reviews)
      app('D1', '2027-04-03T10:00:00Z', { stage: 'applied', outcome: 'accepted' }),
      // Invited with only 1 review (inferred reviewed)
      app('V1', '2027-04-04T10:00:00Z', { stage: 'invited', outcome: null }),
    ], [
      review('I1', 1), review('I1', 2),
      review('I2', 1), review('I2', 2),
      review('V1', 1),
    ], [])
    const metrics = computeDashboardMetrics({
      cycle: CYCLE, applications: directApps, reviews: [], messages: [], events: [], members: MEMBERS, now: NOW,
    })
    const acceptedStep = metrics.funnel.find((step) => step.status === 'accepted')!
    expect(acceptedStep).toMatchObject({ count: 2, reached: 2, conversion: 0.5 })
    expect(metrics.funnel_summary).toEqual({
      direct_offers: 1,
      interviewed_accepted: 1,
      interviewed_reached: 2,
      reviewed_complete: 2,
      reviewed_inferred: 1,
    })
  })

  test('decision emails tie to current outcome and deduplicate repeated sends', () => {
    const apps = withReviewCounts([
      // Accepted with two sent acceptance emails → counts as 1 emailed decision.
      app('A1', '2027-04-02T10:00:00Z', { stage: 'interviewed', outcome: 'accepted' }),
      // Was accepted and emailed, later reopened and rejected without rejection email → 0 emailed, 1 not emailed.
      app('A2', '2027-04-03T10:00:00Z', { stage: 'interviewed', outcome: 'rejected' }),
      // Withdrawn after an old acceptance email → excluded from decision email counts.
      app('A3', '2027-04-04T10:00:00Z', { stage: 'interviewed', outcome: 'withdrawn' }),
    ], [], [])
    const messages: DashboardMessage[] = [
      { application_id: 'A1', direction: 'out', template_key: 'acceptance', state: 'sent', created_at: '2027-04-10T10:00:00Z' },
      { application_id: 'A1', direction: 'out', template_key: 'acceptance', state: 'sent', created_at: '2027-04-11T10:00:00Z' },
      { application_id: 'A2', direction: 'out', template_key: 'acceptance', state: 'sent', created_at: '2027-04-10T10:00:00Z' },
      { application_id: 'A3', direction: 'out', template_key: 'acceptance', state: 'sent', created_at: '2027-04-10T10:00:00Z' },
    ]
    const metrics = computeDashboardMetrics({
      cycle: CYCLE, applications: apps, reviews: [], messages, events: [], members: MEMBERS, now: NOW,
    })
    expect(metrics.totals.accepted).toBe(1)
    expect(metrics.totals.rejected).toBe(1)
    expect(metrics.totals.withdrawn).toBe(1)
    expect(metrics.totals.decision_emails_sent).toBe(1)
    expect(metrics.totals.decisions_not_emailed).toBe(1)
  })

  test('owners', () => {
    expect(pick(compute().owners, ['member_id', 'owned', 'invited', 'scheduled', 'interviewed', 'accepted', 'waiting'])).toEqual([
      { member_id: 1, owned: 3, invited: 3, scheduled: 2, interviewed: 1, accepted: 1, waiting: 1 },
      { member_id: 2, owned: 2, invited: 2, scheduled: 0, interviewed: 0, accepted: 0, waiting: 0 },
    ])
  })

  test('applications over time, in Berlin days', () => {
    const { timeline } = compute()
    expect(timeline.opens_on).toBe('2027-04-01')
    expect(timeline.closes_on).toBe('2027-04-15')
    expect(timeline.days).toHaveLength(16)
    expect(timeline.days[0]).toEqual({ date: '2027-04-01', count: 0, cumulative: 0 })
    expect(timeline.days.find((day) => day.date === '2027-04-14')).toEqual({ date: '2027-04-14', count: 1, cumulative: 7 })
    expect(timeline.days.at(-1)).toEqual({ date: '2027-04-16', count: 1, cumulative: 8 })
  })

  test('onboarding and Munich availability', () => {
    expect(compute().availability).toEqual({
      onboarding: { all: { yes: 7, no: 1, unknown: 0 }, accepted: { yes: 1, no: 0, unknown: 0 } },
      in_munich: { all: { yes: 7, no: 1, unknown: 0 }, accepted: { yes: 1, no: 0, unknown: 0 } },
    })
  })

  test('empty cycle', () => {
    const metrics = computeDashboardMetrics({ cycle: CYCLE, applications: [], reviews: [], messages: [], events: [], members: {}, now: new Date('2027-03-01T00:00:00Z') })
    expect(metrics.totals.applications).toBe(0)
    expect(metrics.totals.latest_submitted_at).toBeNull()
    expect(metrics.timeline.days).toEqual([])
    expect(metrics.attention.every((entry) => entry.count === 0)).toBe(true)
    expect(metrics.funnel.every((step) => step.count === 0 && step.conversion === null)).toBe(true)
    expect(metrics.coverage.by_count).toEqual([0, 0, 0])
  })

  test('helpers', () => {
    expect(berlinDay('2027-04-15T21:59:00Z')).toBe('2027-04-15')
    expect(berlinDay('2027-04-15T22:30:00Z')).toBe('2027-04-16')
    expect(nextDay('2027-03-28')).toBe('2027-03-29')
    expect(nextDay('2027-12-31')).toBe('2028-01-01')
    expect(topDepartments({ Research: 4, 'IT & Development': 4 })).toEqual(['IT & Development', 'Research'])
    expect(topDepartments({ Marketing: 0 })).toEqual([])
    expect(withReviewCounts(RAW, REVIEWS, MARKS).find((row) => row.id === 'C')?.review_count).toBe(1)
  })

  test('deadline tiles use sign-aware Berlin calendar days', () => {
    // Screening due date already passed by 2 Berlin calendar days, even if phase was passed as 'screening'.
    const [appsPast, screeningPast] = deadlineTiles(
      { phase: 'screening', opens_at: '2027-04-01T08:00:00Z', closes_at: '2027-04-15T21:59:00Z', screening_due_at: '2027-04-18T21:59:00Z' },
      '2027-04-20T10:00:00Z',
    )
    expect(appsPast.label).toBe('Applications closed')
    expect(appsPast.value).toBe('5 days ago')
    expect(screeningPast.label).toBe('Screening ended')
    expect(screeningPast.value).toBe('2 days ago')

    // Future deadlines
    const [appsFuture, screeningFuture] = deadlineTiles(
      { phase: 'open', opens_at: '2027-04-01T08:00:00Z', closes_at: '2027-04-21T21:59:00Z', screening_due_at: '2027-04-25T21:59:00Z' },
      '2027-04-20T10:00:00Z',
    )
    expect(appsFuture.label).toBe('Applications close')
    expect(appsFuture.value).toBe('tomorrow')
    expect(screeningFuture.label).toBe('Screening due')
    expect(screeningFuture.value).toBe('in 5 days')
  })

  test('decision emails tile', () => {
    expect(decisionEmailsDetail({ accepted: 1, rejected: 1, decisions_not_emailed: 1 }, true)).toBe('1 decision not emailed yet')
    expect(decisionEmailsDetail({ accepted: 1, rejected: 1, decisions_not_emailed: 0 }, true)).toBe('Every acceptance & rejection emailed')
    expect(decisionEmailsDetail({ accepted: 0, rejected: 0, decisions_not_emailed: 0 }, true)).toBe('No acceptances or rejections yet')
    // Imported semester: decisions were emailed outside the platform.
    expect(decisionEmailsDetail({ accepted: 3, rejected: 2, decisions_not_emailed: 5 }, false)).toBe('Emails are off for this semester')
  })

  test('links into the applications table', () => {
    expect(applicationHref('sose-2027', 'abc')).toBe('/recruiting?cycle=sose-2027&app=abc')
    const decode = (href: string) => {
      const params = new URL(href, 'http://x').searchParams
      const vs = params.get('vs')
      return { view: params.get('view'), cycle: params.get('cycle'), vs: vs ? JSON.parse(Buffer.from(vs, 'base64url').toString('utf8')) : null }
    }
    expect(decode(attentionGroupHref('sose-2027', 'waiting_red')!)).toEqual({ view: 'waiting-on-us', cycle: 'sose-2027', vs: { chips: ['waiting_us_7'] } })
    expect(decode(attentionGroupHref('sose-2027', 'few_reviews')!).vs.chips).toEqual(['under_2_reviews'])
    expect(decode(attentionGroupHref('sose-2027', 'invited_not_scheduled')!)).toEqual({ view: 'invited', cycle: 'sose-2027', vs: null })
    expect(attentionGroupHref('sose-2027', 'failed_emails')).toBeNull()
    expect(decode(ownerHref('sose-2027', 7)).vs.filter.children[0]).toEqual({ kind: 'rule', column: 'owner', operator: 'is', value: 7 })
    expect(decode(departmentTopChoiceHref('sose-2027', 'Marketing')).vs.filter.children).toEqual([
      { kind: 'rule', column: 'top_department', operator: 'is', value: 'Marketing' },
    ])
    expect(decode(departmentHighRatedHref('sose-2027', 'Marketing')).vs.filter.children).toEqual([
      { kind: 'rule', column: 'dept:Marketing', operator: 'gte', value: 4 },
    ])
    expect(decode(departmentAcceptedHref('sose-2027', 'Marketing')).vs.filter.children).toEqual([
      { kind: 'rule', column: 'status', operator: 'is', value: 'accepted' },
      { kind: 'rule', column: 'final_department', operator: 'is', value: 'Marketing' },
    ])
  })

  test('consistent on the larger synthetic fixture', () => {
    const fixture = buildRecruitingFixture({ seed: 11, count: 60, cycleId: 'sose-2027' })
    const applications = withReviewCounts(fixture.applications as Raw[], fixture.reviews as DashboardReview[], fixture.potentialMarks)
    const metrics = computeDashboardMetrics({
      cycle: fixture.cycle, applications, reviews: fixture.reviews as DashboardReview[], messages: fixture.messages as DashboardMessage[],
      events: fixture.events as DashboardEvent[], members: {}, now: new Date('2027-04-20T10:00:00Z'),
    })
    expect(metrics.totals.applications).toBe(60)
    expect(metrics.funnel.reduce((sum, step) => sum + step.count, 0)).toBe(60)
    expect(metrics.totals.active + metrics.totals.decided).toBe(60)
    expect(metrics.coverage.by_count.reduce((sum, value) => sum + value, 0)).toBe(metrics.totals.active)
    expect(metrics.timeline.days.at(-1)?.cumulative).toBe(60)
    expect(group(metrics, 'failed_emails').count).toBe(1)
    const reviewedTotal = metrics.coverage.reviewers.reduce((sum, row) => sum + row.reviewed, 0)
    expect(reviewedTotal).toBe(fixture.reviews.filter((row: { state: string }) => row.state === 'submitted').length)
    for (const owner of metrics.owners) expect(owner.invited).toBeGreaterThanOrEqual(owner.scheduled)
  })
})
