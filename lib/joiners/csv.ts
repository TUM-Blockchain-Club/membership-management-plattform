import {
  MEMBER_DEGREES,
  MERCH_SIZES,
  SELF_SELECTABLE_DEPARTMENTS,
} from '@/lib/memberOptions'
import type { JoinerSocials, ParsedJoinerRow } from './types'

export const MAX_JOINER_CSV_BYTES = 1_048_576
export const MAX_JOINER_CSV_ROWS = 100

const REQUIRED_COLUMNS = [
  'Submission ID',
  'Submitted at',
  'First name',
  'Last name',
  'Private email',
  'University email',
  'Department',
  'Phone',
  'University',
  'Degree',
  'Merch size',
] as const

const SOCIAL_COLUMN_MAP: Record<string, keyof JoinerSocials> = {
  linkedin: 'linkedin',
  github: 'github',
  telegram: 'telegram',
  discord: 'discord',
  instagram: 'instagram',
  x: 'twitter',
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

function utf8ByteLength(value: string): number {
  if (typeof Buffer !== 'undefined') {
    return Buffer.byteLength(value, 'utf8')
  }
  return new TextEncoder().encode(value).length
}

function parseRfc4180Csv(input: string): { ok: true; records: string[][] } | { ok: false; error: string } {
  const records: string[][] = []
  let currentRow: string[] = []
  let currentField = ''
  let inQuotes = false
  let fieldStartedQuoted = false

  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i]

    if (inQuotes) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          currentField += '"'
          i += 1
        } else {
          inQuotes = false
        }
      } else {
        currentField += ch
      }
      continue
    }

    if (ch === '"' && currentField === '' && !fieldStartedQuoted) {
      inQuotes = true
      fieldStartedQuoted = true
    } else if (ch === ',') {
      currentRow.push(currentField)
      currentField = ''
      fieldStartedQuoted = false
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && input[i + 1] === '\n') {
        i += 1
      }
      currentRow.push(currentField)
      if (!(currentRow.length === 1 && currentRow[0] === '')) {
        records.push(currentRow)
      }
      currentRow = []
      currentField = ''
      fieldStartedQuoted = false
    } else {
      currentField += ch
    }
  }

  if (inQuotes) {
    return { ok: false, error: 'CSV file is malformed: unclosed quoted value.' }
  }

  if (currentField !== '' || currentRow.length > 0) {
    currentRow.push(currentField)
    if (!(currentRow.length === 1 && currentRow[0] === '')) {
      records.push(currentRow)
    }
  }

  return { ok: true, records }
}

function findCanonicalOption(value: string, options: readonly string[]): string | null {
  const normalized = value.trim().toLowerCase()
  if (!normalized) return null
  return options.find((opt) => opt.toLowerCase() === normalized) ?? null
}

function parseSubmittedTimestamp(raw: string): number {
  const trimmed = raw.trim()
  if (!trimmed) return Number.NaN
  // Normalize "YYYY-MM-DD HH:MM:SS" to ISO-like format for consistent parsing.
  const isoCandidate = /^\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}/.test(trimmed)
    ? trimmed.replace(/\s+/, 'T')
    : trimmed
  return Date.parse(isoCandidate)
}

function markDuplicateRows(rows: ParsedJoinerRow[]): void {
  const parent = rows.map((_, idx) => idx)

  const find = (idx: number): number => {
    let cur = idx
    while (parent[cur] !== cur) {
      parent[cur] = parent[parent[cur]]
      cur = parent[cur]
    }
    return cur
  }

  const union = (a: number, b: number): void => {
    const rootA = find(a)
    const rootB = find(b)
    if (rootA !== rootB) {
      parent[rootB] = rootA
    }
  }

  const seenByKey = new Map<string, number>()
  const linkKey = (key: string, rowIdx: number) => {
    const existing = seenByKey.get(key)
    if (existing !== undefined) {
      union(existing, rowIdx)
    } else {
      seenByKey.set(key, rowIdx)
    }
  }

  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i]
    if (row.submissionId) {
      linkKey(`sub:${row.submissionId}`, i)
    }
    if (row.privateEmail) {
      linkKey(`priv:${row.privateEmail.toLowerCase()}`, i)
    }
    if (row.universityEmail) {
      linkKey(`uni:${row.universityEmail.toLowerCase()}`, i)
    }
  }

  const groups = new Map<number, number[]>()
  for (let i = 0; i < rows.length; i += 1) {
    const root = find(i)
    const members = groups.get(root)
    if (members) {
      members.push(i)
    } else {
      groups.set(root, [i])
    }
  }

  for (const memberIndices of groups.values()) {
    if (memberIndices.length <= 1) continue

    let winnerIdx = memberIndices[0]
    let winnerTs = parseSubmittedTimestamp(rows[winnerIdx].submittedAt)

    for (let i = 1; i < memberIndices.length; i += 1) {
      const candidateIdx = memberIndices[i]
      const candidateTs = parseSubmittedTimestamp(rows[candidateIdx].submittedAt)
      const winnerValid = Number.isFinite(winnerTs)
      const candidateValid = Number.isFinite(candidateTs)

      if (candidateValid && !winnerValid) {
        winnerIdx = candidateIdx
        winnerTs = candidateTs
      } else if (candidateValid && winnerValid) {
        if (candidateTs > winnerTs || (candidateTs === winnerTs && rows[candidateIdx].rowNumber > rows[winnerIdx].rowNumber)) {
          winnerIdx = candidateIdx
          winnerTs = candidateTs
        }
      } else if (!candidateValid && !winnerValid && rows[candidateIdx].rowNumber > rows[winnerIdx].rowNumber) {
        winnerIdx = candidateIdx
        winnerTs = candidateTs
      }
    }

    const winnerRowNumber = rows[winnerIdx].rowNumber
    for (const idx of memberIndices) {
      if (idx !== winnerIdx) {
        rows[idx].replacedByRow = winnerRowNumber
      }
    }
  }
}

/**
 * Parses and validates an exported Tally joiner CSV according to RFC 4180 rules,
 * enforcing size/row limits, required headers, per-row field validation, and
 * duplicate submission deduplication.
 */
export function parseJoinerCsv(
  rawCsv: string,
): { ok: true; rows: ParsedJoinerRow[] } | { ok: false; error: string } {
  if (typeof rawCsv !== 'string') {
    return { ok: false, error: 'CSV content must be a string.' }
  }
  if (utf8ByteLength(rawCsv) > MAX_JOINER_CSV_BYTES) {
    return { ok: false, error: 'CSV file exceeds the 1 MB size limit.' }
  }

  const stripped = rawCsv.startsWith('\uFEFF') ? rawCsv.slice(1) : rawCsv
  if (!stripped.trim()) {
    return { ok: false, error: 'CSV file is empty.' }
  }

  const parsed = parseRfc4180Csv(stripped)
  if (!parsed.ok) {
    return parsed
  }

  const [headerRow, ...dataRows] = parsed.records
  if (!headerRow || headerRow.length === 0) {
    return { ok: false, error: 'CSV file is missing a header row.' }
  }

  const headerIndex = new Map<string, number>()
  for (let i = 0; i < headerRow.length; i += 1) {
    const normalized = headerRow[i].trim().toLowerCase()
    if (normalized && !headerIndex.has(normalized)) {
      headerIndex.set(normalized, i)
    }
  }

  const missingRequired = REQUIRED_COLUMNS.filter(
    (col) => !headerIndex.has(col.toLowerCase()),
  )
  if (missingRequired.length > 0) {
    return {
      ok: false,
      error: `Missing required CSV columns: ${missingRequired.join(', ')}.`,
    }
  }

  const presentSocialCols = Object.keys(SOCIAL_COLUMN_MAP).filter((key) =>
    headerIndex.has(key),
  )
  if (presentSocialCols.length === 0) {
    return {
      ok: false,
      error: 'CSV must include at least one social column (LinkedIn, GitHub, Telegram, Discord, Instagram, or X).',
    }
  }

  if (dataRows.length === 0) {
    return { ok: false, error: 'CSV file contains no joiner rows.' }
  }
  if (dataRows.length > MAX_JOINER_CSV_ROWS) {
    return {
      ok: false,
      error: `CSV file has ${dataRows.length} rows, exceeding the maximum of ${MAX_JOINER_CSV_ROWS}.`,
    }
  }

  const getCell = (row: string[], headerName: string): string => {
    const idx = headerIndex.get(headerName.toLowerCase())
    if (idx === undefined) return ''
    return (row[idx] ?? '').trim()
  }

  const rows: ParsedJoinerRow[] = dataRows.map((rawRow, index) => {
    const rowNumber = index + 1
    const submissionId = getCell(rawRow, 'Submission ID')
    const submittedAt = getCell(rawRow, 'Submitted at')
    const firstName = getCell(rawRow, 'First name')
    const lastName = getCell(rawRow, 'Last name')
    const fullName = [firstName, lastName].filter(Boolean).join(' ')
    const privateEmail = getCell(rawRow, 'Private email')
    const universityEmail = getCell(rawRow, 'University email')
    const rawDepartment = getCell(rawRow, 'Department')
    const phone = getCell(rawRow, 'Phone')
    const university = getCell(rawRow, 'University')
    const rawDegree = getCell(rawRow, 'Degree')
    const rawMerchSize = getCell(rawRow, 'Merch size')

    const socials: JoinerSocials = {}
    for (const [headerKey, socialKey] of Object.entries(SOCIAL_COLUMN_MAP)) {
      const value = getCell(rawRow, headerKey)
      if (value) {
        socials[socialKey] = value
      }
    }

    const validationErrors: string[] = []
    if (!submissionId) validationErrors.push('Submission ID is required.')
    if (!submittedAt) {
      validationErrors.push('Submitted at timestamp is required.')
    } else if (!Number.isFinite(parseSubmittedTimestamp(submittedAt))) {
      validationErrors.push('Submitted at timestamp is invalid.')
    }
    if (!firstName) validationErrors.push('First name is required.')
    if (!lastName) validationErrors.push('Last name is required.')
    if (!privateEmail) {
      validationErrors.push('Private email is required.')
    } else if (!EMAIL_PATTERN.test(privateEmail)) {
      validationErrors.push('Private email is invalid.')
    }
    if (!universityEmail) {
      validationErrors.push('University email is required.')
    } else if (!EMAIL_PATTERN.test(universityEmail)) {
      validationErrors.push('University email is invalid.')
    }

    const canonicalDepartment = findCanonicalOption(rawDepartment, SELF_SELECTABLE_DEPARTMENTS)
    if (!rawDepartment) {
      validationErrors.push('Department is required.')
    } else if (!canonicalDepartment) {
      validationErrors.push(`Department "${rawDepartment}" is not allowed.`)
    }

    if (!phone) validationErrors.push('Phone is required.')
    if (!university) validationErrors.push('University is required.')

    const canonicalDegree = findCanonicalOption(rawDegree, MEMBER_DEGREES)
    if (!rawDegree) {
      validationErrors.push('Degree is required.')
    } else if (!canonicalDegree) {
      validationErrors.push(`Degree "${rawDegree}" is invalid.`)
    }

    const canonicalMerchSize = findCanonicalOption(rawMerchSize, MERCH_SIZES)
    if (!rawMerchSize) {
      validationErrors.push('Merch size is required.')
    } else if (!canonicalMerchSize) {
      validationErrors.push(`Merch size "${rawMerchSize}" is invalid.`)
    }

    if (Object.keys(socials).length === 0) {
      validationErrors.push('At least one social handle or profile is required.')
    }

    return {
      rowNumber,
      submissionId,
      submittedAt,
      firstName,
      lastName,
      fullName,
      privateEmail,
      universityEmail,
      department: canonicalDepartment ?? rawDepartment,
      phone,
      university,
      degree: canonicalDegree ?? rawDegree,
      merchSize: canonicalMerchSize ?? rawMerchSize,
      socials,
      validationErrors,
    }
  })

  markDuplicateRows(rows)

  return { ok: true, rows }
}
