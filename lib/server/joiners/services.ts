import { SELF_SELECTABLE_DEPARTMENTS } from '@/lib/memberOptions'
import {
  createInMemorySecretProvider,
  createSupabaseVaultSecretProvider,
  defaultAdapterRegistry,
  getAccessVaultAdminClient,
  loadAccessProvisioningState,
  type AccessAdapter,
  type AccessDiff,
  type AccessDiffItem,
  type AccessProvisioningState,
  type ActualAccessRecord,
  type AdapterContext,
  type DesiredEntitlement,
  type PolicyMember,
  type ProvisioningResult,
  type SecretProvider,
  type StoredAccessRule,
  type SupabaseRpcClient,
  type SupabaseRulesClient,
} from '@/lib/server/access-provisioning'
import {
  createGoogleAccountClient,
  formatJoinerMark,
  GoogleAccountAlreadySignedInError,
  GoogleAccountOwnershipError,
  hasMatchingJoinerMark,
  isNeverSignedIn,
  resolveGoogleAccountCredentials,
  type CreateGoogleUserInput,
  type GoogleAccountClient,
  type GoogleAddressCheckResult,
  type GoogleDirectoryUserSummary,
  type ResetGooglePasswordInput,
} from './googleAccounts'
import {
  sendJoinerWelcomeEmail,
  type SendJoinerWelcomeEmailInput,
} from './email'

export const DEFAULT_JOINER_DOMAIN = 'tum-blockchain.com'

const ALLOWED_DEPARTMENTS = new Set<string>(SELF_SELECTABLE_DEPARTMENTS)

export interface JoinerMemberRecord extends PolicyMember {
  Name?: string | null
  'Private Email'?: string | null
  'University Email'?: string | null
  'TBC Email'?: string | null
  Phone?: string | null
  Uni?: string | null
  Degree?: string | null
  'Size Merch'?: string | null
  'Semester Joined'?: string | null
  Linkedin?: string | null
  GitHub?: string | null
  Telegram?: string | null
  Discord?: string | null
  Instagram?: string | null
  Twitter?: string | null
  UUID?: string | null
}

export interface JoinerLogRecord {
  submission_id: string
  member_id: number
  created_by: number | null
  created_at: string
  google_account_created_at: string | null
  last_email_sent_at: string | null
  last_email_sent_by: number | null
  access_granted_at: string | null
}

export interface CreateJoinerEntryPayload {
  Name: string
  Department: string
  Phone: string
  Uni: string
  Degree: string
  'Size Merch': string
  'Semester Joined': string
  'TBC Email': string
  'Private Email': string
  'University Email': string
  Linkedin?: string | null
  GitHub?: string | null
  Telegram?: string | null
  Discord?: string | null
  Instagram?: string | null
  Twitter?: string | null
}

export interface CreateJoinerEntryResult {
  member_id: number
  submission_id: string
  created: boolean
}

export interface UpdateJoinerEntryInput {
  submissionId: string
  tbcEmail?: string | null
  clearTbcEmail?: boolean
  privateEmail?: string | null
  department?: string | null
}

export type JoinerStepName =
  | 'google_account_created'
  | 'email_sent'
  | 'access_granted'

export interface JoinerDbPort {
  loadMembers(): Promise<JoinerMemberRecord[]>
  loadJoinerLogs(): Promise<JoinerLogRecord[]>
  loadProvisioningState(): Promise<AccessProvisioningState>
  createJoinerEntry(
    submissionId: string,
    member: CreateJoinerEntryPayload,
  ): Promise<CreateJoinerEntryResult>
  updateJoinerEntry(input: UpdateJoinerEntryInput): Promise<JoinerLogRecord>
  markJoinerStep(
    submissionId: string,
    step: JoinerStepName,
  ): Promise<JoinerLogRecord>
}

export type JoinerEmailSender = (
  input: SendJoinerWelcomeEmailInput,
) => Promise<{ messageId?: string }>

export interface JoinerServices {
  db: JoinerDbPort
  googleAccounts: GoogleAccountClient | null
  googleAdapter: AccessAdapter
  tallyAdapter: AccessAdapter
  secrets: SecretProvider
  sendEmail: JoinerEmailSender
  domain: string
  sleep?: (ms: number) => Promise<void>
  retryDelaysMs?: readonly number[]
}

export const FAKE_DEV_LEADER_MEMBER: JoinerMemberRecord = {
  id: 9001,
  Name: 'Lead Example',
  Role: 'Board Member',
  Status: 'Active',
  Department: 'IT & Development',
  'TBC Email': 'head.it@tum-blockchain.com',
  'Private Email': 'head.it@example.invalid',
  'University Email': 'head.it@tum.de',
}

/**
 * Fake services switch for local dev/browser testing only.
 * Impossible to enable when NODE_ENV or VERCEL_ENV is "production".
 */
export function isJoinerFakeModeEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  if (env.NODE_ENV === 'production' || env.VERCEL_ENV === 'production') {
    return false
  }
  return env.JOINER_FUNNEL_FAKE_SERVICES === 'true'
}

export interface FakeJoinerSentEmailMeta {
  toEmail: string
  clubEmail: string
  replyTo: string[]
  sentAt: string
}

export interface FakeJoinerState {
  nextMemberId: number
  members: JoinerMemberRecord[]
  logs: Map<string, JoinerLogRecord>
  rules: StoredAccessRule[]
  googleUsers: Map<string, GoogleDirectoryUserSummary>
  googleAliases: Map<string, string>
  googleGroups: Map<string, Set<string>>
  tallyUsers: Set<string>
  sentEmails: FakeJoinerSentEmailMeta[]
}

const FAKE_STATE_KEY = '__tbc_joiner_fake_state__'

function normalizeEmail(value: string | null | undefined): string {
  return typeof value === 'string' ? value.trim().toLowerCase() : ''
}

function buildSeededFakeRules(): StoredAccessRule[] {
  const mk = (
    id: string,
    platform_id: string,
    subject_type: StoredAccessRule['subject_type'],
    subject_value: string,
    target_role: string | null,
    metadata: Record<string, unknown> = {},
  ): StoredAccessRule => ({
    id,
    platform_id,
    subject_type,
    subject_value,
    target_role,
    metadata,
    enabled: true,
    version: 1,
  })

  return [
    mk('gw-default', 'google-workspace', 'default', '*', 'MEMBER', {
      groups: ['members@tum-blockchain.com'],
      preserveUserAccounts: true,
    }),
    mk('gw-it', 'google-workspace', 'department', 'IT & Development', 'MEMBER', {
      groups: ['it@tum-blockchain.com'],
      preserveUserAccounts: true,
    }),
    mk('gw-mkt', 'google-workspace', 'department', 'Marketing', 'MEMBER', {
      groups: ['marketing@tum-blockchain.com'],
      preserveUserAccounts: true,
    }),
    mk('gw-ind', 'google-workspace', 'department', 'Industry', 'MEMBER', {
      groups: ['industry@tum-blockchain.com'],
      preserveUserAccounts: true,
    }),
    mk('gw-lf', 'google-workspace', 'department', 'Legal & Finance', 'MEMBER', {
      groups: ['legalfinance@tum-blockchain.com'],
      preserveUserAccounts: true,
    }),
    mk('gw-rel', 'google-workspace', 'department', 'External Relations', 'MEMBER', {
      groups: ['relations@tum-blockchain.com'],
      preserveUserAccounts: true,
    }),
    mk('gw-res', 'google-workspace', 'department', 'Research', 'MEMBER', {
      groups: ['research@tum-blockchain.com'],
      preserveUserAccounts: true,
    }),
    mk('gw-w3t', 'google-workspace', 'department', 'Web3 Talents', 'MEMBER', {
      groups: ['web3talents@tum-blockchain.com'],
      preserveUserAccounts: true,
    }),
    mk('tally-default', 'tally', 'default', '*', 'member', { allowAdvisors: true }),
    mk('notion-default', 'notion', 'default', '*', 'teamspace_member', {
      allowAdvisors: true,
    }),
  ]
}

function createInitialFakeState(): FakeJoinerState {
  const googleUsers = new Map<string, GoogleDirectoryUserSummary>()
  googleUsers.set('head.it@tum-blockchain.com', {
    id: 'g-9001',
    primaryEmail: 'head.it@tum-blockchain.com',
    lastLoginTime: '2026-11-01T10:00:00.000Z',
  })
  googleUsers.set('president.example@tum-blockchain.com', {
    id: 'g-9002',
    primaryEmail: 'president.example@tum-blockchain.com',
    lastLoginTime: '2026-11-01T10:00:00.000Z',
  })
  googleUsers.set('vp.example@tum-blockchain.com', {
    id: 'g-9003',
    primaryEmail: 'vp.example@tum-blockchain.com',
    lastLoginTime: '2026-11-01T10:00:00.000Z',
  })
  googleUsers.set('eva.test@tum-blockchain.com', {
    id: 'g-9004',
    primaryEmail: 'eva.test@tum-blockchain.com',
    lastLoginTime: '2026-11-01T10:00:00.000Z',
  })
  // Unmarked pre-existing account to exercise address_taken collision
  googleUsers.set('max.sample@tum-blockchain.com', {
    id: 'g-9099',
    primaryEmail: 'max.sample@tum-blockchain.com',
    lastLoginTime: '2026-10-01T08:00:00.000Z',
  })

  const googleGroups = new Map<string, Set<string>>([
    ['members@tum-blockchain.com', new Set(['eva.test@tum-blockchain.com'])],
    ['board@tum-blockchain.com', new Set(['head.it@tum-blockchain.com'])],
    ['it@tum-blockchain.com', new Set(['head.it@tum-blockchain.com'])],
    ['marketing@tum-blockchain.com', new Set()],
    ['industry@tum-blockchain.com', new Set()],
    ['legalfinance@tum-blockchain.com', new Set()],
    ['relations@tum-blockchain.com', new Set()],
    ['web3talents@tum-blockchain.com', new Set()],
    // Deliberately omit research@tum-blockchain.com so missing-group by-hand is exercised
  ])

  return {
    nextMemberId: 10000,
    members: [
      { ...FAKE_DEV_LEADER_MEMBER },
      {
        id: 9002,
        Name: 'Pat President',
        Role: 'Board Member',
        Status: 'Active',
        Department: 'President',
        'TBC Email': 'president.example@tum-blockchain.com',
        'Private Email': 'pat.pres@example.invalid',
        'University Email': 'pat.pres@tum.de',
      },
      {
        id: 9003,
        Name: 'Val Vice',
        Role: 'Board Member',
        Status: 'Active',
        Department: 'Vice President',
        'TBC Email': 'vp.example@tum-blockchain.com',
        'Private Email': 'val.vp@example.invalid',
        'University Email': 'val.vp@tum.de',
      },
      {
        id: 9004,
        Name: 'Eva Test',
        Role: 'Core Member',
        Status: 'Active',
        Department: 'Research',
        'TBC Email': 'eva.test@tum-blockchain.com',
        'Private Email': 'eva.test@example.invalid',
        'University Email': 'eva.test@tum.de',
        UUID: '00000000-0000-0000-0000-000000009004',
      },
    ],
    logs: new Map(),
    rules: buildSeededFakeRules(),
    googleUsers,
    googleAliases: new Map(),
    googleGroups,
    tallyUsers: new Set(['eva.test@tum-blockchain.com']),
    sentEmails: [],
  }
}

export function getFakeJoinerState(): FakeJoinerState {
  const host = globalThis as Record<string, unknown>
  if (!host[FAKE_STATE_KEY]) {
    host[FAKE_STATE_KEY] = createInitialFakeState()
  }
  return host[FAKE_STATE_KEY] as FakeJoinerState
}

export function resetFakeJoinerServices(): void {
  const host = globalThis as Record<string, unknown>
  host[FAKE_STATE_KEY] = createInitialFakeState()
}

export function createFakeJoinerServices(): JoinerServices {
  const state = getFakeJoinerState()

  const db: JoinerDbPort = {
    async loadMembers() {
      return state.members.map((m) => ({ ...m }))
    },
    async loadJoinerLogs() {
      return [...state.logs.values()].map((l) => ({ ...l }))
    },
    async loadProvisioningState() {
      return {
        rules: state.rules.map((r) => ({ ...r, metadata: { ...r.metadata } })),
        grants: [],
      }
    },
    async createJoinerEntry(submissionId, member) {
      const trimmedSub = submissionId.trim()
      if (!trimmedSub) throw new Error('submission_id is required.')
      const existing = state.logs.get(trimmedSub)
      if (existing) {
        return {
          member_id: existing.member_id,
          submission_id: existing.submission_id,
          created: false,
        }
      }
      if (!ALLOWED_DEPARTMENTS.has(member.Department.trim())) {
        throw new Error(`Invalid department "${member.Department}".`)
      }
      const emailsToCheck = [
        normalizeEmail(member['TBC Email']),
        normalizeEmail(member['Private Email']),
        normalizeEmail(member['University Email']),
      ].filter(Boolean)
      for (const m of state.members) {
        const mEmails = [
          normalizeEmail(m['TBC Email']),
          normalizeEmail(m['Private Email']),
          normalizeEmail(m['University Email']),
        ]
        if (emailsToCheck.some((e) => mEmails.includes(e))) {
          throw new Error('A member with that email address already exists.')
        }
      }
      const id = state.nextMemberId++
      const row: JoinerMemberRecord = {
        id,
        Name: member.Name.trim(),
        Role: 'Core Member',
        Status: 'Active',
        Department: member.Department.trim(),
        Phone: member.Phone,
        Uni: member.Uni,
        Degree: member.Degree,
        'Size Merch': member['Size Merch'],
        'Semester Joined': member['Semester Joined'],
        'TBC Email': normalizeEmail(member['TBC Email']),
        'Private Email': normalizeEmail(member['Private Email']),
        'University Email': normalizeEmail(member['University Email']),
        Linkedin: member.Linkedin ?? null,
        GitHub: member.GitHub ?? null,
        Telegram: member.Telegram ?? null,
        Discord: member.Discord ?? null,
        Instagram: member.Instagram ?? null,
        Twitter: member.Twitter ?? null,
        UUID: null,
      }
      state.members.push(row)
      state.logs.set(trimmedSub, {
        submission_id: trimmedSub,
        member_id: id,
        created_by: FAKE_DEV_LEADER_MEMBER.id,
        created_at: new Date().toISOString(),
        google_account_created_at: null,
        last_email_sent_at: null,
        last_email_sent_by: null,
        access_granted_at: null,
      })
      return { member_id: id, submission_id: trimmedSub, created: true }
    },
    async updateJoinerEntry(input) {
      const log = state.logs.get(input.submissionId.trim())
      if (!log) throw new Error('Joiner log entry not found.')
      const member = state.members.find((m) => m.id === log.member_id)
      if (!member) throw new Error('Joiner member record not found.')

      if (input.clearTbcEmail || input.tbcEmail !== undefined) {
        if (log.google_account_created_at) {
          throw new Error(
            'Club email cannot be changed after the Google account exists.',
          )
        }
        if (input.clearTbcEmail) {
          member['TBC Email'] = null
        } else if (input.tbcEmail !== null && input.tbcEmail !== undefined) {
          const norm = normalizeEmail(input.tbcEmail)
          if (!norm) throw new Error('Club email must be non-empty.')
          if (
            state.members.some(
              (m) => m.id !== member.id && normalizeEmail(m['TBC Email']) === norm,
            )
          ) {
            throw new Error('Club email already belongs to another member.')
          }
          member['TBC Email'] = norm
        }
      }

      if (input.privateEmail !== undefined && input.privateEmail !== null) {
        if (member.UUID) {
          throw new Error(
            'Private email cannot be changed after the joiner has signed in.',
          )
        }
        const norm = normalizeEmail(input.privateEmail)
        if (!norm) throw new Error('Private email must be non-empty.')
        if (
          state.members.some(
            (m) =>
              m.id !== member.id && normalizeEmail(m['Private Email']) === norm,
          )
        ) {
          throw new Error('Private email already belongs to another member.')
        }
        member['Private Email'] = norm
      }

      if (input.department !== undefined && input.department !== null) {
        if (log.access_granted_at) {
          throw new Error(
            'Department cannot be changed here after access has been granted.',
          )
        }
        const dept = input.department.trim()
        if (!ALLOWED_DEPARTMENTS.has(dept)) {
          throw new Error(`Invalid department "${dept}".`)
        }
        member.Department = dept
      }

      return { ...log }
    },
    async markJoinerStep(submissionId, step) {
      const log = state.logs.get(submissionId.trim())
      if (!log) throw new Error('Joiner log entry not found.')
      const now = new Date().toISOString()
      if (step === 'google_account_created') {
        log.google_account_created_at ??= now
      } else if (step === 'email_sent') {
        log.last_email_sent_at = now
        log.last_email_sent_by = FAKE_DEV_LEADER_MEMBER.id
      } else if (step === 'access_granted') {
        log.access_granted_at ??= now
      } else {
        throw new Error(`Unsupported step "${step}".`)
      }
      return { ...log }
    },
  }

  const googleAccounts: GoogleAccountClient = {
    async checkAddressAvailability(email): Promise<GoogleAddressCheckResult> {
      const norm = normalizeEmail(email)
      const direct = state.googleUsers.get(norm)
      if (direct) return { status: 'user', user: { ...direct } }
      const aliasTarget = state.googleAliases.get(norm)
      if (aliasTarget) {
        const user = state.googleUsers.get(aliasTarget)
        if (user) return { status: 'alias', user: { ...user } }
      }
      if (state.googleGroups.has(norm)) return { status: 'group' }
      return { status: 'free' }
    },
    async createUser(input: CreateGoogleUserInput) {
      const norm = normalizeEmail(input.primaryEmail)
      if (state.googleUsers.has(norm) || state.googleAliases.has(norm)) {
        throw new Error('Google user already exists.')
      }
      const user: GoogleDirectoryUserSummary = {
        id: `g-${input.memberId}`,
        primaryEmail: norm,
        name: {
          givenName: input.givenName,
          familyName: input.familyName,
          fullName: `${input.givenName} ${input.familyName}`,
        },
        changePasswordAtNextLogin: true,
        lastLoginTime: '1970-01-01T00:00:00.000Z',
        externalIds: [
          { value: formatJoinerMark(input.memberId), type: 'organization' },
        ],
      }
      state.googleUsers.set(norm, user)
      return { ...user }
    },
    async resetPasswordIfNeverSignedIn(input: ResetGooglePasswordInput) {
      const norm = normalizeEmail(input.email)
      const user = state.googleUsers.get(norm)
      if (!user || !hasMatchingJoinerMark(user, input.memberId)) {
        throw new GoogleAccountOwnershipError(norm, input.memberId)
      }
      if (!isNeverSignedIn(user)) {
        throw new GoogleAccountAlreadySignedInError(norm, user.lastLoginTime)
      }
      user.changePasswordAtNextLogin = true
      return { ...user }
    },
    async groupExists(groupEmail: string) {
      return state.googleGroups.has(normalizeEmail(groupEmail))
    },
  }

  const googleAdapter: AccessAdapter = {
    id: 'google-workspace',
    displayName: 'Google Workspace (Fake)',
    mode: 'automated',
    identityKey: 'email',
    requiredSecrets: [],
    capabilities: {
      canList: true,
      canGrant: true,
      canRevoke: true,
      canUpdateRole: true,
      supportsDryRun: true,
    },
    async listAccess(): Promise<ActualAccessRecord[]> {
      const records: ActualAccessRecord[] = []
      for (const [group, members] of state.googleGroups.entries()) {
        for (const member of members) {
          records.push({
            externalId: `${group}:${member}`,
            email: `${member}|${group}`,
            role: 'MEMBER',
            status: 'active',
          })
        }
      }
      return records
    },
    async dryRunDiff(): Promise<AccessDiff> {
      return {
        adapterId: 'google-workspace',
        generatedAt: new Date().toISOString(),
        toGrant: [],
        toRevoke: [],
        toUpdate: [],
        manualTasks: [],
        unchangedCount: 0,
        unmappedIdentities: [],
        protectedSkipped: [],
      }
    },
    async grantAccess(
      items: AccessDiffItem[],
      ctx: AdapterContext,
    ): Promise<ProvisioningResult[]> {
      if (ctx.dryRun) {
        return items.map((item) => ({
          adapterId: 'google-workspace',
          action: item.action,
          identifier: item.identifier,
          outcome: 'skipped',
        }))
      }
      return items.map((item) => {
        const [memberEmail, groupEmail] = item.identifier.split('|')
        const group = state.googleGroups.get(normalizeEmail(groupEmail))
        if (!group) {
          return {
            adapterId: 'google-workspace',
            action: item.action,
            identifier: item.identifier,
            outcome: 'failed',
            details: `Group ${groupEmail} not found (404).`,
          }
        }
        const normMember = normalizeEmail(memberEmail)
        if (group.has(normMember)) {
          return {
            adapterId: 'google-workspace',
            action: item.action,
            identifier: item.identifier,
            outcome: 'skipped',
            details: 'Already a member.',
          }
        }
        group.add(normMember)
        return {
          adapterId: 'google-workspace',
          action: item.action,
          identifier: item.identifier,
          outcome: 'applied',
        }
      })
    },
    async revokeAccess(): Promise<ProvisioningResult[]> {
      throw new Error('revokeAccess must never be called by the joiner funnel.')
    },
  }

  const tallyAdapter: AccessAdapter = {
    id: 'tally',
    displayName: 'Tally Forms (Fake)',
    mode: 'automated',
    identityKey: 'email',
    requiredSecrets: [{ name: 'tally.api_key', description: 'Tally API key', required: true }],
    capabilities: {
      canList: true,
      canGrant: true,
      canRevoke: true,
      canUpdateRole: false,
      supportsDryRun: true,
    },
    async listAccess(): Promise<ActualAccessRecord[]> {
      return [...state.tallyUsers].map((email) => ({
        externalId: `user:${email}`,
        email,
        role: 'member',
        status: 'active',
      }))
    },
    async dryRunDiff(desired: DesiredEntitlement[]): Promise<AccessDiff> {
      const toGrant: AccessDiffItem[] = []
      let unchangedCount = 0
      for (const entry of desired) {
        const norm = normalizeEmail(entry.email)
        if (!norm) continue
        if (state.tallyUsers.has(norm)) {
          unchangedCount += 1
        } else {
          toGrant.push({
            action: 'grant',
            memberId: entry.memberId,
            identifier: norm,
            desiredRole: 'member',
            reason: 'Grant Tally workspace access',
          })
        }
      }
      return {
        adapterId: 'tally',
        generatedAt: new Date().toISOString(),
        toGrant,
        toRevoke: [],
        toUpdate: [],
        manualTasks: [],
        unchangedCount,
        unmappedIdentities: [],
        protectedSkipped: [],
      }
    },
    async grantAccess(
      items: AccessDiffItem[],
      ctx: AdapterContext,
    ): Promise<ProvisioningResult[]> {
      if (ctx.dryRun) {
        return items.map((item) => ({
          adapterId: 'tally',
          action: item.action,
          identifier: item.identifier,
          outcome: 'skipped',
        }))
      }
      return items.map((item) => {
        const norm = normalizeEmail(item.identifier)
        if (state.tallyUsers.has(norm)) {
          return {
            adapterId: 'tally',
            action: item.action,
            identifier: item.identifier,
            outcome: 'skipped',
          }
        }
        state.tallyUsers.add(norm)
        return {
          adapterId: 'tally',
          action: item.action,
          identifier: item.identifier,
          outcome: 'applied',
        }
      })
    },
    async revokeAccess(): Promise<ProvisioningResult[]> {
      throw new Error('revokeAccess must never be called by the joiner funnel.')
    },
  }

  const secrets = createInMemorySecretProvider({
    'tally.api_key': 'tly-fake-local-test-key',
  })

  const sendEmail: JoinerEmailSender = async (input) => {
    // Never store passwords or email text even in fake state.
    state.sentEmails.push({
      toEmail: normalizeEmail(input.toEmail),
      clubEmail: normalizeEmail(input.clubEmail),
      replyTo: [...input.replyTo],
      sentAt: new Date().toISOString(),
    })
    return { messageId: `fake-msg-${state.sentEmails.length}` }
  }

  return {
    db,
    googleAccounts,
    googleAdapter,
    tallyAdapter,
    secrets,
    sendEmail,
    domain: DEFAULT_JOINER_DOMAIN,
    sleep: async () => {},
    retryDelaysMs: [0],
  }
}

const JOINER_MEMBER_SELECT =
  'id, Name, Role, Status, Department, Phone, Uni, Degree, "Size Merch", "Semester Joined", "TBC Email", "Private Email", "University Email", Linkedin, GitHub, Telegram, Discord, Instagram, Twitter, UUID'

const JOINER_LOG_SELECT =
  'submission_id, member_id, created_by, created_at, google_account_created_at, last_email_sent_at, last_email_sent_by, access_granted_at'

interface MinimalSupabaseClient {
  from(table: string): {
    select(columns: string): PromiseLike<{ data: unknown[] | null; error: { message: string } | null }>
  }
  rpc(
    fn: string,
    args?: Record<string, unknown>,
  ): PromiseLike<{ data: unknown; error: { message: string } | null }>
}

export async function createLiveJoinerServices(
  client: unknown,
): Promise<JoinerServices> {
  const sb = client as MinimalSupabaseClient
  const vault = getAccessVaultAdminClient()
  const secrets: SecretProvider = vault
    ? createSupabaseVaultSecretProvider({
        rpcClient: vault as unknown as SupabaseRpcClient,
        allowEnvFallback: false,
        cacheTtlMs: 60_000,
      })
    : createInMemorySecretProvider()

  const googleConfig = await resolveGoogleAccountCredentials(secrets)
  const googleAccounts = googleConfig
    ? createGoogleAccountClient(googleConfig.credentials)
    : null
  const domain = googleConfig?.domain || DEFAULT_JOINER_DOMAIN

  const db: JoinerDbPort = {
    async loadMembers() {
      const { data, error } = await sb
        .from('members_main')
        .select(JOINER_MEMBER_SELECT)
      if (error) throw new Error('Could not load members.')
      return (data ?? []) as JoinerMemberRecord[]
    },
    async loadJoinerLogs() {
      const { data, error } = await sb
        .from('joiner_log')
        .select(JOINER_LOG_SELECT)
      if (error) throw new Error('Could not load joiner log.')
      return (data ?? []) as JoinerLogRecord[]
    },
    async loadProvisioningState() {
      return loadAccessProvisioningState(client as SupabaseRulesClient)
    },
    async createJoinerEntry(submissionId, member) {
      const { data, error } = await sb.rpc('create_joiner_entry', {
        p_submission_id: submissionId,
        p_member: member,
      })
      if (error) throw new Error('Could not create joiner database entry.')
      const row = Array.isArray(data) ? data[0] : data
      if (!row || typeof (row as CreateJoinerEntryResult).member_id !== 'number') {
        throw new Error('Unexpected response from create_joiner_entry.')
      }
      return row as CreateJoinerEntryResult
    },
    async updateJoinerEntry(input) {
      const { data, error } = await sb.rpc('update_joiner_entry', {
        p_submission_id: input.submissionId,
        p_tbc_email: input.tbcEmail ?? null,
        p_clear_tbc_email: input.clearTbcEmail === true,
        p_private_email: input.privateEmail ?? null,
        p_department: input.department ?? null,
      })
      if (error) throw new Error('Could not update joiner entry.')
      return data as JoinerLogRecord
    },
    async markJoinerStep(submissionId, step) {
      const { data, error } = await sb.rpc('mark_joiner_step', {
        p_submission_id: submissionId,
        p_step: step,
      })
      if (error) throw new Error('Could not update joiner step status.')
      return data as JoinerLogRecord
    },
  }

  return {
    db,
    googleAccounts,
    googleAdapter: defaultAdapterRegistry.require('google-workspace'),
    tallyAdapter: defaultAdapterRegistry.require('tally'),
    secrets,
    sendEmail: sendJoinerWelcomeEmail,
    domain,
  }
}

export async function resolveJoinerServices(
  client: unknown,
): Promise<JoinerServices> {
  if (isJoinerFakeModeEnabled()) {
    return createFakeJoinerServices()
  }
  return createLiveJoinerServices(client)
}
