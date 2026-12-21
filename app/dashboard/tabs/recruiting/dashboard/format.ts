// Formatting for the recruiting dashboard. Everything is in Berlin time and relative to the
// metrics' `generated_at`, so the server render and the hydrated client print the same text.
import { formatRecruitingDeadline, type RecruitingCyclePhase } from '@/lib/recruiting/constants'
import { DASHBOARD_TIME_ZONE } from './metrics'

const LOCALE = 'en-GB'
const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS

const integerFormat = new Intl.NumberFormat(LOCALE)
const dateTimeFormat = new Intl.DateTimeFormat(LOCALE, {
  timeZone: DASHBOARD_TIME_ZONE, weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit',
})
const dateFormat = new Intl.DateTimeFormat(LOCALE, { timeZone: DASHBOARD_TIME_ZONE, weekday: 'short', day: 'numeric', month: 'short' })
const timeFormat = new Intl.DateTimeFormat(LOCALE, { timeZone: DASHBOARD_TIME_ZONE, hour: '2-digit', minute: '2-digit' })
const dayFormat = new Intl.DateTimeFormat(LOCALE, { timeZone: 'UTC', day: 'numeric', month: 'short' })
const longDayFormat = new Intl.DateTimeFormat(LOCALE, { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' })

export const formatInteger = (value: number) => integerFormat.format(value)

/** `Tue 15 Apr, 23:59` */
export const formatDateTime = (iso: string) => dateTimeFormat.format(new Date(iso))
/** `Tue 15 Apr` */
export const formatDate = (iso: string) => dateFormat.format(new Date(iso))
/** `10:32` */
export const formatTime = (iso: string) => timeFormat.format(new Date(iso))
/** `15 Apr` for a `YYYY-MM-DD` day key. */
export const formatDay = (day: string) => dayFormat.format(new Date(`${day}T12:00:00Z`))
/** `Thu 15 Apr` for a `YYYY-MM-DD` day key. */
export const formatLongDay = (day: string) => longDayFormat.format(new Date(`${day}T12:00:00Z`))

/** `71%`; `–` for null. */
export function formatPercent(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return '–'
  return `${Math.round(value * 100)}%`
}

/** `3.4`; `–` for null. */
export const formatDecimal = (value: number | null) => (value === null ? '–' : value.toFixed(1))

/** Length of a span, coarse: `45 minutes`, `5 hours`, `1 day`, `12 days`. */
export function formatSpan(ms: number): string {
  const abs = Math.abs(ms)
  if (abs < HOUR_MS) {
    const minutes = Math.max(1, Math.round(abs / 60_000))
    return `${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`
  }
  if (abs < 2 * DAY_MS) {
    const hours = Math.round(abs / HOUR_MS)
    return hours >= 24 ? '1 day' : `${hours} ${hours === 1 ? 'hour' : 'hours'}`
  }
  const days = Math.floor(abs / DAY_MS)
  return `${days} days`
}

/** `in 3 days` / `3 days ago` relative to `nowIso`. */
export function formatRelative(iso: string, nowIso: string): string {
  const diff = Date.parse(iso) - Date.parse(nowIso)
  return diff >= 0 ? `in ${formatSpan(diff)}` : `${formatSpan(diff)} ago`
}

export type DeadlineTile = { label: string; value: string; detail: string }

/** The two date tiles, worded using Berlin calendar days and sign-aware past/future phrasing. */
export function deadlineTiles(
  cycle: { phase: RecruitingCyclePhase; opens_at: string; closes_at: string; screening_due_at: string },
  nowIso: string,
): [DeadlineTile, DeadlineTile] {
  const now = new Date(nowIso)
  const opens = formatRecruitingDeadline(cycle.opens_at, now)
  const closes = formatRecruitingDeadline(cycle.closes_at, now)
  const screeningDue = formatRecruitingDeadline(cycle.screening_due_at, now)

  const applications: DeadlineTile = !opens.isPast
    ? { label: 'Applications open', value: opens.relative, detail: `${formatDateTime(cycle.opens_at)}, closing ${formatDate(cycle.closes_at)}` }
    : !closes.isPast
      ? { label: 'Applications close', value: closes.relative, detail: formatDateTime(cycle.closes_at) }
      : { label: 'Applications closed', value: closes.relative, detail: formatDateTime(cycle.closes_at) }

  const screening: DeadlineTile = screeningDue.isPast
    ? { label: 'Screening ended', value: screeningDue.relative, detail: formatDateTime(cycle.screening_due_at) }
    : { label: 'Screening due', value: screeningDue.relative, detail: formatDateTime(cycle.screening_due_at) }

  return [applications, screening]
}

export const plural = (count: number, one: string, many = `${one}s`) => `${formatInteger(count)} ${count === 1 ? one : many}`

/**
 * Detail line of the "Decision emails" tile (acceptances & rejections only, excluding withdrawn).
 * Semesters without automatic emails (the imported WiSe 2026/27) were emailed outside the platform,
 * so they never count as "not emailed yet".
 */
export function decisionEmailsDetail(
  totals: { accepted: number; rejected: number; decisions_not_emailed: number },
  automationEnabled: boolean,
): string {
  if (!automationEnabled) return 'Emails are off for this semester'
  const decisions = totals.accepted + totals.rejected
  if (decisions === 0) return 'No acceptances or rejections yet'
  if (totals.decisions_not_emailed > 0) return `${plural(totals.decisions_not_emailed, 'decision')} not emailed yet`
  return 'Every acceptance & rejection emailed'
}
