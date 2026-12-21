// Computed status and "waiting on" indicators (plan 5.2 and 8.5). Pure functions of the list
// projection and "now", so the browser and server always agree.
import {
  RECRUITING_REQUIRED_REVIEWS,
  RECRUITING_WAITING_AMBER_DAYS,
  RECRUITING_WAITING_RED_DAYS,
  type RecruitingOutcome,
  type RecruitingStage,
} from './constants'

export const RECRUITING_STATUSES = [
  'needs_review',
  'reviewed',
  'invited',
  'scheduled',
  'interviewed',
  'accepted',
  'rejected',
  'withdrawn',
] as const
export type RecruitingStatus = (typeof RECRUITING_STATUSES)[number]

export const RECRUITING_STATUS_LABELS: Record<RecruitingStatus, string> = {
  needs_review: 'Needs review',
  reviewed: 'Reviewed',
  invited: 'Invited',
  scheduled: 'Scheduled',
  interviewed: 'Interviewed',
  accepted: 'Accepted',
  rejected: 'Rejected',
  withdrawn: 'Withdrawn',
}

export type RecruitingWaitingOn = 'applicant' | 'board'
export type RecruitingTone = 'green' | 'amber' | 'red'

export const RECRUITING_UNRESPONSIVE_HINT = 'No response after 2 follow-ups. Consider moving on.'

export type RecruitingIndicatorInput = {
  stage: RecruitingStage
  outcome: RecruitingOutcome | null
  review_count: number
  submitted_at: string
  interview_at: string | null
  interviewed_at?: string | null
  last_outbound_at: string | null
  last_inbound_at: string | null
  unresponsive_at: string | null
}

export type RecruitingIndicators = {
  status: RecruitingStatus
  statusLabel: string
  /** Null when nobody is waiting (rejected/withdrawn, or an interview still ahead). */
  waitingOn: RecruitingWaitingOn | null
  waitingSince: string | null
  daysWaiting: number | null
  tone: RecruitingTone | null
  unresponsive: boolean
  daysSinceApplied: number
  /** Days since the applicant's last email, null if they never wrote. */
  daysSinceLastReply: number | null
}

const DAY_MS = 24 * 60 * 60 * 1000

export function daysBetween(from: string | Date, now: Date): number {
  const start = typeof from === 'string' ? new Date(from) : from
  return Math.max(0, Math.floor((now.getTime() - start.getTime()) / DAY_MS))
}

export function getRecruitingStatus(input: Pick<RecruitingIndicatorInput, 'stage' | 'outcome' | 'review_count'>): RecruitingStatus {
  if (input.outcome) return input.outcome
  if (input.stage === 'applied') return input.review_count >= RECRUITING_REQUIRED_REVIEWS ? 'reviewed' : 'needs_review'
  return input.stage
}

export function getWaitingTone(days: number): RecruitingTone {
  if (days >= RECRUITING_WAITING_RED_DAYS) return 'red'
  if (days >= RECRUITING_WAITING_AMBER_DAYS) return 'amber'
  return 'green'
}

const time = (value: string | null) => (value ? new Date(value).getTime() : null)

function latest(...values: (string | null)[]): string | null {
  return values.reduce<string | null>((best, value) => {
    if (!value) return best
    return best === null || new Date(value).getTime() > new Date(best).getTime() ? value : best
  }, null)
}

/** Our last email is newer than their last reply (or they never replied). */
function awaitingApplicantReply(input: RecruitingIndicatorInput): boolean {
  const outbound = time(input.last_outbound_at)
  const inbound = time(input.last_inbound_at)
  return outbound !== null && (inbound === null || outbound > inbound)
}

function getWaiting(input: RecruitingIndicatorInput, now: Date): { waitingOn: RecruitingWaitingOn; since: string } | null {
  if (input.outcome === 'rejected' || input.outcome === 'withdrawn') return null
  const expectsApplicant = input.outcome === 'accepted' || (input.outcome === null && input.stage === 'invited')
  if (expectsApplicant && awaitingApplicantReply(input)) {
    return { waitingOn: 'applicant', since: input.last_outbound_at as string }
  }
  if (input.outcome === null && input.stage === 'scheduled') {
    // Nobody is late before the interview happens.
    if (!input.interview_at || new Date(input.interview_at).getTime() > now.getTime()) return null
    return { waitingOn: 'board', since: latest(input.interview_at, input.last_inbound_at) as string }
  }
  const interviewDone =
    input.stage === 'interviewed'
      ? (input.interviewed_at ??
        (input.interview_at && new Date(input.interview_at).getTime() <= now.getTime() ? input.interview_at : null))
      : null
  return { waitingOn: 'board', since: latest(input.submitted_at, input.last_inbound_at, interviewDone) as string }
}

export function getRecruitingIndicators(input: RecruitingIndicatorInput, now: Date = new Date()): RecruitingIndicators {
  const status = getRecruitingStatus(input)
  const waiting = getWaiting(input, now)
  const daysWaiting = waiting ? daysBetween(waiting.since, now) : null
  return {
    status,
    statusLabel: RECRUITING_STATUS_LABELS[status],
    waitingOn: waiting?.waitingOn ?? null,
    waitingSince: waiting?.since ?? null,
    daysWaiting,
    tone: daysWaiting === null ? null : getWaitingTone(daysWaiting),
    unresponsive: input.unresponsive_at !== null && waiting?.waitingOn === 'applicant',
    daysSinceApplied: daysBetween(input.submitted_at, now),
    daysSinceLastReply: input.last_inbound_at ? daysBetween(input.last_inbound_at, now) : null,
  }
}
