// Builds the import plan (everything that will be written) from the parsed Tally export, tracker and
// owner mapping. Pure: no file or database access, so tests can call it directly.
import { parseCsvTable } from './csv.mjs'
import { localDate, zonedTimeToIso } from './normalize.mjs'
import { mapTallyRecord, resolveTallyColumns } from './tally.mjs'
import { mapTrackerEntry } from './tracker.mjs'

const DAY_MS = 86_400_000

export const WISE_2026_27_DEFAULTS = {
  // Website doc "application-cycle-update": deadline Sunday 15 November 2026, 23:59 CET.
  closesAt: zonedTimeToIso({ year: 2026, month: 11, day: 15, hour: 23, minute: 59 }, 'Europe/Berlin'),
}

/**
 * Cycle dates. Defaults: `closes_at` from `defaults.closesAt`; `opens_at` = 00:00 Europe/Berlin on the
 * day before the earliest submission; `screening_due_at` = `closes_at` + 14 days.
 */
export function resolveCycleDates({ opensAt, closesAt, screeningDueAt }, submittedAts, defaults = WISE_2026_27_DEFAULTS) {
  const earliest = submittedAts.filter(Boolean).sort()[0] ?? null
  let opens = opensAt ?? null
  if (!opens && earliest) {
    const [year, month, day] = localDate(new Date(new Date(earliest).getTime() - DAY_MS).toISOString(), 'Europe/Berlin').split('-').map(Number)
    opens = zonedTimeToIso({ year, month, day }, 'Europe/Berlin')
  }
  const closes = closesAt ?? defaults.closesAt ?? null
  const due = screeningDueAt ?? (closes ? new Date(new Date(closes).getTime() + 14 * DAY_MS).toISOString() : null)
  if (!opens || !closes || !due) throw new Error('Cycle dates could not be determined; pass --opens-at, --closes-at and --screening-due-at')
  if (!(opens < closes && closes <= due)) throw new Error('Cycle dates must satisfy opens_at < closes_at <= screening_due_at')
  return { opens_at: opens, closes_at: closes, screening_due_at: due, defaulted: { opens_at: !opensAt, closes_at: !closesAt, screening_due_at: !screeningDueAt } }
}

/**
 * @param {object} input
 * @param {string} input.csvText   Tally CSV export
 * @param {{ entries: Map<string, object>, duplicates?: string[] } | null} input.tracker  from readTrackerXlsx
 * @param {Map<string, number>} input.owners  from parseOwnerMapping
 * @param {object} input.cycle  `{ id, name, opensAt?, closesAt?, screeningDueAt? }`
 * @param {string} [input.csvTimeZone]  time zone of "Submitted at" (Tally exports UTC)
 * @param {number|null} [input.actor]
 */
export function buildImportPlan({ csvText, tracker, owners, cycle, csvTimeZone = 'UTC', actor = null, cycleDefaults }) {
  const { headers, records } = parseCsvTable(csvText)
  const { positions, missing } = resolveTallyColumns(headers)
  const warnings = []
  const warn = (code, ref = null) => warnings.push({ code, ref })
  for (const key of missing) warn(`csv_column_missing:${key}`)

  const applications = []
  const seenEmails = new Map()
  const seenIds = new Set()
  for (const record of records) {
    const mapped = mapTallyRecord(record, positions, { timeZone: csvTimeZone })
    const ref = mapped.submissionId
    for (const code of mapped.warnings) warn(code, ref)
    if (!ref) {
      warn('submission_id_missing')
      continue
    }
    if (seenIds.has(ref)) {
      warn('duplicate_submission_id', ref)
      continue
    }
    seenIds.add(ref)
    if (!mapped.columns.full_name || mapped.warnings.includes('email_invalid') || !mapped.submittedAt) {
      warn('row_skipped_invalid', ref)
      continue
    }
    if (seenEmails.has(mapped.emailNormalized)) {
      warn('duplicate_email_skipped', ref)
      continue
    }
    seenEmails.set(mapped.emailNormalized, ref)

    const entry = tracker?.entries.get(ref) ?? null
    let trackerState = null
    if (tracker && !entry) warn('tracker_row_missing', ref)
    if (entry) {
      trackerState = mapTrackerEntry(entry, owners, { submittedAt: mapped.submittedAt })
      for (const code of trackerState.warnings) warn(code, ref)
    }

    applications.push({
      ref,
      email_normalized: mapped.emailNormalized,
      columns: mapped.columns,
      answers: mapped.answers,
      department_ratings: mapped.departmentRatings,
      has_cv_link: mapped.hasCvLink,
      pipeline: trackerState?.pipeline ?? {
        stage: 'applied', outcome: null, outcome_at: null, final_department: null,
        owner_member_id: null, co_interviewer_member_ids: [], interview_at: null, last_outbound_at: null,
      },
      tracker_event: trackerState ? trackerState.eventPayload : null,
      notes: trackerState?.notes ?? [],
      tracker_stage: trackerState?.trackerStage ?? null,
      tracker_decision: trackerState?.trackerDecision ?? null,
    })
  }

  if (tracker) {
    for (const tallyId of tracker.entries.keys()) {
      if (!seenIds.has(tallyId)) warn('tracker_row_without_submission', tallyId)
    }
    for (const tallyId of tracker.duplicates ?? []) warn('tracker_duplicate_tally_id', tallyId)
  }
  if (actor === null && applications.some((application) => application.notes.length > 0)) warn('notes_without_actor')

  const dates = resolveCycleDates(cycle, applications.map((application) => application.columns.submitted_at), cycleDefaults)
  return {
    cycle: { id: cycle.id, name: cycle.name, opens_at: dates.opens_at, closes_at: dates.closes_at, screening_due_at: dates.screening_due_at },
    datesDefaulted: dates.defaulted,
    actor,
    applications,
    csvRows: records.length,
    warnings,
  }
}
