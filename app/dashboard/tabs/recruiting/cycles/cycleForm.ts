// Pure helpers for the semester dialog (Settings page and semester selector) and the
// /api/recruiting/cycles routes: cycle ids and names from season + year, Europe/Berlin wall-clock
// <-> UTC conversion, and the date rules the database enforces (`recruiting_cycles_dates_check`,
// `recruiting_cycles_no_overlap`). Safe to import from client and server code.
import { RECRUITING_CYCLE_ID_PATTERN } from '@/lib/recruiting/constants'

export const RECRUITING_TIME_ZONE = 'Europe/Berlin'

export type RecruitingSeason = 'wise' | 'sose'

export type CycleWindow = { opens_at: string; closes_at: string; screening_due_at: string }
export type CycleSummary = CycleWindow & { id: string; name: string }

export type CycleField = 'id' | 'name' | 'opens_at' | 'closes_at' | 'screening_due_at' | 'automation_enabled'
export type CycleValidationError = { field: CycleField; error: 'invalid_payload' | 'overlap' | 'conflict'; message: string }

export const CYCLE_NAME_MAX_LENGTH = 80

/** `wise-2027-28` for the winter semester starting in 2027, `sose-2027` for the summer semester. */
export function cycleIdFor(season: RecruitingSeason, year: number): string {
  if (season === 'sose') return `sose-${year}`
  return `wise-${year}-${String((year + 1) % 100).padStart(2, '0')}`
}

const twoDigits = (year: number) => String(year % 100).padStart(2, '0')

/**
 * Semester names follow one pattern with two-digit years: `SoSe 27` for the summer semester,
 * `WiSe 27/28` for the winter semester starting in 2027. New semesters always get this name;
 * existing rows keep whatever name they were created with.
 */
export function cycleNameFor(season: RecruitingSeason, year: number): string {
  if (season === 'sose') return `SoSe ${twoDigits(year)}`
  return `WiSe ${twoDigits(year)}/${twoDigits(year + 1)}`
}

export function parseCycleId(id: string): { season: RecruitingSeason; year: number } | null {
  const match = /^(wise|sose)-([0-9]{4})/.exec(id)
  if (!match || !RECRUITING_CYCLE_ID_PATTERN.test(id)) return null
  return { season: match[1] as RecruitingSeason, year: Number(match[2]) }
}

/** The pattern name for a canonical cycle id (`sose-2027` → `SoSe 27`), or null for anything else. */
export function cycleNameForId(id: string): string | null {
  const parsed = parseCycleId(id)
  if (!parsed || cycleIdFor(parsed.season, parsed.year) !== id) return null
  return cycleNameFor(parsed.season, parsed.year)
}

/** The semester after the latest existing one, or the next one by calendar when there is none. */
export function suggestNextSeason(cycleIds: string[], now = new Date()): { season: RecruitingSeason; year: number } {
  const parsed = cycleIds.map(parseCycleId).filter((value): value is NonNullable<typeof value> => value !== null)
  if (parsed.length > 0) {
    // Order: sose-Y < wise-Y < sose-(Y+1).
    const latest = parsed.reduce((best, current) =>
      current.year * 2 + (current.season === 'wise' ? 1 : 0) > best.year * 2 + (best.season === 'wise' ? 1 : 0) ? current : best)
    return latest.season === 'wise' ? { season: 'sose', year: latest.year + 1 } : { season: 'wise', year: latest.year }
  }
  const month = now.getUTCMonth() + 1
  const year = now.getUTCFullYear()
  if (month <= 3) return { season: 'sose', year }
  if (month <= 9) return { season: 'wise', year }
  return { season: 'sose', year: year + 1 }
}

// ---------------------------------------------------------------------------------------------
// Europe/Berlin <-> UTC. Pickers work with `yyyy-MM-ddTHH:mm` wall-clock values in Berlin; the
// database stores timestamptz, sent as UTC ISO strings.
// ---------------------------------------------------------------------------------------------

const berlinParts = new Intl.DateTimeFormat('en-US', {
  timeZone: RECRUITING_TIME_ZONE,
  hourCycle: 'h23',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
})

function wallClock(utcMs: number) {
  const parts: Record<string, string> = {}
  for (const part of berlinParts.formatToParts(new Date(utcMs))) parts[part.type] = part.value
  return {
    year: Number(parts.year), month: Number(parts.month), day: Number(parts.day),
    hour: Number(parts.hour), minute: Number(parts.minute), second: Number(parts.second),
  }
}

/** Minutes Berlin is ahead of UTC at this instant (60 in winter, 120 in summer). */
function berlinOffsetMinutes(utcMs: number): number {
  const wall = wallClock(utcMs)
  const asUtc = Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute, wall.second)
  return Math.round((asUtc - Math.floor(utcMs / 1000) * 1000) / 60000)
}

/** `2027-03-01T09:00` (Berlin) → `2027-03-01T08:00:00.000Z`. Null for empty or malformed input. */
export function berlinLocalToIso(local: string): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(local)
  if (!match) return null
  const [year, month, day, hour, minute] = match.slice(1).map(Number)
  const wall = Date.UTC(year, month - 1, day, hour, minute)
  if (!Number.isFinite(wall)) return null
  const firstGuess = wall - berlinOffsetMinutes(wall) * 60000
  const offset = berlinOffsetMinutes(firstGuess)
  return new Date(wall - offset * 60000).toISOString()
}

/** ISO timestamp → `yyyy-MM-ddTHH:mm` in Berlin (empty string for empty/invalid input). */
export function isoToBerlinLocal(iso: string | null | undefined): string {
  if (!iso) return ''
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms)) return ''
  const wall = wallClock(ms)
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${wall.year}-${pad(wall.month)}-${pad(wall.day)}T${pad(wall.hour)}:${pad(wall.minute)}`
}

const berlinDisplay = new Intl.DateTimeFormat('en-GB', {
  timeZone: RECRUITING_TIME_ZONE,
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
})

/** `Mon, 1 Mar 2027, 09:00` in Berlin time. */
export function formatBerlin(iso: string): string {
  const ms = Date.parse(iso)
  return Number.isFinite(ms) ? berlinDisplay.format(new Date(ms)) : '–'
}

// ---------------------------------------------------------------------------------------------
// Validation (mirrors the RPC; the database stays authoritative)
// ---------------------------------------------------------------------------------------------

const DATE_LABELS: Record<keyof CycleWindow, string> = {
  opens_at: 'when applications open',
  closes_at: 'when applications close',
  screening_due_at: 'the screening deadline',
}

/** Normalises an ISO-ish timestamp to a UTC ISO string, or null. */
export function normalizeTimestamp(value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim()) return null
  // Require an explicit date and time; bare dates would silently mean midnight UTC.
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(value.trim())) return null
  const ms = Date.parse(value)
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null
}

/** The other cycle whose application window [opens_at, closes_at) intersects this one. */
export function findOverlappingCycle<T extends CycleSummary>(window: Pick<CycleWindow, 'opens_at' | 'closes_at'>, cycles: T[], ignoreId?: string | null): T | null {
  const opens = Date.parse(window.opens_at)
  const closes = Date.parse(window.closes_at)
  return cycles.find((cycle) => cycle.id !== ignoreId && opens < Date.parse(cycle.closes_at) && Date.parse(cycle.opens_at) < closes) ?? null
}

export function overlapMessage(other: CycleSummary): string {
  return `The application window overlaps ${other.name} (${formatBerlin(other.opens_at)} – ${formatBerlin(other.closes_at)}). Only one semester can take applications at a time.`
}

/**
 * Checks the three dates (all required, opens < closes ≤ screening deadline) and the overlap with
 * other semesters. Returns the first problem, or null.
 */
export function validateCycleWindow(
  window: Partial<Record<keyof CycleWindow, string | null>>,
  cycles: CycleSummary[] = [],
  ignoreId: string | null = null,
): CycleValidationError | null {
  for (const field of ['opens_at', 'closes_at', 'screening_due_at'] as const) {
    if (!window[field] || !Number.isFinite(Date.parse(window[field]!))) {
      return { field, error: 'invalid_payload', message: `Choose ${DATE_LABELS[field]}.` }
    }
  }
  const opens = Date.parse(window.opens_at!)
  const closes = Date.parse(window.closes_at!)
  const screening = Date.parse(window.screening_due_at!)
  if (closes <= opens) return { field: 'closes_at', error: 'invalid_payload', message: 'Applications must close after they open.' }
  if (screening < closes) {
    return { field: 'screening_due_at', error: 'invalid_payload', message: 'The screening deadline cannot be before applications close.' }
  }
  const other = findOverlappingCycle({ opens_at: window.opens_at!, closes_at: window.closes_at! }, cycles, ignoreId)
  if (other) return { field: 'opens_at', error: 'overlap', message: overlapMessage(other) }
  return null
}

export function validateCycleName(name: unknown): CycleValidationError | null {
  if (typeof name !== 'string' || !name.trim()) return { field: 'name', error: 'invalid_payload', message: 'Give the semester a name.' }
  if (name.trim().length > CYCLE_NAME_MAX_LENGTH) {
    return { field: 'name', error: 'invalid_payload', message: `The name can be at most ${CYCLE_NAME_MAX_LENGTH} characters.` }
  }
  return null
}

export function validateCycleId(id: unknown, cycles: Pick<CycleSummary, 'id' | 'name'>[] = []): CycleValidationError | null {
  // Only canonical ids (`wise-2027-28`, `sose-2027`): the name is derived from them.
  if (typeof id !== 'string' || cycleNameForId(id) === null) {
    return { field: 'id', error: 'invalid_payload', message: 'The semester id must look like wise-2027-28 or sose-2027.' }
  }
  const existing = cycles.find((cycle) => cycle.id === id)
  if (existing) return { field: 'id', error: 'conflict', message: `${existing.name} (${id}) already exists. Edit its dates instead.` }
  return null
}
