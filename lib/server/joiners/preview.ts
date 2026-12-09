import {
  defaultSemesterForDate,
  SELF_SELECTABLE_DEPARTMENTS,
} from '@/lib/memberOptions'
import {
  generateClubAddress,
  isValidClubAddress,
  suggestNextFreeAddress,
} from '@/lib/joiners/address'
import { parseJoinerCsv } from '@/lib/joiners/csv'
import type {
  JoinerDecisionReason,
  JoinerPreviewResponse,
  JoinerPreviewRow,
  JoinerRowOverride,
  JoinerRowState,
  JoinerStepSummary,
  ParsedJoinerRow,
} from '@/lib/joiners/types'
import { planJoinerAccess } from './access'
import {
  hasMatchingJoinerMark,
  isNeverSignedIn,
  type GoogleAddressCheckResult,
  type GoogleDirectoryUserSummary,
} from './googleAccounts'
import type {
  JoinerLogRecord,
  JoinerMemberRecord,
  JoinerServices,
} from './services'

const ALLOWED_DEPARTMENTS = new Set<string>(SELF_SELECTABLE_DEPARTMENTS)
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export class JoinerInputError extends Error {
  constructor(
    message: string,
    public readonly status = 400,
  ) {
    super(message)
    this.name = 'JoinerInputError'
  }
}

function normalizeEmail(value: string | null | undefined): string {
  return typeof value === 'string' ? value.trim().toLowerCase() : ''
}

function normalizeName(value: string | null | undefined): string {
  return typeof value === 'string'
    ? value.trim().replace(/\s+/g, ' ').toLowerCase()
    : ''
}

function emptyCounts(): Record<JoinerRowState, number> {
  return {
    ready: 0,
    unfinished: 0,
    done: 0,
    already_member: 0,
    needs_decision: 0,
    cannot_be_used: 0,
    replaced: 0,
  }
}

function missingStepLabel(steps: JoinerStepSummary): string {
  const missing: string[] = []
  if (steps.dbEntry !== 'done') missing.push('database entry')
  if (steps.googleAccount !== 'done') missing.push('Google account')
  if (steps.email !== 'sent') missing.push('sign-in email')
  if (steps.access !== 'done') missing.push('platform access')
  return missing.length > 0 ? `Missing: ${missing.join(', ')}` : 'Finished'
}

export interface PreviewJoinersInput {
  csv: string
  semesterJoined?: string
  overrides?: Record<string, JoinerRowOverride>
}

export interface RecognizedJoinerContext {
  matchedLog: JoinerLogRecord | null
  matchedMember: JoinerMemberRecord | null
  isAlreadyMember: boolean
  hasNameCollision: boolean
}

export function buildRecognitionLookups(
  members: readonly JoinerMemberRecord[],
  logs: readonly JoinerLogRecord[],
) {
  const logBySubmissionId = new Map<string, JoinerLogRecord>()
  const logByMemberId = new Map<number, JoinerLogRecord>()
  for (const log of logs) {
    logBySubmissionId.set(log.submission_id.trim(), log)
    logByMemberId.set(log.member_id, log)
  }

  const memberById = new Map<number, JoinerMemberRecord>()
  const membersByEmail = new Map<string, JoinerMemberRecord>()
  const membersByName = new Map<string, JoinerMemberRecord[]>()
  const tbcEmailOwnerByEmail = new Map<string, number>()

  for (const member of members) {
    memberById.set(member.id, member)
    const tbc = normalizeEmail(member['TBC Email'])
    const priv = normalizeEmail(member['Private Email'])
    const uni = normalizeEmail(member['University Email'])
    if (tbc) {
      membersByEmail.set(tbc, member)
      tbcEmailOwnerByEmail.set(tbc, member.id)
    }
    if (priv && !membersByEmail.has(priv)) membersByEmail.set(priv, member)
    if (uni && !membersByEmail.has(uni)) membersByEmail.set(uni, member)

    const normName = normalizeName(member.Name)
    if (normName) {
      const list = membersByName.get(normName) ?? []
      list.push(member)
      membersByName.set(normName, list)
    }
  }

  return {
    logBySubmissionId,
    logByMemberId,
    memberById,
    membersByEmail,
    membersByName,
    tbcEmailOwnerByEmail,
  }
}

export function recognizeRow(
  row: ParsedJoinerRow,
  lookups: ReturnType<typeof buildRecognitionLookups>,
): RecognizedJoinerContext {
  // 1. Submission ID in joiner_log
  const directLog = lookups.logBySubmissionId.get(row.submissionId.trim())
  if (directLog) {
    return {
      matchedLog: directLog,
      matchedMember: lookups.memberById.get(directLog.member_id) ?? null,
      isAlreadyMember: false,
      hasNameCollision: false,
    }
  }

  // 2. Private or university email matches any email of an existing member
  const priv = normalizeEmail(row.privateEmail)
  const uni = normalizeEmail(row.universityEmail)
  const emailMatch =
    (priv ? lookups.membersByEmail.get(priv) : undefined) ??
    (uni ? lookups.membersByEmail.get(uni) : undefined)
  if (emailMatch) {
    const existingLog = lookups.logByMemberId.get(emailMatch.id) ?? null
    if (existingLog) {
      return {
        matchedLog: existingLog,
        matchedMember: emailMatch,
        isAlreadyMember: false,
        hasNameCollision: false,
      }
    }
    return {
      matchedLog: null,
      matchedMember: emailMatch,
      isAlreadyMember: true,
      hasNameCollision: false,
    }
  }

  // 3. Name matches an existing member with no email match
  const nameMatches = lookups.membersByName.get(normalizeName(row.fullName))
  if (nameMatches && nameMatches.length > 0) {
    return {
      matchedLog: null,
      matchedMember: null,
      isAlreadyMember: false,
      hasNameCollision: true,
    }
  }

  return {
    matchedLog: null,
    matchedMember: null,
    isAlreadyMember: false,
    hasNameCollision: false,
  }
}

export async function previewJoiners(
  input: PreviewJoinersInput,
  services: JoinerServices,
): Promise<JoinerPreviewResponse> {
  const parsed = parseJoinerCsv(input.csv)
  if (!parsed.ok) {
    throw new JoinerInputError(parsed.error, 400)
  }

  const semesterJoined =
    input.semesterJoined?.trim() || defaultSemesterForDate()
  const overrides = input.overrides ?? {}

  const [members, logs, provisioningState, tallyConnected] = await Promise.all([
    services.db.loadMembers(),
    services.db.loadJoinerLogs(),
    services.db.loadProvisioningState(),
    services.secrets.hasSecret('tally.api_key', 'TALLY_API_KEY'),
  ])

  const lookups = buildRecognitionLookups(members, logs)
  const availabilityCache = new Map<string, GoogleAddressCheckResult>()
  const groupExistsCache = new Map<string, boolean>()

  const checkGoogleAddress = async (
    email: string,
  ): Promise<GoogleAddressCheckResult> => {
    const norm = normalizeEmail(email)
    const cached = availabilityCache.get(norm)
    if (cached) return cached
    if (!services.googleAccounts) {
      const free: GoogleAddressCheckResult = { status: 'free' }
      availabilityCache.set(norm, free)
      return free
    }
    const result = await services.googleAccounts.checkAddressAvailability(norm)
    availabilityCache.set(norm, result)
    return result
  }

  const checkGroupExists = async (groupEmail: string): Promise<boolean> => {
    const norm = normalizeEmail(groupEmail)
    const cached = groupExistsCache.get(norm)
    if (cached !== undefined) return cached
    if (!services.googleAccounts) {
      groupExistsCache.set(norm, true)
      return true
    }
    const exists = await services.googleAccounts.groupExists(norm)
    groupExistsCache.set(norm, exists)
    return exists
  }

  const claimedInCsv = new Set<string>()
  const counts = emptyCounts()
  const rows: JoinerPreviewRow[] = []

  const isAddressTaken = async (
    candidate: string,
    ownMemberId: number | null,
  ): Promise<{ taken: boolean; ownGoogleUser: GoogleDirectoryUserSummary | null }> => {
    const norm = normalizeEmail(candidate)
    if (claimedInCsv.has(norm)) {
      return { taken: true, ownGoogleUser: null }
    }
    const dbOwner = lookups.tbcEmailOwnerByEmail.get(norm)
    if (dbOwner !== undefined && dbOwner !== ownMemberId) {
      return { taken: true, ownGoogleUser: null }
    }
    const googleCheck = await checkGoogleAddress(norm)
    if (googleCheck.status === 'free') {
      return { taken: false, ownGoogleUser: null }
    }
    if (
      googleCheck.status === 'user' &&
      ownMemberId !== null &&
      hasMatchingJoinerMark(googleCheck.user, ownMemberId)
    ) {
      return { taken: false, ownGoogleUser: googleCheck.user }
    }
    return { taken: true, ownGoogleUser: null }
  }

  const findNextFreeSuggestion = async (
    baseAddress: string,
    ownMemberId: number | null,
  ): Promise<string | null> => {
    const taken = new Set<string>([
      ...lookups.tbcEmailOwnerByEmail.keys(),
      ...claimedInCsv,
    ])
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const suggestion = suggestNextFreeAddress(baseAddress, taken)
      const check = await isAddressTaken(suggestion, ownMemberId)
      if (!check.taken) return suggestion
      taken.add(suggestion)
    }
    return null
  }

  for (const row of parsed.rows) {
    const baseSteps: JoinerStepSummary = {
      dbEntry: 'pending',
      googleAccount: 'pending',
      email: 'pending',
      access: 'pending',
    }

    if (row.replacedByRow !== undefined) {
      counts.replaced += 1
      rows.push({
        ...row,
        state: 'replaced',
        selectable: false,
        selectedByDefault: false,
        clubEmail: null,
        stateReason: `Replaced by newer answer in row ${row.replacedByRow}.`,
        steps: baseSteps,
        plannedGoogleGroups: [],
        plannedTally: false,
        plannedManualTasks: [],
        canResendPassword: false,
        canEditClubEmail: false,
        canEditPrivateEmail: false,
        canEditDepartment: false,
      })
      continue
    }

    if (row.validationErrors.length > 0) {
      counts.cannot_be_used += 1
      rows.push({
        ...row,
        state: 'cannot_be_used',
        selectable: false,
        selectedByDefault: false,
        clubEmail: null,
        stateReason: row.validationErrors.join(' '),
        steps: baseSteps,
        plannedGoogleGroups: [],
        plannedTally: false,
        plannedManualTasks: [],
        canResendPassword: false,
        canEditClubEmail: false,
        canEditPrivateEmail: false,
        canEditDepartment: false,
      })
      continue
    }

    const recognition = recognizeRow(row, lookups)
    const override = overrides[row.submissionId]

    if (recognition.isAlreadyMember) {
      counts.already_member += 1
      rows.push({
        ...row,
        state: 'already_member',
        selectable: false,
        selectedByDefault: false,
        clubEmail: null,
        stateReason: 'Already a member in the database. Will not be changed.',
        memberId: recognition.matchedMember?.id ?? null,
        steps: baseSteps,
        plannedGoogleGroups: [],
        plannedTally: false,
        plannedManualTasks: [],
        canResendPassword: false,
        canEditClubEmail: false,
        canEditPrivateEmail: false,
        canEditDepartment: false,
      })
      continue
    }

    const matchedLog = recognition.matchedLog
    const matchedMember = recognition.matchedMember
    const ownMemberId = matchedMember?.id ?? null

    const steps: JoinerStepSummary = {
      dbEntry: matchedLog ? 'done' : 'pending',
      googleAccount: matchedLog?.google_account_created_at ? 'done' : 'pending',
      email: matchedLog?.last_email_sent_at ? 'sent' : 'pending',
      access: matchedLog?.access_granted_at ? 'done' : 'pending',
    }

    const canEditClubEmail = !matchedLog?.google_account_created_at
    const canEditDepartment = !matchedLog?.access_granted_at

    // DB values win over CSV for known funnel joiners; valid operator overrides apply while editable.
    let effectiveDepartment =
      matchedMember?.Department?.trim() || row.department
    if (
      canEditDepartment &&
      override?.department &&
      ALLOWED_DEPARTMENTS.has(override.department.trim())
    ) {
      effectiveDepartment = override.department.trim()
    }

    let effectivePrivateEmail =
      normalizeEmail(matchedMember?.['Private Email']) ||
      normalizeEmail(row.privateEmail)

    const generatedAddress = generateClubAddress(
      row.firstName,
      row.lastName,
      services.domain,
    )

    let candidateClubEmail: string | null = null
    if (!canEditClubEmail) {
      candidateClubEmail = normalizeEmail(matchedMember?.['TBC Email']) || null
    } else if (override?.clubEmail?.trim()) {
      const normalizedOverride = normalizeEmail(override.clubEmail)
      candidateClubEmail = isValidClubAddress(
        normalizedOverride,
        services.domain,
      )
        ? normalizedOverride
        : null
    } else if (matchedMember?.['TBC Email']?.trim()) {
      candidateClubEmail = normalizeEmail(matchedMember['TBC Email'])
    } else {
      candidateClubEmail = generatedAddress
    }

    let decisionReason: JoinerDecisionReason | null = null
    let stateReason: string | null = null
    let suggestedClubEmail: string | null = null
    let ownGoogleUser: GoogleDirectoryUserSummary | null = null

    if (recognition.hasNameCollision && !override?.confirmDifferentPerson) {
      decisionReason = 'name_collision'
      stateReason =
        'Another member has the same name. Confirm this is a different person.'
    }

    if (!candidateClubEmail) {
      decisionReason = decisionReason ?? 'address_required'
      stateReason =
        stateReason ?? 'Enter a valid club address for this joiner.'
    } else {
      const addressCheck = await isAddressTaken(candidateClubEmail, ownMemberId)
      ownGoogleUser = addressCheck.ownGoogleUser
      if (addressCheck.taken) {
        suggestedClubEmail = await findNextFreeSuggestion(
          generatedAddress ?? candidateClubEmail,
          ownMemberId,
        )
        if (!decisionReason) {
          decisionReason = 'address_taken'
          stateReason = suggestedClubEmail
            ? `Address taken. Suggested: ${suggestedClubEmail}`
            : 'Address taken: choose another.'
        }
      } else {
        claimedInCsv.add(candidateClubEmail)
      }
    }

    const canResendPassword = Boolean(
      matchedLog?.google_account_created_at &&
        matchedMember &&
        !matchedMember.UUID &&
        (!services.googleAccounts ||
          (ownGoogleUser !== null &&
            hasMatchingJoinerMark(ownGoogleUser, matchedMember.id) &&
            isNeverSignedIn(ownGoogleUser))),
    )
    const canEditPrivateEmail =
      !matchedLog?.google_account_created_at || canResendPassword

    if (
      canEditPrivateEmail &&
      override?.privateEmail?.trim() &&
      EMAIL_PATTERN.test(override.privateEmail.trim())
    ) {
      effectivePrivateEmail = normalizeEmail(override.privateEmail)
    }

    // Plan access for display (checking if planned Google groups exist in Google)
    const previewMember: JoinerMemberRecord = {
      id: ownMemberId ?? -row.rowNumber,
      Name: row.fullName,
      Role: 'Core Member',
      Status: 'Active',
      Department: effectiveDepartment,
      'TBC Email': candidateClubEmail ?? '',
      'University Email': row.universityEmail,
      GitHub: row.socials.github ?? null,
    }
    const initialPlan = planJoinerAccess(previewMember, provisioningState, {
      tallyConnected,
    })
    const missingGroups = new Set<string>()
    for (const groupEmail of initialPlan.googleGroups) {
      if (!(await checkGroupExists(groupEmail))) {
        missingGroups.add(groupEmail)
      }
    }
    const finalPlan =
      missingGroups.size > 0
        ? planJoinerAccess(previewMember, provisioningState, {
            tallyConnected,
            missingGoogleGroups: missingGroups,
          })
        : initialPlan

    let state: JoinerRowState
    let selectable: boolean
    let selectedByDefault: boolean

    if (decisionReason) {
      state = 'needs_decision'
      selectable = false
      selectedByDefault = false
    } else if (matchedLog) {
      const allDone =
        steps.googleAccount === 'done' &&
        steps.email === 'sent' &&
        steps.access === 'done'
      if (allDone) {
        state = 'done'
        selectable = false
        selectedByDefault = false
        stateReason = 'All automated steps complete.'
      } else {
        state = 'unfinished'
        selectable = true
        selectedByDefault = true
        stateReason = missingStepLabel(steps)
      }
    } else {
      state = 'ready'
      selectable = true
      selectedByDefault = true
      stateReason = null
    }

    counts[state] += 1
    rows.push({
      ...row,
      department: effectiveDepartment,
      privateEmail: effectivePrivateEmail,
      state,
      selectable,
      selectedByDefault,
      clubEmail: candidateClubEmail,
      suggestedClubEmail,
      decisionReason,
      stateReason,
      memberId: ownMemberId,
      logSubmissionId: matchedLog?.submission_id ?? null,
      steps,
      plannedGoogleGroups: finalPlan.googleGroups,
      plannedTally: finalPlan.tally,
      plannedManualTasks: finalPlan.manualTasks,
      canResendPassword,
      canEditClubEmail,
      canEditPrivateEmail,
      canEditDepartment,
    })
  }

  return {
    semesterJoined,
    domain: services.domain,
    rows,
    counts,
  }
}
