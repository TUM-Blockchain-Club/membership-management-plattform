// Recruiting dashboard numbers (plan 8.6). Pure functions over the list projection, reviews,
// outbound messages and pipeline events of one cycle, so the server route, the page and the unit
// tests compute exactly the same thing. No I/O, no "now" from the clock: callers pass `now`.
//
// Independence rule (coordination §1.3): nothing here exposes scores or recommendations. Reviews
// are only counted (who reviewed or skipped how many), never averaged.
import {
  normalizeDepartmentName,
  normalizeDepartmentRatings,
  RECRUITING_DEPARTMENTS,
  RECRUITING_REQUIRED_REVIEWS,
  RECRUITING_STAGES,
  RECRUITING_WAITING_AMBER_DAYS,
  RECRUITING_WAITING_RED_DAYS,
  RECRUITING_FOLLOW_UP_DAYS,
  topDepartments,
  type RecruitingMessageState,
  type RecruitingStage,
  type RecruitingTemplateKey,
} from '@/lib/recruiting/constants'
import {
  getRecruitingIndicators,
  RECRUITING_STATUS_LABELS,
  RECRUITING_STATUSES,
  type RecruitingStatus,
} from '@/lib/recruiting/indicators'
import { getRecruitingWarnings, hasKnockoutWarning } from '@/lib/recruiting/knockouts'
import { RECRUITING_TEMPLATE_DEFINITIONS } from '@/lib/recruiting/templateDefinitions'
import type {
  RecruitingApplicationListItem,
  RecruitingCycle,
  RecruitingMemberSummary,
  RecruitingReviewKind,
  RecruitingReviewState,
} from '@/lib/recruiting/types'

/** Days and dates are bucketed in the club's time zone, on the server and in the browser alike. */
export const DASHBOARD_TIME_ZONE = 'Europe/Berlin'
/** "Invited but not scheduled" after this many days (matches the first follow-up). */
export const DASHBOARD_INVITE_STALE_DAYS = RECRUITING_FOLLOW_UP_DAYS
/** "New" applications: submitted within this many days. */
export const DASHBOARD_NEW_DAYS = 7
/** Safety cap for the per-day series (a cycle window is a few weeks). */
const MAX_TIMELINE_DAYS = 400
const DAY_MS = 24 * 60 * 60 * 1000

// ---------------------------------------------------------------------------------------------
// Inputs
// ---------------------------------------------------------------------------------------------

/** The list-projection fields the dashboard reads (a full `RecruitingApplicationListItem` fits). */
export type DashboardApplication = Pick<
  RecruitingApplicationListItem,
  | 'id'
  | 'full_name'
  | 'submitted_at'
  | 'in_munich'
  | 'degree'
  | 'semester'
  | 'hours_per_week'
  | 'onboarding_available'
  | 'department_ratings'
  | 'stage'
  | 'outcome'
  | 'final_department'
  | 'owner_member_id'
  | 'interview_at'
  | 'last_outbound_at'
  | 'last_inbound_at'
  | 'unresponsive_at'
  | 'review_count'
  | 'potential_mark_member_ids'
>

export type DashboardReview = {
  application_id: string
  reviewer_member_id: number
  kind: RecruitingReviewKind
  state: RecruitingReviewState
}

export type DashboardMessage = {
  application_id: string
  direction: 'out' | 'in'
  template_key: RecruitingTemplateKey | null
  state: RecruitingMessageState
  created_at: string
}

export type DashboardEvent = {
  application_id: string | null
  type: string
  created_at: string
}

export type DashboardMember = Pick<RecruitingMemberSummary, 'id' | 'name' | 'picture_url'>

export type DashboardCycleDates = Pick<RecruitingCycle, 'opens_at' | 'closes_at' | 'screening_due_at'>

export type DashboardInput = {
  cycle: DashboardCycleDates
  applications: readonly DashboardApplication[]
  reviews: readonly DashboardReview[]
  messages: readonly DashboardMessage[]
  events: readonly DashboardEvent[]
  members: Readonly<Record<number, DashboardMember>>
  now: Date
}

// ---------------------------------------------------------------------------------------------
// Output (the `metrics` of GET /api/recruiting/dashboard)
// ---------------------------------------------------------------------------------------------

export const ATTENTION_GROUP_KEYS = [
  'waiting_red',
  'waiting_amber',
  'few_reviews',
  'unresponsive',
  'failed_emails',
  'knockouts',
  'invited_not_scheduled',
] as const
export type AttentionGroupKey = (typeof ATTENTION_GROUP_KEYS)[number]

export type AttentionItem = {
  /** Application id (side panel: `/recruiting?cycle=…&app=<id>`). */
  id: string
  name: string
  status: RecruitingStatus
  /** The number the group is about (days waiting, days since invited, …); null when not applicable. */
  days: number | null
  /** Short secondary text, e.g. "0/2 reviews" or "Not in Munich". */
  detail: string | null
}

export type AttentionGroup = { key: AttentionGroupKey; count: number; items: AttentionItem[] }

export type YesNoCounts = { yes: number; no: number; unknown: number }

export type FunnelStep = {
  status: RecruitingStatus
  label: string
  /** Applications currently in this status. */
  count: number
  /** Applications that reached this step or a later one (null for the exits rejected/withdrawn). */
  reached: number | null
  /** `reached` divided by the previous step's `reached` (for `accepted`, interviewed offers divided by interviewees; null for the first step and exits). */
  conversion: number | null
}

export type FunnelSummary = {
  /** Applications accepted without reaching the interviewed stage. */
  direct_offers: number
  /** Applications that interviewed and were accepted. */
  interviewed_accepted: number
  /** Applications that reached interviewed (denominator for interview-to-offer conversion). */
  interviewed_reached: number
  /** Applications with at least the required number of submitted reviews. */
  reviewed_complete: number
  /** Applications counted as reaching `reviewed` solely because they advanced to invited/scheduled/interviewed before hitting 2 reviews. */
  reviewed_inferred: number
}

export type ReviewerLoad = { member_id: number; name: string; picture_url: string | null; reviewed: number; skipped: number }

export type DepartmentRow = {
  department: string
  /** Mean rating 0–5 over applications that rated it; null without ratings. */
  average_interest: number | null
  /** Applications that rated this department 4 or 5. */
  rated_high: number
  /** Applications whose highest rating includes this department (ties count for each tied department). */
  top_choice: number
  /** Accepted applications with this final department. */
  accepted: number
}

export type OwnerRow = {
  member_id: number
  name: string
  picture_url: string | null
  /** Applications they own (sent the invite or acceptance). */
  owned: number
  invited: number
  scheduled: number
  interviewed: number
  accepted: number
  /** Owned applications currently waiting on the board. */
  waiting: number
}

export type TimelineDay = { date: string; count: number; cumulative: number }

export type RecruitingDashboardMetrics = {
  /** The "now" every relative number was computed for (ISO). */
  generated_at: string
  totals: {
    applications: number
    /** No outcome yet. */
    active: number
    new_last_7_days: number
    latest_submitted_at: string | null
    decided: number
    accepted: number
    rejected: number
    withdrawn: number
    /** Currently accepted or rejected applications with a matching sent decision email. */
    decision_emails_sent: number
    /** Currently accepted or rejected applications without a matching sent decision email. */
    decisions_not_emailed: number
    /** Active applications marked potential by at least one / two members. */
    potential_marked: number
    potential_two_plus: number
  }
  attention: AttentionGroup[]
  funnel: FunnelStep[]
  funnel_summary: FunnelSummary
  coverage: {
    /** Active applications (coverage is about the ones still to decide). */
    active: number
    /** Active applications with 0, 1 and 2+ submitted reviews. */
    by_count: [number, number, number]
    missing_reviews: number
    reviewers: ReviewerLoad[]
  }
  departments: DepartmentRow[]
  owners: OwnerRow[]
  timeline: { days: TimelineDay[]; opens_on: string; closes_on: string }
  availability: {
    onboarding: { all: YesNoCounts; accepted: YesNoCounts }
    in_munich: { all: YesNoCounts; accepted: YesNoCounts }
  }
}

// ---------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------

const dayFormatter = new Intl.DateTimeFormat('en-CA', { timeZone: DASHBOARD_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' })

/** `YYYY-MM-DD` of an instant in Berlin time. */
export function berlinDay(value: string | Date): string {
  return dayFormatter.format(typeof value === 'string' ? new Date(value) : value)
}

/** The calendar day after `YYYY-MM-DD`. */
export function nextDay(day: string): string {
  return new Date(Date.parse(`${day}T12:00:00Z`) + DAY_MS).toISOString().slice(0, 10)
}

const stageIndex = (stage: RecruitingStage) => RECRUITING_STAGES.indexOf(stage)
const time = (value: string | null | undefined) => (value ? Date.parse(value) : Number.NaN)
const wholeDays = (from: number, now: Date) => Math.max(0, Math.floor((now.getTime() - from) / DAY_MS))
const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name)

function emptyYesNo(): YesNoCounts {
  return { yes: 0, no: 0, unknown: 0 }
}

function countYesNo(target: YesNoCounts, value: boolean | null) {
  if (value === true) target.yes += 1
  else if (value === false) target.no += 1
  else target.unknown += 1
}

/**
 * Builds dashboard rows from raw application columns plus reviews and marks (what the server
 * route and the fixture have), filling `review_count` and `potential_mark_member_ids` the same way
 * as the list projection: submitted board reviews only.
 */
export function withReviewCounts<T extends Omit<DashboardApplication, 'review_count' | 'potential_mark_member_ids'>>(
  rows: readonly T[],
  reviews: readonly DashboardReview[],
  marks: readonly { application_id: string; member_id: number }[],
): (T & Pick<DashboardApplication, 'review_count' | 'potential_mark_member_ids'>)[] {
  const counts = new Map<string, number>()
  for (const review of reviews) {
    if (review.kind !== 'board' || review.state !== 'submitted') continue
    counts.set(review.application_id, (counts.get(review.application_id) ?? 0) + 1)
  }
  const marksByApp = new Map<string, number[]>()
  for (const mark of marks) marksByApp.set(mark.application_id, [...(marksByApp.get(mark.application_id) ?? []), mark.member_id])
  return rows.map((row) => ({ ...row, review_count: counts.get(row.id) ?? 0, potential_mark_member_ids: marksByApp.get(row.id) ?? [] }))
}

// ---------------------------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------------------------

export function computeDashboardMetrics(input: DashboardInput): RecruitingDashboardMetrics {
  const { now } = input
  const applications = input.applications.map((app) => ({
    ...app,
    department_ratings: normalizeDepartmentRatings(app.department_ratings),
    final_department: normalizeDepartmentName(app.final_department),
  }))
  const nowMs = now.getTime()
  const member = (id: number) => input.members[id] ?? { id, name: `Member ${id}`, picture_url: null }

  // Latest "invited" event per application (falls back to the invite email time).
  const invitedAt = new Map<string, number>()
  for (const event of input.events) {
    if (event.type !== 'invited' || !event.application_id) continue
    const at = time(event.created_at)
    if (!(at <= (invitedAt.get(event.application_id) ?? -Infinity))) invitedAt.set(event.application_id, at)
  }

  const appById = new Map(applications.map((app) => [app.id, app]))
  const rows = applications.map((app) => {
    const indicators = getRecruitingIndicators(app, now)
    const warnings = getRecruitingWarnings(app)
    return { app, indicators, knockout: hasKnockoutWarning(warnings), warnings }
  })

  // --- Totals ----------------------------------------------------------------------------------
  // Tie sent decision emails to each application's current outcome (accepted ↔ acceptance,
  // rejected ↔ rejection), counting unique currently-decided applications rather than raw sends.
  const acceptanceSent = new Set<string>()
  const rejectionSent = new Set<string>()
  for (const message of input.messages) {
    if (message.direction !== 'out' || message.state !== 'sent') continue
    if (message.template_key === 'acceptance') acceptanceSent.add(message.application_id)
    else if (message.template_key === 'rejection') rejectionSent.add(message.application_id)
  }
  const hasMatchingDecisionEmail = (app: DashboardApplication) =>
    (app.outcome === 'accepted' && acceptanceSent.has(app.id)) ||
    (app.outcome === 'rejected' && rejectionSent.has(app.id))
  const latest = applications.reduce<string | null>((best, app) => (best === null || time(app.submitted_at) > time(best) ? app.submitted_at : best), null)
  const count = (predicate: (app: DashboardApplication) => boolean) => applications.filter(predicate).length
  const active = applications.filter((app) => app.outcome === null)
  const totals: RecruitingDashboardMetrics['totals'] = {
    applications: applications.length,
    active: active.length,
    new_last_7_days: count((app) => nowMs - time(app.submitted_at) < DASHBOARD_NEW_DAYS * DAY_MS && time(app.submitted_at) <= nowMs),
    latest_submitted_at: latest,
    decided: applications.length - active.length,
    accepted: count((app) => app.outcome === 'accepted'),
    rejected: count((app) => app.outcome === 'rejected'),
    withdrawn: count((app) => app.outcome === 'withdrawn'),
    decision_emails_sent: count(hasMatchingDecisionEmail),
    decisions_not_emailed: count((app) => (app.outcome === 'accepted' || app.outcome === 'rejected') && !hasMatchingDecisionEmail(app)),
    potential_marked: active.filter((app) => app.potential_mark_member_ids.length >= 1).length,
    potential_two_plus: active.filter((app) => app.potential_mark_member_ids.length >= 2).length,
  }

  // --- Needs attention -------------------------------------------------------------------------
  const item = (row: (typeof rows)[number], days: number | null, detail: string | null): AttentionItem => ({
    id: row.app.id,
    name: row.app.full_name,
    status: row.indicators.status,
    days,
    detail,
  })
  const byDaysDesc = (a: AttentionItem, b: AttentionItem) => (b.days ?? 0) - (a.days ?? 0) || a.name.localeCompare(b.name)
  const submittedAsc = (a: AttentionItem, b: AttentionItem) =>
    time(appById.get(a.id)?.submitted_at) - time(appById.get(b.id)?.submitted_at) || a.name.localeCompare(b.name)

  const waitingOnBoard = rows.filter((row) => row.indicators.waitingOn === 'board' && row.indicators.daysWaiting !== null)
  const waitingRed = waitingOnBoard
    .filter((row) => (row.indicators.daysWaiting as number) >= RECRUITING_WAITING_RED_DAYS)
    .map((row) => item(row, row.indicators.daysWaiting, row.indicators.statusLabel))
    .sort(byDaysDesc)
  const waitingAmber = waitingOnBoard
    .filter((row) => {
      const days = row.indicators.daysWaiting as number
      return days >= RECRUITING_WAITING_AMBER_DAYS && days < RECRUITING_WAITING_RED_DAYS
    })
    .map((row) => item(row, row.indicators.daysWaiting, row.indicators.statusLabel))
    .sort(byDaysDesc)
  const fewReviews = rows
    .filter((row) => row.app.outcome === null && row.app.review_count < RECRUITING_REQUIRED_REVIEWS)
    .map((row) => item(row, row.indicators.daysSinceApplied, `${row.app.review_count}/${RECRUITING_REQUIRED_REVIEWS} reviews`))
    .sort(submittedAsc)
  const unresponsive = rows
    .filter((row) => row.indicators.unresponsive)
    .map((row) => item(row, row.indicators.daysWaiting, row.indicators.statusLabel))
    .sort(byDaysDesc)

  const failedByApp = new Map<string, { labels: Set<string>; oldest: number }>()
  for (const message of input.messages) {
    if (message.direction !== 'out' || message.state !== 'failed' || !appById.has(message.application_id)) continue
    const entry = failedByApp.get(message.application_id) ?? { labels: new Set<string>(), oldest: Infinity }
    entry.labels.add(message.template_key ? RECRUITING_TEMPLATE_DEFINITIONS[message.template_key]?.label ?? message.template_key : 'Email')
    entry.oldest = Math.min(entry.oldest, time(message.created_at))
    failedByApp.set(message.application_id, entry)
  }
  const rowById = new Map(rows.map((row) => [row.app.id, row]))
  const failedEmails = [...failedByApp.entries()]
    .map(([id, entry]) => item(rowById.get(id)!, Number.isFinite(entry.oldest) ? wholeDays(entry.oldest, now) : null, [...entry.labels].join(', ')))
    .sort(byDaysDesc)

  const knockouts = rows
    .filter((row) => row.app.outcome === null && row.knockout)
    .map((row) => item(row, row.indicators.daysSinceApplied, row.warnings.filter((w) => w.severity === 'knockout').map((w) => w.label).join(', ')))
    .sort(submittedAsc)

  // Unresponsive applicants are listed above; this group is about invites nobody followed up on yet.
  const invitedNotScheduled = rows
    .filter((row) => row.app.outcome === null && row.app.stage === 'invited' && !row.indicators.unresponsive)
    .flatMap((row) => {
      const at = invitedAt.get(row.app.id) ?? time(row.app.last_outbound_at)
      if (!Number.isFinite(at) || nowMs - at <= DASHBOARD_INVITE_STALE_DAYS * DAY_MS) return []
      const replied = row.app.last_inbound_at !== null && time(row.app.last_inbound_at) > at
      return [item(row, wholeDays(at, now), replied ? 'Applicant replied' : 'No reply yet')]
    })
    .sort(byDaysDesc)

  const groups: Record<AttentionGroupKey, AttentionItem[]> = {
    waiting_red: waitingRed,
    waiting_amber: waitingAmber,
    few_reviews: fewReviews,
    unresponsive,
    failed_emails: failedEmails,
    knockouts,
    invited_not_scheduled: invitedNotScheduled,
  }
  const attention = ATTENTION_GROUP_KEYS.map((key) => ({ key, count: groups[key].length, items: groups[key] }))

  // --- Funnel ----------------------------------------------------------------------------------
  const statusCounts = Object.fromEntries(RECRUITING_STATUSES.map((status) => [status, 0])) as Record<RecruitingStatus, number>
  for (const row of rows) statusCounts[row.indicators.status] += 1
  const interviewedReached = count((app) => stageIndex(app.stage) >= 3)
  const interviewedAccepted = count((app) => app.outcome === 'accepted' && app.stage === 'interviewed')
  const directOffers = count((app) => app.outcome === 'accepted' && app.stage !== 'interviewed')
  const reviewedComplete = count((app) => app.review_count >= RECRUITING_REQUIRED_REVIEWS)
  const reviewedInferred = count((app) => app.review_count < RECRUITING_REQUIRED_REVIEWS && stageIndex(app.stage) >= 1)
  const reachedBy: Partial<Record<RecruitingStatus, (app: DashboardApplication) => boolean>> = {
    needs_review: () => true,
    reviewed: (app) => app.review_count >= RECRUITING_REQUIRED_REVIEWS || stageIndex(app.stage) >= 1,
    invited: (app) => stageIndex(app.stage) >= 1,
    scheduled: (app) => stageIndex(app.stage) >= 2,
    interviewed: (app) => stageIndex(app.stage) >= 3,
    accepted: (app) => app.outcome === 'accepted',
  }
  let previousReached: number | null = null
  const funnel: FunnelStep[] = RECRUITING_STATUSES.map((status) => {
    const test = reachedBy[status]
    const reached = test ? count(test) : null
    const conversion =
      status === 'accepted'
        ? interviewedReached > 0 ? interviewedAccepted / interviewedReached : null
        : reached !== null && previousReached !== null && previousReached > 0 ? reached / previousReached : null
    if (reached !== null) previousReached = reached
    return { status, label: RECRUITING_STATUS_LABELS[status], count: statusCounts[status], reached, conversion }
  })
  const funnelSummary: FunnelSummary = {
    direct_offers: directOffers,
    interviewed_accepted: interviewedAccepted,
    interviewed_reached: interviewedReached,
    reviewed_complete: reviewedComplete,
    reviewed_inferred: reviewedInferred,
  }

  // --- Review coverage -------------------------------------------------------------------------
  const byCount: [number, number, number] = [0, 0, 0]
  let missingReviews = 0
  for (const app of active) {
    byCount[Math.min(app.review_count, 2)] += 1
    missingReviews += Math.max(0, RECRUITING_REQUIRED_REVIEWS - app.review_count)
  }
  const loads = new Map<number, ReviewerLoad>()
  for (const review of input.reviews) {
    if (review.kind !== 'board' || !appById.has(review.application_id)) continue
    const info = member(review.reviewer_member_id)
    const load = loads.get(review.reviewer_member_id) ?? { member_id: info.id, name: info.name, picture_url: info.picture_url, reviewed: 0, skipped: 0 }
    if (review.state === 'submitted') load.reviewed += 1
    else load.skipped += 1
    loads.set(review.reviewer_member_id, load)
  }
  const reviewers = [...loads.values()].sort((a, b) => b.reviewed - a.reviewed || b.skipped - a.skipped || byName(a, b))

  // --- Departments -----------------------------------------------------------------------------
  const topDeptsByApp = new Map(applications.map((app) => [app.id, topDepartments(app.department_ratings)]))
  const departments: DepartmentRow[] = RECRUITING_DEPARTMENTS.map((department) => {
    const ratings = applications
      .map((app) => app.department_ratings?.[department])
      .filter((value): value is number => typeof value === 'number' && Number.isFinite(value))
    return {
      department,
      average_interest: ratings.length ? ratings.reduce((sum, value) => sum + value, 0) / ratings.length : null,
      rated_high: ratings.filter((value) => value >= 4).length,
      top_choice: count((app) => (topDeptsByApp.get(app.id) ?? []).includes(department)),
      accepted: count((app) => app.outcome === 'accepted' && app.final_department === department),
    }
  })

  // --- Owners ----------------------------------------------------------------------------------
  const owners = new Map<number, OwnerRow>()
  for (const row of rows) {
    const id = row.app.owner_member_id
    if (id === null) continue
    const info = member(id)
    const owner = owners.get(id) ?? {
      member_id: id, name: info.name, picture_url: info.picture_url, owned: 0, invited: 0, scheduled: 0, interviewed: 0, accepted: 0, waiting: 0,
    }
    const index = stageIndex(row.app.stage)
    owner.owned += 1
    if (index >= 1) owner.invited += 1
    if (index >= 2) owner.scheduled += 1
    if (index >= 3) owner.interviewed += 1
    if (row.app.outcome === 'accepted') owner.accepted += 1
    if (row.indicators.waitingOn === 'board') owner.waiting += 1
    owners.set(id, owner)
  }
  const ownerRows = [...owners.values()].sort((a, b) => b.waiting - a.waiting || b.owned - a.owned || byName(a, b))

  // --- Timeline --------------------------------------------------------------------------------
  const perDay = new Map<string, number>()
  for (const app of applications) {
    const day = berlinDay(app.submitted_at)
    perDay.set(day, (perDay.get(day) ?? 0) + 1)
  }
  const opensOn = berlinDay(input.cycle.opens_at)
  const closesOn = berlinDay(input.cycle.closes_at)
  const today = berlinDay(now)
  const submittedDays = [...perDay.keys()].sort()
  const start = [opensOn, ...submittedDays].sort()[0]
  const end = [submittedDays.at(-1) ?? start, today < closesOn ? today : closesOn].sort().at(-1) as string
  const days: TimelineDay[] = []
  let cumulative = 0
  if (applications.length || today >= opensOn) {
    for (let day = start; day <= end && days.length < MAX_TIMELINE_DAYS; day = nextDay(day)) {
      const value = perDay.get(day) ?? 0
      cumulative += value
      days.push({ date: day, count: value, cumulative })
    }
  }

  // --- Availability ----------------------------------------------------------------------------
  const availability = {
    onboarding: { all: emptyYesNo(), accepted: emptyYesNo() },
    in_munich: { all: emptyYesNo(), accepted: emptyYesNo() },
  }
  for (const app of applications) {
    countYesNo(availability.onboarding.all, app.onboarding_available)
    countYesNo(availability.in_munich.all, app.in_munich)
    if (app.outcome === 'accepted') {
      countYesNo(availability.onboarding.accepted, app.onboarding_available)
      countYesNo(availability.in_munich.accepted, app.in_munich)
    }
  }

  return {
    generated_at: now.toISOString(),
    totals,
    attention,
    funnel,
    funnel_summary: funnelSummary,
    coverage: { active: active.length, by_count: byCount, missing_reviews: missingReviews, reviewers },
    departments,
    owners: ownerRows,
    timeline: { days, opens_on: opensOn, closes_on: closesOn },
    availability,
  }
}

// ---------------------------------------------------------------------------------------------
// Links into the applications table (E2's URL format: `?view=<built-in id>&vs=<base64url JSON diff>`)
// ---------------------------------------------------------------------------------------------

function base64Url(text: string): string {
  const bytes = new TextEncoder().encode(text)
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

type FilterRule = { kind: 'rule'; column: string; operator: string; value?: string | number | string[] }
const where = (...children: FilterRule[]) => ({ kind: 'group', conjunction: 'and', children })
const ACTIVE_STATUSES = ['needs_review', 'reviewed', 'invited', 'scheduled', 'interviewed']

/** The side panel of one application. */
export function applicationHref(cycleId: string, applicationId: string): string {
  return `/recruiting?cycle=${encodeURIComponent(cycleId)}&app=${encodeURIComponent(applicationId)}`
}

function tableHref(cycleId: string, view: string, changes?: Record<string, unknown>): string {
  const params = new URLSearchParams({ cycle: cycleId })
  if (view !== 'all') params.set('view', view)
  if (changes) params.set('vs', base64Url(JSON.stringify(changes)))
  return `/recruiting?${params.toString()}`
}

/** Filtered table view for an attention group, or null when the table has no matching filter. */
export function attentionGroupHref(cycleId: string, key: AttentionGroupKey): string | null {
  switch (key) {
    case 'waiting_red': return tableHref(cycleId, 'waiting-on-us', { chips: ['waiting_us_7'] })
    case 'waiting_amber': return tableHref(cycleId, 'waiting-on-us', {
      filter: where({ kind: 'rule', column: 'waiting_on', operator: 'is', value: 'board' },
        { kind: 'rule', column: 'days_waiting', operator: 'gte', value: RECRUITING_WAITING_AMBER_DAYS },
        { kind: 'rule', column: 'days_waiting', operator: 'lt', value: RECRUITING_WAITING_RED_DAYS }),
    })
    case 'few_reviews': return tableHref(cycleId, 'all', {
      chips: ['under_2_reviews'], sorts: [{ id: 'reviews', desc: false }, { id: 'submitted_at', desc: false }],
    })
    case 'unresponsive': return tableHref(cycleId, 'invited', { filter: where({ kind: 'rule', column: 'unresponsive', operator: 'is_true' }) })
    case 'knockouts': return tableHref(cycleId, 'knockouts', {
      filter: where({ kind: 'rule', column: 'knockout', operator: 'is_true' }, { kind: 'rule', column: 'status', operator: 'is_any_of', value: ACTIVE_STATUSES }),
    })
    case 'invited_not_scheduled': return tableHref(cycleId, 'invited')
    case 'failed_emails': return null
  }
}

/** Applications owned by one member. */
export function ownerHref(cycleId: string, memberId: number): string {
  return tableHref(cycleId, 'all', { filter: where({ kind: 'rule', column: 'owner', operator: 'is', value: memberId }) })
}

/** Applications in one computed status. */
export function statusHref(cycleId: string, status: RecruitingStatus): string {
  return tableHref(cycleId, 'all', { filter: where({ kind: 'rule', column: 'status', operator: 'is', value: status }) })
}

/** Applications whose top department is this one. */
export function departmentTopChoiceHref(cycleId: string, department: string): string {
  return tableHref(cycleId, 'all', { filter: where({ kind: 'rule', column: 'top_department', operator: 'is', value: department }) })
}

/** Applications that rated this department 4 or 5. */
export function departmentHighRatedHref(cycleId: string, department: string): string {
  return tableHref(cycleId, 'all', { filter: where({ kind: 'rule', column: `dept:${department}`, operator: 'gte', value: 4 }) })
}

/** Applications accepted into this final department. */
export function departmentAcceptedHref(cycleId: string, department: string): string {
  return tableHref(cycleId, 'all', {
    filter: where(
      { kind: 'rule', column: 'status', operator: 'is', value: 'accepted' },
      { kind: 'rule', column: 'final_department', operator: 'is', value: department },
    ),
  })
}

/** Alias for `departmentTopChoiceHref`. */
export const departmentHref = departmentTopChoiceHref

/** Body of `GET /api/recruiting/dashboard?cycle=<id>`; `cycle` and `metrics` are null when no semester exists. */
export type RecruitingDashboardResponse = {
  ok: true
  cycle: RecruitingCycle | null
  metrics: RecruitingDashboardMetrics | null
  excluded_test_count?: number
}
