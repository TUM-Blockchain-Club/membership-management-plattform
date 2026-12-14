// Reads the board's Google Sheets tracker (exported as .xlsx) and maps its state onto the new
// pipeline (plan 5.2). Computed columns (Stage, Duplicate check, Top interest) are formulas in the
// sheet; we read their cached results, never re-evaluate them.
import ExcelJS from 'exceljs'
import { normalizeDepartment, normalizeFinalDepartment, yesNo, zonedTimeToIso } from './normalize.mjs'

export const TRACKER_SHEET = 'Applicants'

/** Tracker headers we use, by internal key. Matching ignores case and surrounding whitespace. */
export const TRACKER_COLUMNS = {
  tally_id: 'Tally ID',
  stage: 'Stage',
  interview_owner: 'Interview owner',
  department_interviewed_for: 'Department interviewed for',
  contacted_by: 'Contacted by',
  contacted_on: 'Contacted on',
  interview_date: 'Interview date',
  interview_done: 'Interview done',
  most_likely_department: 'Most likely department',
  decision: 'Decision',
  final_department: 'Final department',
  decision_sent: 'Decision sent',
  notes: 'Notes',
}

export const TRACKER_STAGES = ['New', 'Assigned', 'Contacted', 'Interview scheduled', 'Interviewed', 'Accepted', 'Rejected', 'Withdrawn', 'Waitlist']
export const TRACKER_DECISIONS = ['Pending', 'Accepted', 'Waitlist', 'Rejected', 'Withdrawn']

/** Cell value → plain JS value: formula results, rich text, hyperlinks and dates unwrapped. */
export function cellValue(value) {
  if (value === null || value === undefined) return null
  if (value instanceof Date) return value
  if (typeof value !== 'object') return value
  if ('result' in value || 'formula' in value || 'sharedFormula' in value) {
    return value.result === undefined ? null : cellValue(value.result)
  }
  if ('error' in value) return null
  if (Array.isArray(value.richText)) return value.richText.map((part) => part.text).join('')
  if ('text' in value) return cellValue(value.text)
  return null
}

/** Header text of a cell; array formulas such as `{"Stage"; MAP(...)}` carry the header inside the formula. */
function headerText(cell) {
  const plain = cellValue(cell.value)
  if (typeof plain === 'string' && plain.trim()) return plain.trim()
  const formula = cell.value && typeof cell.value === 'object' ? cell.value.formula ?? '' : ''
  const match = String(formula).match(/^\s*\{\s*"([^"]+)"\s*;/) ?? String(formula).match(/\{\s*""([^"]+)""\s*;/)
  return match ? match[1].trim() : ''
}

function clean(value) {
  if (value === null || value === undefined) return null
  const string = String(value).replace(/\s+/g, ' ').trim()
  return string === '' ? null : string
}

/**
 * A tracker date cell → `{ date: 'YYYY-MM-DD', time: 'HH:MM' | null }`. Sheets exports dates as naive
 * local times (ExcelJS returns them as UTC Date objects); text dates `DD.MM.YYYY` and `YYYY-MM-DD`
 * are accepted too.
 */
export function trackerDate(value) {
  if (value === null || value === undefined || value === '') return null
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    const iso = value.toISOString()
    const time = iso.slice(11, 16)
    return { date: iso.slice(0, 10), time: time === '00:00' ? null : time }
  }
  if (typeof value === 'number' && value > 20000 && value < 80000) {
    // Excel serial date (days since 1899-12-30).
    return trackerDate(new Date(Math.round((value - 25569) * 86400) * 1000))
  }
  const string = String(value).trim()
  let match = string.match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2}))?/)
  if (match) return { date: `${match[1]}-${match[2]}-${match[3]}`, time: match[4] ? `${match[4]}:${match[5]}` : null }
  match = string.match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})(?:,?\s+(\d{1,2}):(\d{2}))?$/)
  if (match) {
    const pad = (part) => part.padStart(2, '0')
    return { date: `${match[3]}-${pad(match[2])}-${pad(match[1])}`, time: match[4] ? `${pad(match[4])}:${match[5]}` : null }
  }
  return { invalid: true }
}

/**
 * Tracker date → instant. Date-only values are placed at 12:00 Europe/Berlin so they show the same
 * calendar day in every time zone; values with a time use that wall-clock time in Europe/Berlin.
 */
export function trackerDateToIso(parsed, timeZone = 'Europe/Berlin') {
  if (!parsed || parsed.invalid) return null
  const [year, month, day] = parsed.date.split('-').map(Number)
  const [hour, minute] = parsed.time ? parsed.time.split(':').map(Number) : [12, 0]
  return zonedTimeToIso({ year, month, day, hour, minute }, timeZone)
}

/** Reads the Applicants sheet. Returns `{ entries: Map<tallyId, entry>, rows, missingColumns }`. */
export async function readTrackerXlsx(path) {
  const workbook = new ExcelJS.Workbook()
  await workbook.xlsx.readFile(path)
  const sheet = workbook.getWorksheet(TRACKER_SHEET)
  if (!sheet) throw new Error(`Tracker has no "${TRACKER_SHEET}" sheet`)

  const positions = {}
  sheet.getRow(1).eachCell({ includeEmpty: false }, (cell, column) => {
    const header = headerText(cell).toLowerCase()
    for (const [key, label] of Object.entries(TRACKER_COLUMNS)) {
      if (positions[key] === undefined && header === label.toLowerCase()) positions[key] = column
    }
  })
  if (positions.tally_id === undefined) throw new Error('Tracker sheet has no "Tally ID" column')
  const missingColumns = Object.keys(TRACKER_COLUMNS).filter((key) => positions[key] === undefined)

  const entries = new Map()
  const duplicates = []
  let rows = 0
  for (let rowNumber = 2; rowNumber <= sheet.rowCount; rowNumber += 1) {
    const row = sheet.getRow(rowNumber)
    const read = (key) => (positions[key] === undefined ? null : cellValue(row.getCell(positions[key]).value))
    const tallyId = clean(read('tally_id'))
    if (!tallyId) continue
    rows += 1
    const entry = {
      tallyId,
      stage: clean(read('stage')),
      interviewOwner: clean(read('interview_owner')),
      departmentInterviewedFor: clean(read('department_interviewed_for')),
      contactedBy: clean(read('contacted_by')),
      contactedOn: trackerDate(read('contacted_on')),
      interviewDate: trackerDate(read('interview_date')),
      interviewDone: yesNo(read('interview_done')) === true,
      mostLikelyDepartment: clean(read('most_likely_department')),
      decision: clean(read('decision')),
      finalDepartment: clean(read('final_department')),
      decisionSent: yesNo(read('decision_sent')) === true,
      notes: read('notes') === null ? null : String(read('notes')).replace(/\r\n?/g, '\n').trim() || null,
    }
    if (entries.has(tallyId)) duplicates.push(tallyId)
    else entries.set(tallyId, entry)
  }
  return { entries, rows, duplicates, missingColumns }
}

// --- Owners ---------------------------------------------------------------------------------------

/** Validates the `{ "Name": memberId }` mapping. Keys are matched case-insensitively. */
export function parseOwnerMapping(json) {
  if (!json || typeof json !== 'object' || Array.isArray(json)) throw new Error('Owner mapping must be a JSON object { "Name": memberId }')
  const map = new Map()
  for (const [name, id] of Object.entries(json)) {
    if (name.startsWith('$') || name.startsWith('_')) continue // comments such as "_comment"
    if (!Number.isInteger(id) || id <= 0) throw new Error(`Owner mapping: member id for one entry is not a positive integer`)
    map.set(name.trim().toLowerCase(), id)
  }
  return map
}

/**
 * "A" or "A/B" (also "A & B", "A, B", "A + B") → `{ owner, coInterviewers, unknown }`. The first known
 * name becomes the owner, the others co-interviewers. Unknown names are returned for warnings.
 */
export function resolveOwners(value, owners) {
  const names = String(value ?? '')
    .split(/\s*(?:\/|&|,|\+|\band\b|\bund\b)\s*/i)
    .map((name) => name.trim())
    .filter(Boolean)
  const ids = []
  const unknown = []
  for (const name of names) {
    const id = owners.get(name.toLowerCase())
    if (id === undefined) unknown.push(name)
    else if (!ids.includes(id)) ids.push(id)
  }
  const ownerIsFirst = names.length > 0 && owners.has(names[0].toLowerCase())
  return {
    owner: ownerIsFirst ? ids[0] : null,
    coInterviewers: ownerIsFirst ? ids.slice(1) : ids,
    unknown,
    names,
  }
}

// --- Pipeline mapping -----------------------------------------------------------------------------

const STAGE_RANK = { applied: 0, invited: 1, scheduled: 2, interviewed: 3 }
const maxStage = (...stages) => stages.filter(Boolean).reduce((best, stage) => (STAGE_RANK[stage] > STAGE_RANK[best] ? stage : best), 'applied')

/**
 * Tracker entry → pipeline fields, event payload, notes and warnings.
 *
 * Stage: New/Assigned → applied, Contacted → invited, Interview scheduled → scheduled, Interviewed →
 * interviewed. For Accepted/Rejected/Withdrawn/Waitlist rows the sheet's Stage shows the decision, so
 * the stage is derived from the fields: interview done → interviewed, interview date → scheduled,
 * contacted on/by → invited, else applied. "Interview done" always means at least interviewed.
 *
 * Outcome: Decision Accepted/Rejected/Withdrawn → that outcome; Waitlist, Pending and blank → active.
 */
export function mapTrackerEntry(entry, owners, { submittedAt } = {}) {
  const warnings = []
  const stageValue = entry.stage ?? ''
  const knownStage = TRACKER_STAGES.find((stage) => stage.toLowerCase() === stageValue.toLowerCase()) ?? null
  if (stageValue && !knownStage) warnings.push('tracker_stage_unknown')

  const contactedOnIso = entry.contactedOn?.invalid ? null : trackerDateToIso(entry.contactedOn)
  if (entry.contactedOn?.invalid) warnings.push('tracker_contacted_on_invalid')
  const interviewIso = entry.interviewDate?.invalid ? null : trackerDateToIso(entry.interviewDate)
  if (entry.interviewDate?.invalid) warnings.push('tracker_interview_date_invalid')

  const fromSheet = {
    New: 'applied', Assigned: 'applied', Contacted: 'invited', 'Interview scheduled': 'scheduled', Interviewed: 'interviewed',
  }[knownStage]
  const derived = entry.interviewDone ? 'interviewed'
    : interviewIso ? 'scheduled'
      : contactedOnIso || entry.contactedBy ? 'invited'
        : 'applied'
  const stage = fromSheet
    ? maxStage(fromSheet, entry.interviewDone ? 'interviewed' : null)
    : derived

  const decisionValue = entry.decision ?? ''
  const decision = TRACKER_DECISIONS.find((value) => value.toLowerCase() === decisionValue.toLowerCase()) ?? null
  if (decisionValue && !decision) warnings.push('tracker_decision_unknown')
  const outcome = { Accepted: 'accepted', Rejected: 'rejected', Withdrawn: 'withdrawn' }[decision] ?? null
  if (decision === 'Waitlist' || knownStage === 'Waitlist') warnings.push('tracker_waitlist_kept_active')

  let finalDepartment = null
  if (entry.finalDepartment) {
    finalDepartment = normalizeFinalDepartment(entry.finalDepartment)
    if (!finalDepartment) warnings.push('tracker_final_department_unknown')
  }
  if (outcome !== 'accepted' && finalDepartment) {
    warnings.push('tracker_final_department_without_acceptance')
    finalDepartment = null
  }
  if (outcome === 'accepted' && !finalDepartment) warnings.push('tracker_accepted_without_final_department')

  const ownerResult = resolveOwners(entry.interviewOwner, owners)
  if (ownerResult.unknown.length > 0) warnings.push('owner_name_unknown')
  if (entry.interviewOwner && ownerResult.owner === null && ownerResult.unknown.length === 0) warnings.push('owner_name_unknown')
  const contactedBy = resolveOwners(entry.contactedBy, owners)
  if (contactedBy.unknown.length > 0) warnings.push('contacted_by_name_unknown')

  // Decisions have no date in the tracker: use the latest known tracker date (deterministic, so
  // re-running the import does not change it).
  const outcomeAt = outcome ? [submittedAt, contactedOnIso, interviewIso].filter(Boolean).sort().at(-1) ?? null : null

  const eventPayload = {
    source: 'tracker',
    tracker_stage: knownStage ?? entry.stage ?? null,
    decision: decision ?? entry.decision ?? null,
    decision_sent: entry.decisionSent,
    interview_owner: entry.interviewOwner ?? null,
    contacted_by: entry.contactedBy ?? null,
    contacted_by_member_ids: contactedBy.owner ? [contactedBy.owner, ...contactedBy.coInterviewers] : contactedBy.coInterviewers,
    contacted_on: entry.contactedOn && !entry.contactedOn.invalid ? entry.contactedOn.date : null,
    interview_date: entry.interviewDate && !entry.interviewDate.invalid ? entry.interviewDate.date : null,
    interview_done: entry.interviewDone,
    department_interviewed_for: normalizeDepartment(entry.departmentInterviewedFor) ?? entry.departmentInterviewedFor ?? null,
    most_likely_department: normalizeDepartment(entry.mostLikelyDepartment) ?? entry.mostLikelyDepartment ?? null,
    final_department: entry.finalDepartment ?? null,
  }

  return {
    pipeline: {
      stage,
      outcome,
      outcome_at: outcomeAt,
      final_department: outcome === 'accepted' ? finalDepartment : null,
      owner_member_id: ownerResult.owner,
      co_interviewer_member_ids: ownerResult.coInterviewers,
      interview_at: interviewIso,
      last_outbound_at: contactedOnIso,
    },
    eventPayload,
    notes: entry.notes ? [entry.notes.slice(0, 5000)] : [],
    warnings: entry.notes && entry.notes.length > 5000 ? [...warnings, 'note_truncated'] : warnings,
    trackerStage: knownStage,
    trackerDecision: decision,
  }
}
