// Shared recruiting constants. Pure values only; safe to import from client and server code.
// The SQL in `supabase/recruiting.sql` repeats several of these lists; tests keep them in sync.

/** Departments in the order the application form shows them. Exact strings. */
export const RECRUITING_DEPARTMENTS = [
  'Marketing',
  'Legal & Finance',
  'Industry',
  'IT & Development',
  'Web3 Talents',
  'External Relations',
  'Research',
] as const
export type RecruitingDepartment = (typeof RECRUITING_DEPARTMENTS)[number]

/** Legacy department names mapped to their canonical `RecruitingDepartment`. */
export const DEPARTMENT_ALIASES: Record<string, RecruitingDepartment> = {
  'External Affairs': 'External Relations',
}

/** Trims a department name and maps known legacy aliases to the canonical spelling. */
export function normalizeDepartmentName(raw: string | null | undefined): string | null {
  if (raw === null || raw === undefined) return null
  const trimmed = raw.trim()
  if (!trimmed) return null
  if (Object.prototype.hasOwnProperty.call(DEPARTMENT_ALIASES, trimmed)) {
    return DEPARTMENT_ALIASES[trimmed]
  }
  return trimmed
}

/**
 * Copies a department ratings map, migrating any legacy alias key (e.g. `External Affairs`) to
 * its canonical key (`External Relations`) while preserving all other keys. If both canonical and
 * alias keys are present, keeps a non-zero canonical rating, or uses `Math.max` when canonical is
 * 0 and the alias is > 0.
 */
export function normalizeDepartmentRatings(
  ratings: Record<string, number> | null | undefined,
): Record<string, number> {
  if (!ratings) return {}
  const out: Record<string, number> = {}
  for (const [key, value] of Object.entries(ratings)) {
    if (!Object.prototype.hasOwnProperty.call(DEPARTMENT_ALIASES, key)) {
      out[key] = value
    }
  }
  for (const [key, value] of Object.entries(ratings)) {
    if (!Object.prototype.hasOwnProperty.call(DEPARTMENT_ALIASES, key)) continue
    const canonical = DEPARTMENT_ALIASES[key]
    if (!(canonical in out)) {
      out[canonical] = value
    } else if (out[canonical] === 0 && value > 0) {
      out[canonical] = Math.max(out[canonical], value)
    }
  }
  return out
}

/**
 * Returns all canonical departments tied for the highest rating (> 0), in `RECRUITING_DEPARTMENTS`
 * order, or `[]` when no department has a positive rating.
 */
export function topDepartments(
  ratings: Record<string, number> | null | undefined,
): RecruitingDepartment[] {
  const normalized = normalizeDepartmentRatings(ratings)
  let best = 0
  for (const department of RECRUITING_DEPARTMENTS) {
    const score = normalized[department]
    if (typeof score === 'number' && Number.isFinite(score) && score > best) {
      best = score
    }
  }
  if (best <= 0) return []
  return RECRUITING_DEPARTMENTS.filter((department) => normalized[department] === best)
}

function parseHttpHostname(url: string): string | null {
  const trimmed = url.trim()
  if (!trimmed) return null
  const hasScheme = /^[a-z][a-z0-9+.-]*:/i.test(trimmed)
  if (hasScheme && !/^https?:\/\//i.test(trimmed)) return null
  const candidate = hasScheme ? trimmed : `https://${trimmed}`
  try {
    const parsed = new URL(candidate)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
    const host = parsed.hostname.toLowerCase()
    if (!host || !host.includes('.')) return null
    return host
  } catch {
    return null
  }
}

export function formatExternalLinkLabel(
  url: string,
  expectedHost: 'linkedin.com' | 'github.com',
  defaultLabel: string,
): { label: string; host: string | null; isExpectedHost: boolean } {
  const rawHost = parseHttpHostname(url)
  const displayHost = rawHost ? rawHost.replace(/^www\./, '') : null
  const isExpectedHost =
    rawHost !== null && (rawHost === expectedHost || rawHost.endsWith(`.${expectedHost}`))
  return {
    label: isExpectedHost ? defaultLabel : (displayHost ?? defaultLabel),
    host: displayHost,
    isExpectedHost,
  }
}

export function isExpectedUrlHost(
  url: string,
  expectedHost: 'linkedin.com' | 'github.com',
): boolean {
  return formatExternalLinkLabel(url, expectedHost, expectedHost).isExpectedHost
}

const BERLIN_DATE_FORMATTER = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin' })

function berlinDayEpochMs(date: Date): number {
  const parts = BERLIN_DATE_FORMATTER.format(date).split('-')
  return Date.UTC(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]))
}

const MS_PER_DAY = 24 * 60 * 60 * 1000

/** Formats a recruiting deadline relative to `now` using Europe/Berlin calendar days. */
export function formatRecruitingDeadline(
  dueAt: string,
  now: Date = new Date(),
): { relative: string; isPast: boolean; days: number } {
  const dueMs = Date.parse(dueAt)
  const diffMs = dueMs - now.getTime()
  const isPast = diffMs < 0
  const days = Math.round((berlinDayEpochMs(new Date(dueMs)) - berlinDayEpochMs(now)) / MS_PER_DAY)

  let relative: string
  if (isPast) {
    if (days === 0) relative = 'earlier today'
    else if (days === -1) relative = '1 day ago'
    else relative = `${Math.abs(days)} days ago`
  } else {
    if (days === 0) relative = 'today'
    else if (days === 1) relative = 'tomorrow'
    else relative = `in ${days} days`
  }

  return { relative, isPast, days }
}

/** Cycle ids are slugs such as `wise-2026-27` or `sose-2027`. */
export const RECRUITING_CYCLE_ID_PATTERN = /^(wise|sose)-[0-9]{4}(-[0-9]{2})?$/

export const RECRUITING_STAGES = ['applied', 'invited', 'scheduled', 'interviewed'] as const
export type RecruitingStage = (typeof RECRUITING_STAGES)[number]

export const RECRUITING_OUTCOMES = ['accepted', 'rejected', 'withdrawn'] as const
export type RecruitingOutcome = (typeof RECRUITING_OUTCOMES)[number]

export const RECRUITING_SOURCES = ['website', 'manual', 'import'] as const
export type RecruitingSource = (typeof RECRUITING_SOURCES)[number]

export const RECRUITING_CV_STATUSES = ['pending_check', 'ok', 'invalid', 'missing'] as const
export type RecruitingCvStatus = (typeof RECRUITING_CV_STATUSES)[number]

export const RECRUITING_CYCLE_PHASES = ['upcoming', 'open', 'screening', 'closed'] as const
export type RecruitingCyclePhase = (typeof RECRUITING_CYCLE_PHASES)[number]

export const RECRUITING_TEMPLATE_KEYS = [
  'application_received',
  'interview_invite',
  'interview_invite_follow_up',
  'acceptance',
  'acceptance_follow_up',
  'rejection',
  'withdrawal_confirmed',
] as const
export type RecruitingTemplateKey = (typeof RECRUITING_TEMPLATE_KEYS)[number]

export const RECRUITING_MESSAGE_STATES = ['queued', 'sending', 'sent', 'failed', 'received'] as const
export type RecruitingMessageState = (typeof RECRUITING_MESSAGE_STATES)[number]

export const RECRUITING_RECOMMENDATIONS = ['strong_no', 'no', 'yes', 'strong_yes'] as const
export type RecruitingRecommendation = (typeof RECRUITING_RECOMMENDATIONS)[number]

export const RECRUITING_CAPABILITIES = ['access', 'edit_templates', 'manage_cycles'] as const
export type RecruitingCapability = (typeof RECRUITING_CAPABILITIES)[number]

/** Every application needs this many submitted reviews (plan section 9). */
export const RECRUITING_REQUIRED_REVIEWS = 2

export const RECRUITING_LIMITS = {
  /** CV upload size in bytes (also the storage bucket limit). */
  cvMaxBytes: 5 * 1024 * 1024,
  cvMimeType: 'application/pdf',
  cvBucket: 'recruiting-cvs',
  /** Website uploads land here before the cv-check job moves them. */
  cvIncomingFolder: 'incoming',
  bookingUrlMaxLength: 500,
  noteMaxLength: 5000,
  reviewCommentMaxLength: 2000,
  rejectionReasonMaxLength: 2000,
  templateSubjectMaxLength: 200,
  templateBodyMaxLength: 20000,
  savedViewNameMaxLength: 60,
  /** Submission throttle: at most this many attempts per fingerprint per window. */
  submissionAttemptsPerWindow: 5,
  submissionWindowMinutes: 10,
  /** Outbox: after this many attempts a message is marked failed. */
  messageMaxAttempts: 8,
} as const

/** Follow-up rules (plan 10.4): after 4 and 8 days, then unresponsive 4 days after the second. */
export const RECRUITING_FOLLOW_UP_DAYS = 4
export const RECRUITING_MAX_FOLLOW_UPS = 2

/** Days-waiting tone thresholds (plan 8.5). */
export const RECRUITING_WAITING_AMBER_DAYS = 3
export const RECRUITING_WAITING_RED_DAYS = 7

export const RECRUITING_STORAGE_BUCKET = RECRUITING_LIMITS.cvBucket

/** Partition table name for a cycle id, as created by the database. */
export function recruitingPartitionName(cycleId: string): string {
  return `recruiting_applications_${cycleId.replace(/-/g, '_')}`
}

export function isRecruitingCycleId(value: unknown): value is string {
  return typeof value === 'string' && RECRUITING_CYCLE_ID_PATTERN.test(value)
}
