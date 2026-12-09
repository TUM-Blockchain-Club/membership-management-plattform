import {
  defaultSemesterForDate,
  SELF_SELECTABLE_DEPARTMENTS,
} from '@/lib/memberOptions'
import {
  generateClubAddress,
  isValidClubAddress,
} from '@/lib/joiners/address'
import { parseJoinerCsv } from '@/lib/joiners/csv'
import type {
  JoinerManualTask,
  JoinerProcessResult,
  JoinerResendPasswordResult,
  JoinerRowOverride,
  JoinerStepSummary,
} from '@/lib/joiners/types'
import { grantJoinerAccess, planJoinerAccess } from './access'
import {
  generateStartingPassword,
  resolveLeadershipReplyTo,
} from './email'
import {
  GoogleAccountAlreadySignedInError,
  GoogleAccountOwnershipError,
  hasMatchingJoinerMark,
  isNeverSignedIn,
} from './googleAccounts'
import {
  buildRecognitionLookups,
  JoinerInputError,
  recognizeRow,
} from './preview'
import type {
  JoinerMemberRecord,
  JoinerServices,
} from './services'

const ALLOWED_DEPARTMENTS = new Set<string>(SELF_SELECTABLE_DEPARTMENTS)
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

function normalizeEmail(value: string | null | undefined): string {
  return typeof value === 'string' ? value.trim().toLowerCase() : ''
}

function firstNameFromMember(
  fullName: string | null | undefined,
  fallback = 'there',
): string {
  const first = fullName?.trim().split(/\s+/)[0]
  return first || fallback
}

function splitName(fullName: string, fallbackFirst: string, fallbackLast: string) {
  if (fallbackFirst.trim() && fallbackLast.trim()) {
    return { givenName: fallbackFirst.trim(), familyName: fallbackLast.trim() }
  }
  const parts = fullName.trim().split(/\s+/).filter(Boolean)
  return {
    givenName: parts[0] || 'Member',
    familyName: parts.slice(1).join(' ') || 'Member',
  }
}

export interface ProcessOneJoinerInput {
  csv: string
  submissionId: string
  semesterJoined?: string
  override?: JoinerRowOverride
  actorEmail?: string | null
}

export async function processOneJoiner(
  input: ProcessOneJoinerInput,
  services: JoinerServices,
): Promise<JoinerProcessResult> {
  const parsed = parseJoinerCsv(input.csv)
  if (!parsed.ok) {
    throw new JoinerInputError(parsed.error, 400)
  }

  const targetSubmissionId = input.submissionId.trim()
  const row =
    parsed.rows.find(
      (r) =>
        r.submissionId === targetSubmissionId && r.replacedByRow === undefined,
    ) ?? parsed.rows.find((r) => r.submissionId === targetSubmissionId)
  if (!row) {
    throw new JoinerInputError('Joiner row not found in CSV.', 404)
  }

  const override = input.override
  if (
    override?.department !== undefined &&
    !ALLOWED_DEPARTMENTS.has(override.department.trim())
  ) {
    throw new JoinerInputError(
      `Invalid department "${override.department}".`,
      400,
    )
  }
  if (
    override?.clubEmail !== undefined &&
    override.clubEmail.trim() &&
    !isValidClubAddress(override.clubEmail, services.domain)
  ) {
    throw new JoinerInputError('Invalid club email address.', 400)
  }
  if (
    override?.privateEmail !== undefined &&
    override.privateEmail.trim() &&
    !EMAIL_PATTERN.test(override.privateEmail.trim())
  ) {
    throw new JoinerInputError('Invalid private email address.', 400)
  }

  const emptySteps: JoinerStepSummary = {
    dbEntry: 'pending',
    googleAccount: 'pending',
    email: 'pending',
    access: 'pending',
  }

  if (row.replacedByRow !== undefined) {
    return {
      submissionId: row.submissionId,
      memberId: null,
      fullName: row.fullName,
      clubEmail: null,
      state: 'replaced',
      steps: emptySteps,
      googleGroupsAdded: [],
      tallyInvited: false,
      manualTasks: [],
      canResendPassword: false,
      message: `Replaced by newer answer in row ${row.replacedByRow}.`,
    }
  }

  if (row.validationErrors.length > 0) {
    return {
      submissionId: row.submissionId,
      memberId: null,
      fullName: row.fullName,
      clubEmail: null,
      state: 'cannot_be_used',
      steps: emptySteps,
      googleGroupsAdded: [],
      tallyInvited: false,
      manualTasks: [],
      canResendPassword: false,
      error: row.validationErrors.join(' '),
    }
  }

  const semesterJoined =
    input.semesterJoined?.trim() || defaultSemesterForDate()

  const [members, logs, provisioningState, tallyConnected] = await Promise.all([
    services.db.loadMembers(),
    services.db.loadJoinerLogs(),
    services.db.loadProvisioningState(),
    services.secrets.hasSecret('tally.api_key', 'TALLY_API_KEY'),
  ])

  const lookups = buildRecognitionLookups(members, logs)
  const recognition = recognizeRow(row, lookups)

  if (recognition.isAlreadyMember) {
    return {
      submissionId: row.submissionId,
      memberId: recognition.matchedMember?.id ?? null,
      fullName: row.fullName,
      clubEmail: null,
      state: 'already_member',
      steps: emptySteps,
      googleGroupsAdded: [],
      tallyInvited: false,
      manualTasks: [],
      canResendPassword: false,
      message: 'Already a member in the database. Will not be changed.',
    }
  }

  if (recognition.hasNameCollision && !override?.confirmDifferentPerson) {
    return {
      submissionId: row.submissionId,
      memberId: null,
      fullName: row.fullName,
      clubEmail: null,
      state: 'needs_decision',
      steps: emptySteps,
      googleGroupsAdded: [],
      tallyInvited: false,
      manualTasks: [],
      canResendPassword: false,
      error: 'Another member has the same name. Confirm this is a different person.',
    }
  }

  let log = recognition.matchedLog
  const matchedMember = recognition.matchedMember
  const effectiveSubmissionId = log?.submission_id ?? row.submissionId

  // Enforce lock rules if caller explicitly tries to edit locked fields.
  const existingClubEmail = normalizeEmail(matchedMember?.['TBC Email'])
  if (
    log?.google_account_created_at &&
    override?.clubEmail?.trim() &&
    normalizeEmail(override.clubEmail) !== existingClubEmail
  ) {
    throw new JoinerInputError(
      'Club email cannot be changed after the Google account exists.',
      400,
    )
  }

  const existingDept = matchedMember?.Department?.trim() ?? ''
  if (
    log?.access_granted_at &&
    override?.department?.trim() &&
    override.department.trim() !== existingDept
  ) {
    throw new JoinerInputError(
      'Department cannot be changed here after access has been granted.',
      400,
    )
  }

  const existingPrivateEmail = normalizeEmail(matchedMember?.['Private Email'])
  const requestedPrivateEmail = override?.privateEmail?.trim()
    ? normalizeEmail(override.privateEmail)
    : ''
  const privateEmailChanged = Boolean(
    log &&
      requestedPrivateEmail &&
      requestedPrivateEmail !== existingPrivateEmail,
  )

  const effectiveDepartment =
    override?.department?.trim() || existingDept || row.department
  const effectivePrivateEmail =
    requestedPrivateEmail || existingPrivateEmail || normalizeEmail(row.privateEmail)

  const clubEmail = log?.google_account_created_at
    ? existingClubEmail
    : normalizeEmail(override?.clubEmail) ||
      existingClubEmail ||
      generateClubAddress(row.firstName, row.lastName, services.domain) ||
      ''

  if (!clubEmail || !isValidClubAddress(clubEmail, services.domain)) {
    return {
      submissionId: row.submissionId,
      memberId: matchedMember?.id ?? null,
      fullName: row.fullName,
      clubEmail: null,
      state: 'needs_decision',
      steps: {
        dbEntry: log ? 'done' : 'pending',
        googleAccount: log?.google_account_created_at ? 'done' : 'pending',
        email: log?.last_email_sent_at ? 'sent' : 'pending',
        access: log?.access_granted_at ? 'done' : 'pending',
      },
      googleGroupsAdded: [],
      tallyInvited: false,
      manualTasks: [],
      canResendPassword: false,
      error: 'Enter a valid club address for this joiner.',
    }
  }

  // If already completely finished and no private-email correction requested, return no-op.
  if (
    log &&
    log.google_account_created_at &&
    log.last_email_sent_at &&
    log.access_granted_at &&
    !privateEmailChanged
  ) {
    const memberObj: JoinerMemberRecord = {
      ...(matchedMember ?? { id: log.member_id }),
      id: log.member_id,
      Name: matchedMember?.Name ?? row.fullName,
      Role: 'Core Member',
      Status: 'Active',
      Department: effectiveDepartment,
      'TBC Email': clubEmail,
      'University Email':
        matchedMember?.['University Email'] ?? row.universityEmail,
      GitHub: matchedMember?.GitHub ?? row.socials.github ?? null,
    }
    const planned = planJoinerAccess(memberObj, provisioningState, {
      tallyConnected,
    })
    const missingGroups = new Set<string>()
    if (services.googleAccounts) {
      for (const g of planned.googleGroups) {
        if (!(await services.googleAccounts.groupExists(g))) {
          missingGroups.add(g)
        }
      }
    }
    const finalPlan =
      missingGroups.size > 0
        ? planJoinerAccess(memberObj, provisioningState, {
            tallyConnected,
            missingGoogleGroups: missingGroups,
          })
        : planned

    let canResend = false
    if (!matchedMember?.UUID && services.googleAccounts) {
      const check = await services.googleAccounts.checkAddressAvailability(clubEmail)
      canResend =
        check.status === 'user' &&
        hasMatchingJoinerMark(check.user, log.member_id) &&
        isNeverSignedIn(check.user)
    }

    return {
      submissionId: row.submissionId,
      logSubmissionId: log.submission_id,
      memberId: log.member_id,
      fullName: row.fullName,
      clubEmail,
      state: 'done',
      steps: {
        dbEntry: 'done',
        googleAccount: 'done',
        email: 'sent',
        access: 'done',
      },
      googleGroupsAdded: [],
      tallyInvited: false,
      manualTasks: finalPlan.manualTasks,
      canResendPassword: canResend,
      message: 'All automated steps were already complete.',
    }
  }

  if (!services.googleAccounts) {
    throw new JoinerInputError(
      'Google Workspace account credentials are not configured in the vault.',
      503,
    )
  }

  // Check DB collision before creating entry
  const dbOwner = lookups.tbcEmailOwnerByEmail.get(clubEmail)
  if (dbOwner !== undefined && dbOwner !== matchedMember?.id) {
    return {
      submissionId: row.submissionId,
      memberId: matchedMember?.id ?? null,
      fullName: row.fullName,
      clubEmail,
      state: 'needs_decision',
      steps: {
        dbEntry: log ? 'done' : 'pending',
        googleAccount: 'pending',
        email: 'pending',
        access: 'pending',
      },
      googleGroupsAdded: [],
      tallyInvited: false,
      manualTasks: [],
      canResendPassword: false,
      error: 'Address is already assigned to another member in the database.',
    }
  }

  // Step 1: Check Google FIRST before creating DB entry.
  if (!log) {
    const preCheck =
      await services.googleAccounts.checkAddressAvailability(clubEmail)
    if (preCheck.status !== 'free') {
      return {
        submissionId: row.submissionId,
        memberId: null,
        fullName: row.fullName,
        clubEmail,
        state: 'needs_decision',
        steps: emptySteps,
        googleGroupsAdded: [],
        tallyInvited: false,
        manualTasks: [],
        canResendPassword: false,
        error: 'Address is already taken in Google Workspace.',
      }
    }

    const created = await services.db.createJoinerEntry(effectiveSubmissionId, {
      Name: row.fullName,
      Department: effectiveDepartment,
      Phone: row.phone,
      Uni: row.university,
      Degree: row.degree,
      'Size Merch': row.merchSize,
      'Semester Joined': semesterJoined,
      'TBC Email': clubEmail,
      'Private Email': effectivePrivateEmail,
      'University Email': normalizeEmail(row.universityEmail),
      Linkedin: row.socials.linkedin ?? null,
      GitHub: row.socials.github ?? null,
      Telegram: row.socials.telegram ?? null,
      Discord: row.socials.discord ?? null,
      Instagram: row.socials.instagram ?? null,
      Twitter: row.socials.twitter ?? null,
    })

    log = {
      submission_id: created.submission_id,
      member_id: created.member_id,
      created_by: null,
      created_at: new Date().toISOString(),
      google_account_created_at: null,
      last_email_sent_at: null,
      last_email_sent_by: null,
      access_granted_at: null,
    }
  } else {
    // Apply any permitted corrections on an existing unfinished funnel entry.
    const needsClubUpdate = !log.google_account_created_at && clubEmail !== existingClubEmail
    const needsDeptUpdate = !log.access_granted_at && effectiveDepartment !== existingDept
    if (needsClubUpdate || privateEmailChanged || needsDeptUpdate) {
      log = await services.db.updateJoinerEntry({
        submissionId: effectiveSubmissionId,
        ...(needsClubUpdate ? { tbcEmail: clubEmail } : {}),
        ...(privateEmailChanged ? { privateEmail: effectivePrivateEmail } : {}),
        ...(needsDeptUpdate ? { department: effectiveDepartment } : {}),
      })
    }
  }

  const memberId = log.member_id
  const steps: JoinerStepSummary = {
    dbEntry: 'done',
    googleAccount: log.google_account_created_at ? 'done' : 'pending',
    email: log.last_email_sent_at ? 'sent' : 'pending',
    access: log.access_granted_at ? 'done' : 'pending',
  }

  // Step 2: Google account (held password lives ONLY in this local scope).
  let freshPassword: string | null = null

  if (!log.google_account_created_at) {
    const check =
      await services.googleAccounts.checkAddressAvailability(clubEmail)
    if (check.status !== 'free') {
      if (
        check.status === 'user' &&
        hasMatchingJoinerMark(check.user, memberId)
      ) {
        log = await services.db.markJoinerStep(
          effectiveSubmissionId,
          'google_account_created',
        )
        steps.googleAccount = 'done'
      } else {
        // Collision without matching mark: clear TBC Email so auth trigger can never link someone else's account.
        await services.db.updateJoinerEntry({
          submissionId: effectiveSubmissionId,
          clearTbcEmail: true,
        })
        steps.googleAccount = 'collision'
        return {
          submissionId: row.submissionId,
          memberId,
          fullName: row.fullName,
          clubEmail: null,
          state: 'needs_decision',
          steps,
          googleGroupsAdded: [],
          tallyInvited: false,
          manualTasks: [],
          canResendPassword: false,
          error:
            'Address already exists in Google without a matching joiner mark. Cleared club address on entry; choose a different address.',
        }
      }
    } else {
      const candidatePassword = generateStartingPassword()
      const { givenName, familyName } = splitName(
        row.fullName,
        row.firstName,
        row.lastName,
      )
      try {
        await services.googleAccounts.createUser({
          primaryEmail: clubEmail,
          givenName,
          familyName,
          password: candidatePassword,
          memberId,
        })
      } catch {
        return {
          submissionId: row.submissionId,
          memberId,
          fullName: row.fullName,
          clubEmail,
          state: 'unfinished',
          steps,
          googleGroupsAdded: [],
          tallyInvited: false,
          manualTasks: [],
          canResendPassword: false,
          error: 'Could not create the Google Workspace account.',
        }
      }
      freshPassword = candidatePassword
      log = await services.db.markJoinerStep(
        effectiveSubmissionId,
        'google_account_created',
      )
      steps.googleAccount = 'done'
    }
  }

  // Step 3: Sign-in email (sent immediately if never sent or if private email was corrected).
  const needsEmail = !log.last_email_sent_at || privateEmailChanged
  let emailError: string | undefined

  if (needsEmail) {
    let passwordToSend = freshPassword
    if (!passwordToSend) {
      const resetPassword = generateStartingPassword()
      try {
        await services.googleAccounts.resetPasswordIfNeverSignedIn({
          email: clubEmail,
          memberId,
          password: resetPassword,
        })
        passwordToSend = resetPassword
      } catch (err) {
        steps.email = 'failed'
        if (err instanceof GoogleAccountAlreadySignedInError) {
          emailError =
            'Joiner has already signed in; reset the password in Google Admin console.'
        } else if (err instanceof GoogleAccountOwnershipError) {
          emailError =
            'Google account does not carry a matching joiner mark; cannot reset password automatically.'
        } else {
          emailError = 'Could not set a fresh starting password.'
        }
      }
    }

    if (passwordToSend) {
      const replyTo = resolveLeadershipReplyTo(members, input.actorEmail)
      try {
        await services.sendEmail({
          toEmail: effectivePrivateEmail,
          firstName: firstNameFromMember(row.firstName || row.fullName),
          clubEmail,
          startingPassword: passwordToSend,
          replyTo,
        })
        log = await services.db.markJoinerStep(
          effectiveSubmissionId,
          'email_sent',
        )
        steps.email = 'sent'
      } catch {
        steps.email = 'failed'
        emailError = 'Email not sent.'
      }
    }
  }

  // Step 4: Access grants (only if not yet marked granted)
  const memberForAccess: JoinerMemberRecord = {
    id: memberId,
    Name: row.fullName,
    Role: 'Core Member',
    Status: 'Active',
    Department: effectiveDepartment,
    'TBC Email': clubEmail,
    'University Email': normalizeEmail(row.universityEmail),
    GitHub: row.socials.github ?? null,
  }

  let googleGroupsAdded: string[] = []
  let tallyInvited = false
  let manualTasks: JoinerManualTask[] = []
  let accessError: string | undefined

  if (!log.access_granted_at) {
    const accessResult = await grantJoinerAccess({
      member: memberForAccess,
      state: provisioningState,
      secrets: services.secrets,
      googleAdapter: services.googleAdapter,
      tallyAdapter: services.tallyAdapter,
      groupExists: (groupEmail) =>
        services.googleAccounts!.groupExists(groupEmail),
      sleep: services.sleep,
      retryDelaysMs: services.retryDelaysMs,
    })
    googleGroupsAdded = accessResult.googleGroupsAdded
    tallyInvited = accessResult.tallyInvited
    manualTasks = accessResult.manualTasks

    if (accessResult.status === 'done') {
      log = await services.db.markJoinerStep(
        effectiveSubmissionId,
        'access_granted',
      )
      steps.access = 'done'
    } else {
      steps.access = 'partial'
      accessError =
        accessResult.errors.length > 0
          ? 'Some platform access could not be granted yet. Re-upload to retry.'
          : undefined
    }
  } else {
    const plan = planJoinerAccess(memberForAccess, provisioningState, {
      tallyConnected,
    })
    manualTasks = plan.manualTasks
  }

  const allDone =
    steps.dbEntry === 'done' &&
    steps.googleAccount === 'done' &&
    steps.email === 'sent' &&
    steps.access === 'done'

  const combinedError = [emailError, accessError].filter(Boolean).join(' ')

  return {
    submissionId: row.submissionId,
    logSubmissionId: effectiveSubmissionId,
    memberId,
    fullName: row.fullName,
    clubEmail,
    state: allDone ? 'done' : 'unfinished',
    steps,
    googleGroupsAdded,
    tallyInvited,
    manualTasks,
    canResendPassword: steps.googleAccount === 'done' && !matchedMember?.UUID,
    ...(combinedError ? { error: combinedError } : {}),
  }
}

export interface ResendJoinerPasswordInput {
  submissionId: string
  privateEmail?: string
  actorEmail?: string | null
}

export async function resendJoinerPassword(
  input: ResendJoinerPasswordInput,
  services: JoinerServices,
): Promise<JoinerResendPasswordResult> {
  const submissionId = input.submissionId.trim()
  if (!submissionId) {
    throw new JoinerInputError('submissionId is required.', 400)
  }

  if (
    input.privateEmail !== undefined &&
    input.privateEmail.trim() &&
    !EMAIL_PATTERN.test(input.privateEmail.trim())
  ) {
    throw new JoinerInputError('Invalid private email address.', 400)
  }

  if (!services.googleAccounts) {
    throw new JoinerInputError(
      'Google Workspace account credentials are not configured in the vault.',
      503,
    )
  }

  const [members, logs] = await Promise.all([
    services.db.loadMembers(),
    services.db.loadJoinerLogs(),
  ])

  const log = logs.find((l) => l.submission_id === submissionId)
  if (!log) {
    throw new JoinerInputError('Joiner record not found.', 404)
  }
  const member = members.find((m) => m.id === log.member_id)
  if (!member) {
    throw new JoinerInputError('Member record not found.', 404)
  }
  if (!log.google_account_created_at || !member['TBC Email']) {
    throw new JoinerInputError(
      'Google account has not been created for this joiner yet.',
      400,
    )
  }
  if (member.UUID) {
    throw new JoinerInputError(
      'Joiner has already signed in; reset the password in Google Admin console.',
      409,
    )
  }

  const clubEmail = normalizeEmail(member['TBC Email'])
  const currentPrivateEmail = normalizeEmail(member['Private Email'])
  const targetPrivateEmail = input.privateEmail?.trim()
    ? normalizeEmail(input.privateEmail)
    : currentPrivateEmail

  if (!targetPrivateEmail) {
    throw new JoinerInputError('Private email is missing for this joiner.', 400)
  }

  const freshPassword = generateStartingPassword()
  try {
    await services.googleAccounts.resetPasswordIfNeverSignedIn({
      email: clubEmail,
      memberId: member.id,
      password: freshPassword,
    })
  } catch (err) {
    if (err instanceof GoogleAccountAlreadySignedInError) {
      throw new JoinerInputError(
        'Joiner has already signed in; reset the password in Google Admin console.',
        409,
      )
    }
    if (err instanceof GoogleAccountOwnershipError) {
      throw new JoinerInputError(
        'Google account does not carry a matching joiner mark.',
        409,
      )
    }
    throw new JoinerInputError('Could not reset starting password.', 502)
  }

  if (targetPrivateEmail !== currentPrivateEmail) {
    await services.db.updateJoinerEntry({
      submissionId,
      privateEmail: targetPrivateEmail,
    })
  }

  const replyTo = resolveLeadershipReplyTo(members, input.actorEmail)
  try {
    await services.sendEmail({
      toEmail: targetPrivateEmail,
      firstName: firstNameFromMember(member.Name),
      clubEmail,
      startingPassword: freshPassword,
      replyTo,
    })
  } catch {
    return {
      submissionId,
      memberId: member.id,
      clubEmail,
      privateEmail: targetPrivateEmail,
      emailSent: false,
      error: 'Email not sent.',
    }
  }

  await services.db.markJoinerStep(submissionId, 'email_sent')
  return {
    submissionId,
    memberId: member.id,
    clubEmail,
    privateEmail: targetPrivateEmail,
    emailSent: true,
  }
}
