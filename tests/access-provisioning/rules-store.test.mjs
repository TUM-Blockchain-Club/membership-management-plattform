import assert from 'node:assert/strict'
import test, { describe } from 'node:test'
import { loadProvisioningModule } from './contract.helper.mjs'

const {
  evaluateEntitlementsFromStoredRules,
  loadAccessProvisioningState,
  computeAccessDiff,
} = loadProvisioningModule('index.ts')

function makeRule(
  platform_id,
  subject_type,
  subject_value,
  target_role,
  metadata = {},
  overrides = {},
) {
  return {
    id: `rule-${platform_id}-${subject_type}-${subject_value}`,
    platform_id,
    subject_type,
    subject_value,
    target_role,
    metadata,
    enabled: true,
    version: 1,
    ...overrides,
  }
}

function makeGrant(
  member_id,
  platform_id,
  role = null,
  metadata = {},
  overrides = {},
) {
  return {
    id: `grant-${member_id}-${platform_id}`,
    member_id,
    platform_id,
    role,
    metadata,
    active: true,
    expires_at: null,
    ...overrides,
  }
}

const SEEDED_TBC_RULES = [
  // GitHub
  makeRule('github', 'default', '*', null, { basePermission: 'none' }),
  makeRule('github', 'governance_role', 'head_of_it', 'admin'),
  makeRule('github', 'governance_role', 'president', 'admin'),
  makeRule('github', 'governance_role', 'vice_president', 'admin'),
  makeRule('github', 'explicit_grant', '*', 'member', { teams: ['members'] }),

  // Vercel (Vaultwarden-backed)
  makeRule('vercel', 'default', '*', null, {
    backedBy: 'vaultwarden',
    collection: 'vercel',
  }),
  makeRule('vercel', 'governance_role', 'head_of_it', 'vaultwarden_collection_member', {
    backedBy: 'vaultwarden',
    collection: 'vercel',
  }),
  makeRule('vercel', 'governance_role', 'president', 'vaultwarden_collection_member', {
    backedBy: 'vaultwarden',
    collection: 'vercel',
  }),
  makeRule('vercel', 'governance_role', 'vice_president', 'vaultwarden_collection_member', {
    backedBy: 'vaultwarden',
    collection: 'vercel',
  }),
  makeRule('vercel', 'explicit_grant', '*', 'vaultwarden_collection_member', {
    backedBy: 'vaultwarden',
    collection: 'vercel',
  }),

  // Vaultwarden
  makeRule('vaultwarden', 'default', '*', null),
  makeRule('vaultwarden', 'governance_role', 'head_of_it', 'admin'),
  makeRule('vaultwarden', 'governance_role', 'president', 'admin'),
  makeRule('vaultwarden', 'governance_role', 'vice_president', 'admin'),
  makeRule('vaultwarden', 'explicit_grant', '*', 'user', { collections: [] }),

  // Supabase
  makeRule('supabase', 'default', '*', null),
  makeRule('supabase', 'governance_role', 'head_of_it', 'Administrator'),
  makeRule('supabase', 'governance_role', 'president', 'Administrator'),
  makeRule('supabase', 'governance_role', 'vice_president', 'Administrator'),
  makeRule('supabase', 'explicit_grant', '*', 'Developer'),

  // Mailgun (Head of IT ONLY by default)
  makeRule('mailgun', 'default', '*', null),
  makeRule('mailgun', 'governance_role', 'head_of_it', 'admin'),
  makeRule('mailgun', 'governance_role', 'president', null, {
    canGrantOthers: true,
  }),
  makeRule('mailgun', 'governance_role', 'vice_president', null, {
    canGrantOthers: true,
  }),
  makeRule('mailgun', 'explicit_grant', '*', 'developer'),

  // Plausible
  makeRule('plausible', 'default', '*', null),
  makeRule('plausible', 'governance_role', 'head_of_it', 'admin'),
  makeRule('plausible', 'governance_role', 'president', 'admin'),
  makeRule('plausible', 'governance_role', 'vice_president', 'admin'),
  makeRule('plausible', 'explicit_grant', '*', 'viewer'),

  // Google Workspace
  makeRule('google-workspace', 'default', '*', 'MEMBER', {
    groups: ['members@tum-blockchain.com'],
    preserveUserAccounts: true,
  }),
  makeRule('google-workspace', 'governance_role', 'head_of_it', 'MEMBER', {
    groups: ['members@tum-blockchain.com', 'board@tum-blockchain.com'],
    preserveUserAccounts: true,
  }),
  makeRule('google-workspace', 'governance_role', 'board_member', 'MEMBER', {
    groups: ['members@tum-blockchain.com', 'board@tum-blockchain.com'],
    preserveUserAccounts: true,
  }),
  makeRule('google-workspace', 'department', 'IT & Development', 'MEMBER', {
    groups: ['it@tum-blockchain.com'],
    allowAdvisors: true,
    preserveUserAccounts: true,
  }),
  makeRule('google-workspace', 'department', 'Marketing', 'MEMBER', {
    groups: ['marketing@tum-blockchain.com'],
    allowAdvisors: true,
    preserveUserAccounts: true,
  }),
  makeRule('google-workspace', 'department', 'Research', 'MEMBER', {
    groups: ['research@tum-blockchain.com'],
    allowAdvisors: true,
    preserveUserAccounts: true,
  }),

  // Notion
  makeRule('notion', 'default', '*', null),
  makeRule('notion', 'governance_role', 'head_of_it', 'board_group'),
  makeRule('notion', 'governance_role', 'president', 'board_group'),
  makeRule('notion', 'governance_role', 'vice_president', 'board_group'),
  makeRule('notion', 'governance_role', 'board_member', 'board_group'),
  makeRule('notion', 'explicit_grant', '*', 'teamspace_member', {
    teamspaces: [],
  }),
]

const SAMPLE_MEMBERS = [
  {
    id: 1,
    'TBC Email': 'head-of-it@tum-blockchain.com',
    Status: 'Active',
    Role: 'Board Member',
    Department: 'IT & Development',
    GitHub: 'tbc-head-it',
  },
  {
    id: 2,
    'TBC Email': 'president@tum-blockchain.com',
    Status: 'Active',
    Role: 'Board Member',
    Department: 'President',
    GitHub: 'tbc-president',
  },
  {
    id: 3,
    'TBC Email': 'vp@tum-blockchain.com',
    Status: 'Active',
    Role: 'Board Member',
    Department: 'Vice President',
    GitHub: 'tbc-vp',
  },
  {
    id: 4,
    'TBC Email': 'board-mkt@tum-blockchain.com',
    Status: 'Active',
    Role: 'Board Member',
    Department: 'Marketing',
    GitHub: 'board-mkt',
  },
  {
    id: 5,
    'TBC Email': 'it-dev@tum-blockchain.com',
    Status: 'Active',
    Role: 'Core Member',
    Department: 'IT & Development, Research',
    GitHub: '@it-dev',
  },
  {
    id: 6,
    'TBC Email': 'brain-user@tum-blockchain.com',
    Status: 'Active',
    Role: 'Core Member',
    Department: 'Research',
    GitHub: 'brain-researcher',
  },
  {
    id: 7,
    'TBC Email': 'passive@tum-blockchain.com',
    Status: 'Passive',
    Role: 'Core Member',
    Department: 'IT & Development',
    GitHub: 'passive-dev',
  },
  {
    id: 8,
    'TBC Email': 'left-lead@tum-blockchain.com',
    Status: 'Left',
    Role: 'Board Member',
    Department: 'IT & Development',
    GitHub: 'left-lead',
  },
  {
    id: 9,
    'TBC Email': 'kicked@tum-blockchain.com',
    Status: 'Kicked out',
    Role: 'Core Member',
    Department: 'Marketing',
    GitHub: 'kicked-user',
  },
]

function createMockSupabaseRulesClient({
  rules = [],
  grants = [],
  rulesError = null,
  grantsError = null,
} = {}) {
  const queries = []

  const makeBuilder = (table, sourceRows, error) => {
    const filters = []
    const builder = {
      eq(column, value) {
        filters.push({ column, value })
        return builder
      },
      then(resolve, reject) {
        queries.push({ table, filters: [...filters] })
        if (error) {
          return Promise.resolve({ data: null, error }).then(resolve, reject)
        }
        const filtered = sourceRows.filter((row) =>
          filters.every((f) => row[f.column] === f.value),
        )
        return Promise.resolve({ data: filtered, error: null }).then(
          resolve,
          reject,
        )
      },
    }
    return builder
  }

  return {
    queries,
    client: {
      from(table) {
        return {
          select() {
            if (table === 'access_provisioning_rules') {
              return makeBuilder(table, rules, rulesError)
            }
            if (table === 'access_provisioning_grants') {
              return makeBuilder(table, grants, grantsError)
            }
            throw new Error(`Unexpected table: ${table}`)
          },
        }
      },
    },
  }
}

describe('loadAccessProvisioningState', () => {
  test('loads enabled rules and active grants (optionally scoped to platformId) and normalizes null metadata', async () => {
    const mock = createMockSupabaseRulesClient({
      rules: [
        ...SEEDED_TBC_RULES,
        makeRule('github', 'department', 'Marketing', 'member', null, {
          enabled: false,
        }),
      ],
      grants: [
        makeGrant(5, 'github', null, null),
        makeGrant(4, 'supabase', 'Developer', { note: 'marketing' }),
        makeGrant(6, 'github', 'member', {}, { active: false }),
      ],
    })

    const allState = await loadAccessProvisioningState(mock.client)
    assert.equal(allState.rules.length, SEEDED_TBC_RULES.length)
    assert.equal(allState.grants.length, 2)
    assert.deepEqual(allState.grants[0].metadata, {})

    const githubState = await loadAccessProvisioningState(mock.client, 'GitHub')
    assert.equal(githubState.rules.length, 5)
    assert.ok(githubState.rules.every((r) => r.platform_id === 'github'))
    assert.equal(githubState.grants.length, 1)
    assert.equal(githubState.grants[0].member_id, 5)
  })

  test('throws descriptive errors when Supabase rule or grant queries fail', async () => {
    const rulesFail = createMockSupabaseRulesClient({
      rulesError: { message: 'permission denied for table access_provisioning_rules' },
    })
    await assert.rejects(
      () => loadAccessProvisioningState(rulesFail.client),
      /Failed to load access_provisioning_rules: permission denied/,
    )

    const grantsFail = createMockSupabaseRulesClient({
      grantsError: { message: 'connection refused' },
    })
    await assert.rejects(
      () => loadAccessProvisioningState(grantsFail.client),
      /Failed to load access_provisioning_grants: connection refused/,
    )
  })
})

describe('evaluateEntitlementsFromStoredRules', () => {
  test('notion uses the university email when one is stored, other platforms keep the club email', () => {
    const member = { ...SAMPLE_MEMBERS[1], 'University Email': 'president@tum.de' }
    const emailFor = (platform) =>
      evaluateEntitlementsFromStoredRules(
        [member],
        [makeRule(platform, 'default', '*', 'member')],
        [],
        platform,
      )[0].email

    assert.equal(emailFor('notion'), 'president@tum.de')
    assert.equal(emailFor('tally'), 'president@tum-blockchain.com')
  })

  test('the default rule covers active members only; every other status has its own rule', () => {
    const members = [
      ...SAMPLE_MEMBERS,
      {
        id: 10,
        'TBC Email': 'advisor@tum-blockchain.com',
        Status: 'Advisor',
        Role: 'Ex-Core Member',
      },
    ]
    const idsFor = (rules) => evaluateEntitlementsFromStoredRules(members, rules, [], 'tally').map((e) => e.memberId)
    const everyone = makeRule('tally', 'default', '*', 'member')

    // The retired allowAdvisors flag no longer does anything.
    assert.deepEqual(idsFor([makeRule('tally', 'default', '*', 'member', { allowAdvisors: true })]), [1, 2, 3, 4, 5, 6])
    assert.deepEqual(idsFor([everyone, makeRule('tally', 'status', 'Advisor', 'member')]), [1, 2, 3, 4, 5, 6, 10])
    assert.deepEqual(idsFor([everyone, makeRule('tally', 'status', 'Passive', 'member')]), [1, 2, 3, 4, 5, 6, 7])
    // A seat or department rule never reaches a member who is not active.
    assert.deepEqual(idsFor([makeRule('tally', 'department', 'IT & Development', 'member')]), [1, 5])
  })

  test('evaluates seeded TBC rules identically to TBC governance policies (including Mailgun Head-of-IT-only default & GitHub members team)', () => {
    const grants = [
      makeGrant(5, 'github', null, {}), // inherits explicit_grant target_role='member' + teams=['members']
      makeGrant(4, 'github', null, {
        repoGrants: [{ repo: 'board', permission: 'push' }],
      }),
      makeGrant(6, 'github', 'outside_collaborator', {
        repoGrants: [{ repo: 'brain', permission: 'push' }],
      }),
      makeGrant(5, 'vercel'),
      makeGrant(5, 'vaultwarden', null, { collections: ['vercel', 'dns'] }),
      makeGrant(5, 'supabase'),
      makeGrant(2, 'mailgun', 'admin'), // President explicitly granted Mailgun
      makeGrant(5, 'mailgun'), // inherits 'developer'
    ]

    // GitHub
    const githubDesired = evaluateEntitlementsFromStoredRules(
      SAMPLE_MEMBERS,
      SEEDED_TBC_RULES,
      grants,
      'github',
    )
    assert.equal(githubDesired.find((e) => e.memberId === 1)?.targetRole, 'admin')
    assert.equal(githubDesired.find((e) => e.memberId === 2)?.targetRole, 'admin')
    assert.equal(githubDesired.find((e) => e.memberId === 3)?.targetRole, 'admin')

    const itDev = githubDesired.find((e) => e.memberId === 5)
    assert.equal(itDev?.targetRole, 'member')
    assert.equal(itDev?.externalHandle, 'it-dev')
    assert.deepEqual(itDev?.metadata?.teams, ['members'])

    const boardMkt = githubDesired.find((e) => e.memberId === 4)
    assert.equal(boardMkt?.targetRole, 'member')
    assert.deepEqual(boardMkt?.metadata?.teams, ['members'])
    assert.deepEqual(boardMkt?.metadata?.repoGrants, [
      { repo: 'board', permission: 'push' },
    ])

    // Brain user: outside_collaborator must NOT inherit `members` team from explicit_grant rule
    const brainUser = githubDesired.find((e) => e.memberId === 6)
    assert.equal(brainUser?.targetRole, 'outside_collaborator')
    assert.equal(brainUser?.metadata?.teams, undefined)
    assert.deepEqual(brainUser?.metadata?.repoGrants, [
      { repo: 'brain', permission: 'push' },
    ])

    // Mailgun without explicit grants: ONLY Head of IT
    const mailgunDefaultOnly = evaluateEntitlementsFromStoredRules(
      SAMPLE_MEMBERS,
      SEEDED_TBC_RULES,
      [],
      'mailgun',
    )
    assert.deepEqual(
      mailgunDefaultOnly.map((e) => ({
        memberId: e.memberId,
        targetRole: e.targetRole,
      })),
      [{ memberId: 1, targetRole: 'admin' }],
    )

    // Mailgun with explicit grants: Head of IT + explicitly granted President + IT dev
    const mailgunWithGrants = evaluateEntitlementsFromStoredRules(
      SAMPLE_MEMBERS,
      SEEDED_TBC_RULES,
      grants,
      'mailgun',
    )
    assert.deepEqual(
      mailgunWithGrants.map((e) => ({
        memberId: e.memberId,
        targetRole: e.targetRole,
      })),
      [
        { memberId: 1, targetRole: 'admin' },
        { memberId: 2, targetRole: 'admin' },
        { memberId: 5, targetRole: 'developer' },
      ],
    )

    // Vercel Vaultwarden-backed
    const vercelDesired = evaluateEntitlementsFromStoredRules(
      SAMPLE_MEMBERS,
      SEEDED_TBC_RULES,
      grants,
      'vercel',
    )
    assert.deepEqual(
      vercelDesired.map((e) => e.memberId),
      [1, 2, 3, 5],
    )
    assert.ok(
      vercelDesired.every(
        (e) =>
          e.targetRole === 'vaultwarden_collection_member' &&
          e.metadata?.backedBy === 'vaultwarden' &&
          e.metadata?.collection === 'vercel',
      ),
    )
  })

  test('dynamically reflects DB rule edits without code deploys (department rule, Plausible role update, and brand-new future tool "discord")', () => {
    // 1. Add a department rule in DB granting IT & Development members automatic Supabase Developer access
    const rulesWithItDept = [
      ...SEEDED_TBC_RULES,
      makeRule('supabase', 'department', 'IT & Development', 'Developer', {
        autoProvisioned: true,
      }),
    ]
    const supaDesired = evaluateEntitlementsFromStoredRules(
      SAMPLE_MEMBERS,
      rulesWithItDept,
      [],
      'supabase',
    )
    assert.equal(supaDesired.find((e) => e.memberId === 5)?.targetRole, 'Developer')
    assert.equal(
      supaDesired.find((e) => e.memberId === 5)?.metadata?.policySource,
      'department_rule',
    )
    // Passive IT member (id 7) must STILL be denied despite matching department!
    assert.equal(supaDesired.some((e) => e.memberId === 7), false)

    // 2. Edit Plausible explicit_grant rule in DB from 'viewer' -> 'editor' (version 2)
    const editedPlausibleRules = SEEDED_TBC_RULES.map((r) =>
      r.platform_id === 'plausible' && r.subject_type === 'explicit_grant'
        ? { ...r, target_role: 'editor', version: 2 }
        : r,
    )
    const plausibleDesired = evaluateEntitlementsFromStoredRules(
      SAMPLE_MEMBERS,
      editedPlausibleRules,
      [makeGrant(4, 'plausible')],
      'plausible',
    )
    const mktBoard = plausibleDesired.find((e) => e.memberId === 4)
    assert.equal(mktBoard?.targetRole, 'editor')
    assert.equal(mktBoard?.metadata?.ruleVersion, 2)

    // 3. Add a brand-new future tool ('discord') purely via DB rule rows — zero TypeScript edits!
    const discordRules = [
      makeRule('discord', 'default', '*', 'member', { channelGroup: 'general' }),
      makeRule('discord', 'department', 'Research', 'researcher', {
        channels: ['research-lab'],
      }),
      makeRule('discord', 'governance_role', 'head_of_it', 'server_admin'),
    ]
    const discordDesired = evaluateEntitlementsFromStoredRules(
      SAMPLE_MEMBERS,
      discordRules,
      [],
      'discord',
    )

    assert.equal(
      discordDesired.find((e) => e.memberId === 1)?.targetRole,
      'server_admin',
    )
    // Member 5 has "IT & Development, Research" -> matches Research department rule
    assert.equal(
      discordDesired.find((e) => e.memberId === 5)?.targetRole,
      'researcher',
    )
    // Member 4 (Marketing) falls through to default '*' rule -> 'member'
    assert.equal(
      discordDesired.find((e) => e.memberId === 4)?.targetRole,
      'member',
    )
    // Inactive / Passive / Left / Kicked out (7, 8, 9) NEVER get even the default '*' rule!
    assert.equal(discordDesired.some((e) => e.memberId === 7), false)
    assert.equal(discordDesired.some((e) => e.memberId === 8), false)
    assert.equal(discordDesired.some((e) => e.memberId === 9), false)
  })

  test('evaluates Google Workspace stored rules (merging members@, board@, and department groups + department advisor support) and Notion board_group vs teamspace_member', () => {
    const itAdvisor = {
      id: 21,
      'TBC Email': 'it-advisor@tum-blockchain.com',
      Status: 'Advisor',
      Role: 'Ex-Core Member',
      Department: 'IT & Development',
    }

    const gwDesired = evaluateEntitlementsFromStoredRules(
      [...SAMPLE_MEMBERS, itAdvisor],
      SEEDED_TBC_RULES,
      [],
      'google-workspace',
    )

    // Head of IT (id 1): members@, it@, board@
    assert.deepEqual(gwDesired.find((e) => e.memberId === 1)?.metadata?.groups, [
      'members@tum-blockchain.com',
      'it@tum-blockchain.com',
      'board@tum-blockchain.com',
    ])

    // Active IT + Research member (id 5): members@, it@, research@ (NO board@)
    assert.deepEqual(gwDesired.find((e) => e.memberId === 5)?.metadata?.groups, [
      'members@tum-blockchain.com',
      'it@tum-blockchain.com',
      'research@tum-blockchain.com',
    ])

    // An advisor gets nothing from department rules; their own rule gives them it@ only.
    assert.equal(gwDesired.some((e) => e.memberId === 21), false)
    const withAdvisorRule = evaluateEntitlementsFromStoredRules(
      [...SAMPLE_MEMBERS, itAdvisor],
      [...SEEDED_TBC_RULES, makeRule('google-workspace', 'member', '21', 'MEMBER', { groups: ['it@tum-blockchain.com'] })],
      [],
      'google-workspace',
    )
    assert.deepEqual(withAdvisorRule.find((e) => e.memberId === 21)?.metadata?.groups, ['it@tum-blockchain.com'])

    // Passive / Left / Kicked out (7, 8, 9): zero groups
    assert.equal(gwDesired.some((e) => e.memberId === 7), false)
    assert.equal(gwDesired.some((e) => e.memberId === 8), false)
    assert.equal(gwDesired.some((e) => e.memberId === 9), false)

    // Notion: Board members get board_group; explicit grant gets teamspace_member with teamspaces
    const notionDesired = evaluateEntitlementsFromStoredRules(
      SAMPLE_MEMBERS,
      SEEDED_TBC_RULES,
      [makeGrant(5, 'notion', null, { teamspaces: ['IT & Dev'] })],
      'notion',
    )
    assert.equal(notionDesired.find((e) => e.memberId === 4)?.targetRole, 'board_group')
    assert.equal(notionDesired.find((e) => e.memberId === 5)?.targetRole, 'teamspace_member')
    assert.deepEqual(notionDesired.find((e) => e.memberId === 5)?.metadata?.teamspaces, ['IT & Dev'])
    assert.equal(notionDesired.some((e) => e.memberId === 6), false)
  })

  test('revokes inactive/passive/left/kicked-out members and ignores expired or inactive grants, feeding cleanly into computeAccessDiff', () => {
    const now = () => new Date('2026-12-08T12:00:00.000Z')
    const grants = [
      // Stale grants on non-active members
      makeGrant(7, 'supabase', 'Developer'),
      makeGrant(8, 'supabase', 'Administrator'),
      makeGrant(9, 'supabase', 'Developer'),
      // Expired grant on active member
      makeGrant(4, 'supabase', 'Developer', {}, { expires_at: '2026-12-08T11:00:00.000Z' }),
      // Inactive grant on active member
      makeGrant(6, 'supabase', 'Developer', {}, { active: false }),
      // Valid future-expiring grant on active member
      makeGrant(5, 'supabase', 'Developer', {}, { expires_at: '2026-12-31T23:59:59.000Z' }),
    ]

    const desired = evaluateEntitlementsFromStoredRules(
      SAMPLE_MEMBERS,
      SEEDED_TBC_RULES,
      grants,
      'supabase',
      { now },
    )

    assert.deepEqual(
      desired.map((e) => e.memberId),
      [1, 2, 3, 5],
    )

    // Feed into computeAccessDiff to prove passive/left/expired users get queued for revocation
    const diff = computeAccessDiff({
      adapterId: 'supabase',
      identityKey: 'email',
      desired,
      actual: [
        {
          externalId: 's-1',
          email: 'head-of-it@tum-blockchain.com',
          role: 'Administrator',
          status: 'active',
        },
        {
          externalId: 's-7',
          email: 'passive@tum-blockchain.com',
          role: 'Developer',
          status: 'active',
        },
        {
          externalId: 's-4',
          email: 'board-mkt@tum-blockchain.com',
          role: 'Developer',
          status: 'active',
        },
      ],
      now,
    })

    assert.deepEqual(
      diff.toRevoke.map((i) => i.identifier),
      ['passive@tum-blockchain.com', 'board-mkt@tum-blockchain.com'],
    )
    assert.deepEqual(
      diff.toGrant.map((i) => i.identifier),
      [
        'president@tum-blockchain.com',
        'vp@tum-blockchain.com',
        'it-dev@tum-blockchain.com',
      ],
    )
  })
})

describe('rule hierarchy', () => {
  const GROUPS = (...names) => names.map((name) => `${name}@tum-blockchain.com`)
  const base = [
    makeRule('google-workspace', 'default', '*', 'MEMBER', { groups: GROUPS('members') }),
    makeRule('google-workspace', 'governance_role', 'board_member', 'MEMBER', { groups: GROUPS('board') }),
    makeRule('google-workspace', 'department', 'Marketing', 'MEMBER', { groups: GROUPS('marketing') }),
    makeRule('google-workspace', 'department', 'Research', 'MEMBER', { groups: GROUPS('research') }),
  ]
  const evaluate = (rules, members = SAMPLE_MEMBERS) =>
    new Map(evaluateEntitlementsFromStoredRules(members, rules, [], 'google-workspace').map((e) => [e.memberId, e]))

  test('department heads fall back to the Board rule; their own seat rule wins over it', () => {
    const plain = evaluate(base)
    assert.deepEqual(plain.get(4).metadata.groups, GROUPS('members', 'marketing', 'board'))
    // The Head of IT sits on the board too.
    assert.deepEqual(plain.get(1).metadata.groups, GROUPS('members', 'board'))
    // President and Vice President have their own rows and do not inherit the Board rule.
    assert.deepEqual(plain.get(2).metadata.groups, GROUPS('members'))

    const seat = evaluate([...base, makeRule('google-workspace', 'governance_role', 'head_of_marketing', 'SUPER_ADMIN')])
    assert.equal(seat.get(4).targetRole, 'SUPER_ADMIN')
    assert.equal(seat.get(4).metadata.governanceRole, 'head_of_marketing')
    assert.equal(seat.get(1).targetRole, 'MEMBER')
  })

  test('a member rule is the most specific and wins over every other row', () => {
    const result = evaluate([...base, makeRule('google-workspace', 'member', '6', 'SUPER_ADMIN', { groups: GROUPS('it') })])
    assert.equal(result.get(6).targetRole, 'SUPER_ADMIN')
    assert.deepEqual(result.get(6).metadata.groups, GROUPS('members', 'research', 'it'))
    assert.equal(result.get(6).metadata.policySource, 'member_rule')
  })

  test('No access blocks what the rows below would give; Not set passes on', () => {
    const blocked = evaluate([
      ...base.filter((rule) => rule.subject_value !== 'Research'),
      makeRule('google-workspace', 'department', 'Research', null, { noAccess: true }),
    ])
    assert.equal(blocked.has(6), false)
    // Member 5 is in IT & Development and Research: the Research rule decides first and blocks.
    assert.equal(blocked.has(5), false)
    const notSet = evaluate([...base, makeRule('google-workspace', 'member', '4', null, {})])
    assert.equal(notSet.get(4).targetRole, 'MEMBER')
    const memberBlock = evaluate([...base, makeRule('google-workspace', 'member', '4', null, { noAccess: true })])
    assert.equal(memberBlock.has(4), false)
  })

  test('a member rule without a role keeps the inherited role and adds or replaces lists', () => {
    const added = evaluate([...base, makeRule('google-workspace', 'member', '6', null, { groups: GROUPS('trading') })])
    assert.equal(added.get(6).targetRole, 'MEMBER')
    assert.deepEqual(added.get(6).metadata.groups, GROUPS('members', 'research', 'trading'))

    const replaced = evaluate([
      ...base,
      makeRule('google-workspace', 'member', '6', null, { groups: GROUPS('research'), replaceLists: true }),
    ])
    assert.deepEqual(replaced.get(6).metadata.groups, GROUPS('research'))

    const replacedWithRole = evaluate([
      ...base,
      makeRule('google-workspace', 'member', '6', 'MEMBER', { groups: GROUPS('trading'), replaceLists: true }),
    ])
    assert.deepEqual(replacedWithRole.get(6).metadata.groups, GROUPS('trading'))
    assert.equal('replaceLists' in replacedWithRole.get(6).metadata, false)

    // With nothing to inherit, a list-only member rule gives nothing.
    const alumni = { id: 30, 'TBC Email': 'alumna@tum-blockchain.com', Status: 'Alumni' }
    const none = evaluate([...base, makeRule('google-workspace', 'member', '30', null, { groups: GROUPS('alumni') })], [alumni])
    assert.equal(none.has(30), false)
  })

  test('statuses other than Active use their status rule and member rules only', () => {
    const alumni = { id: 30, 'TBC Email': 'alumna@tum-blockchain.com', Status: 'alumni', Department: 'Marketing' }
    const advisor = { id: 31, 'TBC Email': 'adv@tum-blockchain.com', Status: 'Advisory Board' }
    const rules = [
      ...base,
      makeRule('google-workspace', 'status', 'Alumni', 'MEMBER', { groups: GROUPS('alumni') }),
      makeRule('google-workspace', 'status', 'Advisor', 'MEMBER', { groups: GROUPS('advisors') }),
    ]
    const result = evaluate(rules, [alumni, advisor])
    assert.deepEqual(result.get(30).metadata.groups, GROUPS('alumni'))
    assert.deepEqual(result.get(31).metadata.groups, GROUPS('advisors'))
    assert.equal(result.get(30).metadata.policySource, 'status_rule')
  })

  test('a disabled rule is ignored', () => {
    const result = evaluate([...base, makeRule('google-workspace', 'member', '4', null, { noAccess: true }, { enabled: false })])
    assert.equal(result.get(4).targetRole, 'MEMBER')
  })
})
