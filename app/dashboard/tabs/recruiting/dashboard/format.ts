// Formatting for the recruiting dashboard. Everything is in Berlin time and relative to the
// metrics' `generated_at`, so the server render and the hydrated client print the same text.
import type { RecruitingCyclePhase } from '@/lib/recruiting/constants'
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

/** The two date tiles, worded for the cycle's phase. */
export function deadlineTiles(
  cycle: { phase: RecruitingCyclePhase; opens_at: string; closes_at: string; screening_due_at: string },
  nowIso: string,
): [DeadlineTile, DeadlineTile] {
  const now = Date.parse(nowIso)
  const until = (iso: string) => formatSpan(Date.parse(iso) - now)
  const applications: DeadlineTile =
    cycle.phase === 'upcoming'
      ? { label: 'Applications open in', value: until(cycle.opens_at), detail: `${formatDateTime(cycle.opens_at)}, closing ${formatDate(cycle.closes_at)}` }
      : cycle.phase === 'open'
        ? { label: 'Applications close in', value: until(cycle.closes_at), detail: formatDateTime(cycle.closes_at) }
        : { label: 'Applications closed', value: `${until(cycle.closes_at)} ago`, detail: formatDateTime(cycle.closes_at) }
  const screening: DeadlineTile =
    cycle.phase === 'closed'
      ? { label: 'Screening ended', value: `${until(cycle.screening_due_at)} ago`, detail: formatDateTime(cycle.screening_due_at) }
      : { label: 'Screening due in', value: until(cycle.screening_due_at), detail: formatDateTime(cycle.screening_due_at) }
  return [applications, screening]
}

export const plural = (count: number, one: string, many = `${one}s`) => `${formatInteger(count)} ${count === 1 ? one : many}`

/**
 * Detail line of the "Decision emails sent" tile. Semesters without automatic emails (the imported
 * WiSe 2026/27) were emailed outside the platform, so they never count as "not emailed yet".
 */
export function decisionEmailsDetail(
  totals: { accepted: number; rejected: number; decisions_not_emailed: number },
  automationEnabled: boolean,
): string {
  if (!automationEnabled) return 'Emails are off for this semester'
  if (totals.decisions_not_emailed) return `${plural(totals.decisions_not_emailed, 'decision')} not emailed yet`
  return totals.accepted + totals.rejected ? 'Every decision emailed' : 'No decisions yet'
}
