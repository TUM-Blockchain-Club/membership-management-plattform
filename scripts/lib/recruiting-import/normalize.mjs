// Value normalisation for the Tally export and the board tracker. Pure functions, no I/O.
//
// Every normaliser returns `{ value, changed, warning? }`:
// - `value`   the value stored in the typed column (or null),
// - `changed` true when the stored value differs from the trimmed original, so the caller keeps the
//             original in `answers.<key>_raw`,
// - `warning` a stable warning code when the original could not be mapped cleanly.

export const DEPARTMENTS = [
  'Marketing',
  'Legal & Finance',
  'Industry',
  'IT & Development',
  'Web3 Talents',
  'External Affairs',
  'Research',
]

export const SEMESTER_OPTIONS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11+', 'not_enrolled']

const clean = (value) => (value === null || value === undefined ? '' : String(value).replace(/\s+/g, ' ').trim())

/** Trimmed text or null. Keeps inner line breaks (long answers), only trims the ends. */
export function text(value) {
  if (value === null || value === undefined) return null
  const trimmed = String(value).replace(/\r\n?/g, '\n').trim()
  return trimmed === '' ? null : trimmed
}

/** Yes/No (also true/false, ja/nein, 1/0). Unknown → null. */
export function yesNo(value) {
  if (typeof value === 'boolean') return value
  const lowered = clean(value).toLowerCase()
  if (['yes', 'y', 'true', 'ja', '1', 'x', '✓'].includes(lowered)) return true
  if (['no', 'n', 'false', 'nein', '0'].includes(lowered)) return false
  return null
}

/** Adds https:// to bare links (contract §5), keeps http(s) links, null for empty. */
export function url(value) {
  const trimmed = clean(value)
  if (!trimmed) return { value: null, changed: false }
  if (/^https?:\/\//i.test(trimmed)) return { value: trimmed, changed: false }
  if (/^[^\s/]+\.[^\s]+/.test(trimmed)) return { value: `https://${trimmed}`, changed: false }
  return { value: null, changed: true, warning: 'invalid_url' }
}

export function normalizeEmail(value) {
  return clean(value).toLowerCase()
}

const ORDINAL_WORDS = {
  first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8, ninth: 9, tenth: 10,
  erste: 1, erstes: 1, zweite: 2, zweites: 2, dritte: 3, drittes: 3, vierte: 4, viertes: 4, fünfte: 5, fünftes: 5,
}

/**
 * Semester free text → form option (`1`–`10`, `11+`, `not_enrolled`).
 *
 * - A leading number wins: `3`, `3rd semester`, `8th`, `1st Mastersemester`, `4 – but ...` → that number
 *   (11 or more → `11+`, 0 → `1`).
 * - Ordinal words (`first`, `third`, ...) → that number.
 * - Completed / graduated / finished / N/A / none / not enrolled → `not_enrolled` (the "possibly not a
 *   student" warning picks this up).
 * - Anything else (exchange student, "final", "last", ...) has no matching option: null with warning
 *   `semester_unmapped`; the original stays in `answers.semester_raw`.
 */
export function normalizeSemester(value) {
  const original = clean(value)
  if (!original) return { value: null, changed: false, warning: 'semester_missing' }
  if (SEMESTER_OPTIONS.includes(original)) return { value: original, changed: false }
  const lowered = original.toLowerCase()

  const leading = lowered.match(/^(\d{1,2})(?:\s*(?:st|nd|rd|th|\.)?)?(?![\d.,]\d)/)
  if (leading) {
    const number = Number(leading[1])
    const option = number >= 11 ? '11+' : String(Math.max(number, 1))
    return { value: option, changed: true }
  }
  if (/(not[\s_-]*enrolled|complet|graduat|finished|alumn|^n\s*\/\s*a$|^na$|^none$|^-+$)/.test(lowered)) {
    return { value: 'not_enrolled', changed: true }
  }
  const word = Object.keys(ORDINAL_WORDS).find((key) => new RegExp(`\\b${key}\\b`).test(lowered))
  if (word) return { value: String(ORDINAL_WORDS[word]), changed: true }
  const inner = lowered.match(/\b(\d{1,2})(?:st|nd|rd|th|\.)?\s*(?:semester|sem)\b/)
  if (inner) {
    const number = Number(inner[1])
    return { value: number >= 11 ? '11+' : String(Math.max(number, 1)), changed: true }
  }
  return { value: null, changed: true, warning: 'semester_unmapped' }
}

/**
 * Hours per week → integer 1–40. Decimals are rounded (`hours_rounded`); anything outside 1–40 or not a
 * number becomes null (`hours_out_of_range` / `hours_invalid`).
 */
export function normalizeHours(value) {
  const original = clean(value)
  if (!original) return { value: null, changed: false, warning: 'hours_missing' }
  const number = Number(original.replace(',', '.'))
  if (!Number.isFinite(number)) return { value: null, changed: true, warning: 'hours_invalid' }
  const rounded = Math.round(number)
  if (rounded < 1 || rounded > 40) return { value: null, changed: true, warning: 'hours_out_of_range' }
  if (rounded !== number) return { value: rounded, changed: true, warning: 'hours_rounded' }
  return { value: rounded, changed: String(rounded) !== original }
}

/** University answer → `TUM` / `LMU` / `Other` (+ the other name). */
export function normalizeUniversity(value, otherName) {
  const original = clean(value)
  const other = clean(otherName) || null
  const lowered = original.toLowerCase()
  if (lowered === 'tum' || lowered.includes('technical university of munich') || lowered.includes('technische universität münchen')) {
    return { value: 'TUM', other: null, changed: original !== 'TUM' }
  }
  if (lowered === 'lmu' || lowered.includes('ludwig')) return { value: 'LMU', other: null, changed: original !== 'LMU' }
  if (lowered === 'other') return { value: 'Other', other, changed: false, warning: other ? undefined : 'university_other_missing' }
  if (!original) return { value: null, other: null, changed: false, warning: 'university_missing' }
  return { value: 'Other', other: other ?? original, changed: true }
}

/** Degree answer (`Bachelors`, `Masters`, `PhD`, `Other`) → form option (+ the other text). */
export function normalizeDegree(value, otherText) {
  const original = clean(value)
  const other = clean(otherText) || null
  const lowered = original.toLowerCase()
  // Tally's option labels ("Bachelors", "Masters", "PhD") map 1:1 and are not "changed".
  const changed = !['bachelor', 'bachelors', "bachelor's", 'master', 'masters', "master's", 'phd'].includes(lowered.replace(/[’]/g, "'"))
  if (/^bachelor/.test(lowered) || lowered === 'bsc' || lowered === 'b.sc.') return { value: 'Bachelor', other: null, changed }
  if (/^master/.test(lowered) || lowered === 'msc' || lowered === 'm.sc.') return { value: 'Master', other: null, changed }
  if (/^(phd|ph\.d\.?|doctor|doktor)/.test(lowered)) return { value: 'PhD', other: null, changed }
  if (lowered === 'other') return { value: 'Other', other, changed: false, warning: other ? undefined : 'degree_other_missing' }
  if (!original) return { value: null, other: null, changed: false, warning: 'degree_missing' }
  return { value: 'Other', other: other ?? original, changed: true }
}

/** Department rating → integer 0–5, else null with `rating_invalid`. */
export function normalizeRating(value) {
  const original = clean(value)
  if (!original) return { value: null, warning: 'rating_missing' }
  const number = Number(original)
  if (!Number.isInteger(number) || number < 0 || number > 5) return { value: null, warning: 'rating_invalid' }
  return { value: number }
}

/** Exact department name (case-insensitive), else null. */
export function normalizeDepartment(value) {
  const lowered = clean(value).toLowerCase()
  if (!lowered) return null
  return DEPARTMENTS.find((department) => department.toLowerCase() === lowered) ?? null
}

/** Member-side spelling used for `final_department` (lib/recruiting/constants.ts RECRUITING_FINAL_DEPARTMENTS). */
export const FINAL_DEPARTMENTS = DEPARTMENTS.map((department) => (department === 'External Affairs' ? 'External Relations' : department))

/** A tracker department in either spelling → member-side spelling, or null. */
export function normalizeFinalDepartment(value) {
  const lowered = clean(value).toLowerCase()
  if (!lowered) return null
  const index = DEPARTMENTS.findIndex((department) => department.toLowerCase() === lowered)
  if (index >= 0) return FINAL_DEPARTMENTS[index]
  return FINAL_DEPARTMENTS.find((department) => department.toLowerCase() === lowered) ?? null
}

// --- Time zones -----------------------------------------------------------------------------------

const offsetFormatters = new Map()

/** Offset of `timeZone` from UTC in milliseconds at the given instant. */
export function timeZoneOffsetMs(instantMs, timeZone) {
  if (timeZone === 'UTC') return 0
  let formatter = offsetFormatters.get(timeZone)
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
    })
    offsetFormatters.set(timeZone, formatter)
  }
  const parts = Object.fromEntries(formatter.formatToParts(new Date(instantMs)).map((part) => [part.type, part.value]))
  const asUtc = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute), Number(parts.second))
  return asUtc - Math.floor(instantMs / 1000) * 1000
}

/** Wall-clock time in `timeZone` → ISO instant (UTC). */
export function zonedTimeToIso({ year, month, day, hour = 0, minute = 0, second = 0 }, timeZone) {
  const guess = Date.UTC(year, month - 1, day, hour, minute, second)
  let result = guess - timeZoneOffsetMs(guess, timeZone)
  // Second pass for instants close to a DST switch.
  result = guess - timeZoneOffsetMs(result, timeZone)
  return new Date(result).toISOString()
}

/** `YYYY-MM-DD HH:MM[:SS]` (Tally) or `YYYY-MM-DDTHH:MM[:SS]` in `timeZone` → ISO instant, else null. */
export function parseLocalDateTime(value, timeZone) {
  const match = clean(value).match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/)
  if (!match) return null
  const [, year, month, day, hour, minute, second = '0'] = match.map((part) => part)
  return zonedTimeToIso({ year: +year, month: +month, day: +day, hour: +hour, minute: +minute, second: +second }, timeZone)
}

/** Parses an ISO instant with offset (`--opens-at` etc.) or a local date-time in Europe/Berlin. */
export function parseCliInstant(value, timeZone = 'Europe/Berlin') {
  const trimmed = clean(value)
  if (/(?:Z|[+-]\d{2}:?\d{2})$/i.test(trimmed)) {
    const date = new Date(trimmed)
    return Number.isNaN(date.getTime()) ? null : date.toISOString()
  }
  const dateOnly = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})$/)
  if (dateOnly) return zonedTimeToIso({ year: +dateOnly[1], month: +dateOnly[2], day: +dateOnly[3] }, timeZone)
  return parseLocalDateTime(trimmed, timeZone)
}

/** Calendar date (`YYYY-MM-DD`) of an instant in `timeZone`. */
export function localDate(iso, timeZone) {
  const instant = new Date(iso).getTime()
  return new Date(instant + timeZoneOffsetMs(instant, timeZone)).toISOString().slice(0, 10)
}
