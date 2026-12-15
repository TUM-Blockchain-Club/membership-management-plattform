import assert from 'node:assert/strict'
import test, { describe } from 'node:test'
import { loadProvisioningModule } from './contract.helper.mjs'

const policy = loadProvisioningModule('policy.ts')
const { computeAccessDiff } = loadProvisioningModule('diff.ts')

const {
  GITHUB_POLICY_BRAIN_REPOS,
  GITHUB_POLICY_MEMBERS_TEAM,
  GOOGLE_WORKSPACE_ALL_MEMBERS_GROUP,
  GOOGLE_WORKSPACE_BOARD_GROUP,
  MANAGED_PLATFORM_IDS,
  NOTION_POLICY_BOARD_GROUP_ROLE,
  NOTION_POLICY_TEAMSPACE_MEMBER_ROLE,
  VERCEL_VAULTWARDEN_ROLE,
  canGrantPlatformAccess,
  canManageAccessProvisioning,
  canRevokePlatformAccess,
  evaluateAllPlatformEntitlements,
  evaluateDesiredEntitlements,
  isActivePolicyMember,
  isAdvisorMember,
  resolveDepartmentGoogleGroups,
  resolveGovernanceRole,
} = policy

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
    githubUsername: 'tbc-president',
  },
  {
    id: 3,
    'TBC Email': 'vp@tum-blockchain.com',
    Status: 'Active',
    Role: 'Board Member',
    Department: 'Vice President',
    githubUsername: '@tbc-vp',
  },
  {
    id: 4,
    'TBC Email': 'board-marketing@tum-blockchain.com',
    Status: 'Active',
    Role: 'Board Member',
    Department: 'Marketing',
    githubUsername: 'board-mkt',
  },
  {
    id: 5,
    'TBC Email': 'it-member@tum-blockchain.com',
    Status: 'Active',
    Role: 'Core Member',
    Department: 'IT & Development',
    githubUsername: 'https://github.com/it-dev/',
  },
  {
    id: 6,
    'TBC Email': 'no-github@tum-blockchain.com',
    Status: 'Active',
    Role: 'Core Member',
    Department: 'IT & Development',
  },
  {
    id: 7,
    'TBC Email': 'brain-user@tum-blockchain.com',
    Status: 'Active',
    Role: 'Core Member',
    Department: 'Research',
    githubUsername: 'brain-researcher',
  },
  {
    id: 8,
    'TBC Email': 'passive@tum-blockchain.com',
    Status: 'Passive',
    Role: 'Core Member',
    Department: 'IT & Development',
    githubUsername: 'passive-dev',
  },
  {
    id: 9,
    'TBC Email': 'left@tum-blockchain.com',
    Status: 'Left',
    Role: 'Board Member',
    Department: 'IT & Development',
    githubUsername: 'former-head-it',
  },
  {
    id: 10,
    'TBC Email': 'kicked@tum-blockchain.com',
    Status: 'Kicked out',
    Role: 'Core Member',
    githubUsername: 'kicked-dev',
  },
]

describe('TBC governance role resolution & provisioning authority', () => {
  test('recognizes Head of IT, President, Vice President, Board Member, and regular Member from TBC attributes', () => {
    assert.equal(resolveGovernanceRole(SAMPLE_MEMBERS[0]), 'head_of_it')
    assert.equal(resolveGovernanceRole(SAMPLE_MEMBERS[1]), 'president')
    assert.equal(resolveGovernanceRole(SAMPLE_MEMBERS[2]), 'vice_president')
    assert.equal(resolveGovernanceRole(SAMPLE_MEMBERS[3]), 'board_member')
    assert.equal(resolveGovernanceRole(SAMPLE_MEMBERS[4]), 'member')

    // Other spellings of the IT department; "IT&Dev" was never a department and is not one.
    assert.equal(
      resolveGovernanceRole({
        id: 101,
        Status: 'Active',
        Role: 'Board Member',
        Department: 'IT and Development',
      }),
      'head_of_it',
    )
    assert.equal(resolveGovernanceRole({ id: 102, Status: 'Active', Role: 'Board Member', Department: 'IT&Dev' }), 'board_member')
  })

  test('leadership needs the Board Member role together with a leadership department', () => {
    for (const Department of ['President', 'Vice President', 'IT & Development']) {
      const member = { id: 110, Status: 'Active', Role: 'Core Member', Department }
      assert.equal(resolveGovernanceRole(member), 'member')
      assert.equal(canManageAccessProvisioning(member), false)
    }
  })

  test('free-text profile fields never confer a governance role', () => {
    for (const text of ['President', 'Vice President', 'VP', 'Head of IT', 'Board Member']) {
      const member = {
        id: 111,
        Status: 'Active',
        Role: 'Core Member',
        Department: 'Marketing',
        'Project/Task': text,
      }
      assert.equal(resolveGovernanceRole(member), 'member')
      assert.equal(canManageAccessProvisioning(member), false)
    }
  })

  test('grants provisioning authority strictly to Active Head of IT, President, and Vice President across all platforms including Mailgun', () => {
    assert.equal(canManageAccessProvisioning(SAMPLE_MEMBERS[0]), true) // Head of IT
    assert.equal(canManageAccessProvisioning(SAMPLE_MEMBERS[1]), true) // President
    assert.equal(canManageAccessProvisioning(SAMPLE_MEMBERS[2]), true) // Vice President
    assert.equal(canManageAccessProvisioning(SAMPLE_MEMBERS[3]), false) // Other Board Member
    assert.equal(canManageAccessProvisioning(SAMPLE_MEMBERS[4]), false) // Core Member
    assert.equal(canManageAccessProvisioning(SAMPLE_MEMBERS[8]), false) // Left former Head of IT
    assert.equal(canManageAccessProvisioning(null), false)

    for (const platform of MANAGED_PLATFORM_IDS) {
      assert.equal(canGrantPlatformAccess(SAMPLE_MEMBERS[0], platform), true)
      assert.equal(canGrantPlatformAccess(SAMPLE_MEMBERS[1], platform), true)
      assert.equal(canGrantPlatformAccess(SAMPLE_MEMBERS[2], platform), true)
      assert.equal(canRevokePlatformAccess(SAMPLE_MEMBERS[1], platform), true)
      assert.equal(canGrantPlatformAccess(SAMPLE_MEMBERS[3], platform), false)
      assert.equal(canGrantPlatformAccess(SAMPLE_MEMBERS[4], platform), false)
      assert.equal(canGrantPlatformAccess(SAMPLE_MEMBERS[8], platform), false)
    }
  })

  test('treats only Status=Active as active members', () => {
    assert.equal(isActivePolicyMember(SAMPLE_MEMBERS[0]), true)
    assert.equal(isActivePolicyMember(SAMPLE_MEMBERS[7]), false) // Passive
    assert.equal(isActivePolicyMember(SAMPLE_MEMBERS[8]), false) // Left
    assert.equal(isActivePolicyMember(SAMPLE_MEMBERS[9]), false) // Kicked out
    assert.equal(isActivePolicyMember({ id: 99, Status: 'Alumni' }), false)
    assert.equal(isActivePolicyMember({ id: 98, Status: 'Inactive' }), false)
    assert.equal(isActivePolicyMember({ id: 97 }), false)
  })
})

describe('Default NONE access & inactive member revocation', () => {
  test('regular and non-leadership board members get zero default access across default-NONE platforms (while active members get google-workspace groups and tally, and board gets notion board_group)', () => {
    const all = evaluateAllPlatformEntitlements(SAMPLE_MEMBERS, [])

    const defaultNonePlatforms = MANAGED_PLATFORM_IDS.filter(
      (p) => !['google-workspace', 'notion', 'tally', 'pitch'].includes(p),
    )

    for (const platform of defaultNonePlatforms) {
      const memberIds = all[platform].map((e) => e.memberId)
      assert.equal(memberIds.includes(4), false, `${platform} must not auto-grant Marketing Board Member`)
      assert.equal(memberIds.includes(5), false, `${platform} must not auto-grant IT Core Member`)
      assert.equal(memberIds.includes(7), false, `${platform} must not auto-grant Research Core Member`)
    }

    // Across ALL 12 platforms, Passive / Left / Kicked out NEVER get access
    for (const platform of MANAGED_PLATFORM_IDS) {
      const memberIds = all[platform].map((e) => e.memberId)
      assert.equal(memberIds.includes(8), false, `${platform} must not grant Passive member`)
      assert.equal(memberIds.includes(9), false, `${platform} must not grant Left former Head of IT`)
      assert.equal(memberIds.includes(10), false, `${platform} must not grant Kicked out member`)
    }
  })

  test('Passive, Left, and Kicked out members get zero entitlements even with stale explicit grants', () => {
    const staleGrants = [
      { memberId: 8, platformId: 'github', role: 'member' },
      { memberId: 9, platformId: 'supabase', role: 'Administrator' },
      { memberId: 10, platformId: 'ghost', role: 'editor' },
      { memberId: 8, platformId: 'vercel' },
      { memberId: 9, platformId: 'mailgun', role: 'admin' },
      { memberId: 10, platformId: 'vaultwarden', metadata: { collections: ['col-1'] } },
      { memberId: 8, platformId: 'plausible', role: 'viewer' },
    ]

    const all = evaluateAllPlatformEntitlements(SAMPLE_MEMBERS, staleGrants)
    for (const platform of MANAGED_PLATFORM_IDS) {
      const ids = all[platform].map((e) => e.memberId)
      assert.equal(ids.includes(8), false)
      assert.equal(ids.includes(9), false)
      assert.equal(ids.includes(10), false)
    }
  })

  test('ignores revoked (active: false) and expired explicit grants', () => {
    const now = () => new Date('2026-12-08T12:00:00.000Z')
    const grants = [
      { memberId: 5, platformId: 'supabase', role: 'Developer', active: false },
      {
        memberId: 4,
        platformId: 'ghost',
        role: 'editor',
        expiresAt: '2026-12-08T11:59:59.000Z',
      },
      {
        memberId: 7,
        platformId: 'plausible',
        role: 'viewer',
        expiresAt: '2026-12-09T00:00:00.000Z',
      },
    ]

    assert.equal(
      evaluateDesiredEntitlements(SAMPLE_MEMBERS, grants, 'supabase', { now }).some(
        (e) => e.memberId === 5,
      ),
      false,
    )
    assert.equal(
      evaluateDesiredEntitlements(SAMPLE_MEMBERS, grants, 'ghost', { now }).some(
        (e) => e.memberId === 4,
      ),
      false,
    )
    assert.equal(
      evaluateDesiredEntitlements(SAMPLE_MEMBERS, grants, 'plausible', { now }).some(
        (e) => e.memberId === 7,
      ),
      true,
    )
  })
})

describe('Platform-specific TBC policy rules', () => {
  test('github: leadership -> admin, explicit members -> members team (no brain repos), brain users -> outside_collaborator, missing handle -> unmappedIdentities', () => {
    assert.equal(GITHUB_POLICY_MEMBERS_TEAM, 'members')
    assert.deepEqual(GITHUB_POLICY_BRAIN_REPOS, ['plugin', 'board', 'brain'])

    const grants = [
      { memberId: 5, platformId: 'github', role: 'member' },
      { memberId: 6, platformId: 'github', role: 'member' },
      {
        memberId: 4,
        platformId: 'github',
        role: 'member',
        metadata: { repoGrants: [{ repo: 'board', permission: 'push' }] },
      },
      {
        memberId: 7,
        platformId: 'github',
        role: 'outside_collaborator',
        metadata: { repoGrants: [{ repo: 'brain', permission: 'push' }] },
      },
    ]

    const desired = evaluateDesiredEntitlements(SAMPLE_MEMBERS, grants, 'github')

    // Leadership: Head of IT, President, VP -> admin
    for (const leaderId of [1, 2, 3]) {
      const ent = desired.find((e) => e.memberId === leaderId)
      assert.ok(ent)
      assert.equal(ent.targetRole, 'admin')
    }
    assert.equal(desired.find((e) => e.memberId === 3)?.externalHandle, 'tbc-vp')

    // Standard explicitly granted member -> member + teams: ['members'], NO brain repo grants
    const itMember = desired.find((e) => e.memberId === 5)
    assert.equal(itMember?.targetRole, 'member')
    assert.equal(itMember?.externalHandle, 'it-dev')
    assert.deepEqual(itMember?.metadata?.teams, ['members'])
    assert.equal(itMember?.metadata?.repoGrants, undefined)

    // Board member explicitly granted board repo keeps repoGrants alongside members team
    const boardMember = desired.find((e) => e.memberId === 4)
    assert.equal(boardMember?.targetRole, 'member')
    assert.deepEqual(boardMember?.metadata?.teams, ['members'])
    assert.deepEqual(boardMember?.metadata?.repoGrants, [
      { repo: 'board', permission: 'push' },
    ])

    // Brain user -> outside_collaborator with brain repoGrant and NO teams
    const brainUser = desired.find((e) => e.memberId === 7)
    assert.equal(brainUser?.targetRole, 'outside_collaborator')
    assert.equal(brainUser?.externalHandle, 'brain-researcher')
    assert.equal(brainUser?.metadata?.teams, undefined)
    assert.deepEqual(brainUser?.metadata?.repoGrants, [
      { repo: 'brain', permission: 'push' },
    ])

    // Member 6 has no GitHub username -> still emitted with externalHandle: undefined,
    // and computeAccessDiff cleanly records them in unmappedIdentities!
    const missingHandle = desired.find((e) => e.memberId === 6)
    assert.ok(missingHandle)
    assert.equal(missingHandle.externalHandle, undefined)

    const diff = computeAccessDiff({
      adapterId: 'github',
      identityKey: 'externalHandle',
      desired,
      actual: [],
    })
    assert.equal(diff.unmappedIdentities.length, 1)
    assert.equal(diff.unmappedIdentities[0].memberId, 6)
    assert.equal(diff.unmappedIdentities[0].missingField, 'externalHandle')
  })

  test('vercel: Vaultwarden-backed vaultwarden_collection_member for leadership + explicitly granted active members', () => {
    const grants = [{ memberId: 5, platformId: 'vercel' }]
    const desired = evaluateDesiredEntitlements(SAMPLE_MEMBERS, grants, 'vercel')

    assert.deepEqual(
      desired.map((e) => e.memberId),
      [1, 2, 3, 5],
    )
    for (const ent of desired) {
      assert.equal(ent.targetRole, VERCEL_VAULTWARDEN_ROLE)
      assert.equal(ent.metadata?.backedBy, 'vaultwarden')
      assert.equal(ent.metadata?.collection, 'vercel')
    }
  })

  test('vaultwarden: leadership -> admin, explicit members -> user with granted collections', () => {
    const grants = [
      {
        memberId: 5,
        platformId: 'vaultwarden',
        metadata: { collections: ['vercel', 'ci-tokens'] },
      },
      {
        memberId: 5,
        platformId: 'vaultwarden',
        metadata: { collections: ['ci-tokens', 'dns'] },
      },
    ]

    const desired = evaluateDesiredEntitlements(
      SAMPLE_MEMBERS,
      grants,
      'vaultwarden',
    )

    assert.equal(desired.find((e) => e.memberId === 1)?.targetRole, 'admin')
    assert.equal(desired.find((e) => e.memberId === 2)?.targetRole, 'admin')
    assert.equal(desired.find((e) => e.memberId === 3)?.targetRole, 'admin')

    const memberEnt = desired.find((e) => e.memberId === 5)
    assert.equal(memberEnt?.targetRole, 'user')
    assert.deepEqual(memberEnt?.metadata?.collections, [
      'vercel',
      'ci-tokens',
      'dns',
    ])
  })

  test('supabase: leadership -> Administrator, explicit members -> Developer (or explicit role)', () => {
    const grants = [
      { memberId: 5, platformId: 'supabase' },
      { memberId: 4, platformId: 'supabase', role: 'Administrator' },
    ]
    const desired = evaluateDesiredEntitlements(
      SAMPLE_MEMBERS,
      grants,
      'supabase',
    )

    assert.equal(desired.find((e) => e.memberId === 1)?.targetRole, 'Administrator')
    assert.equal(desired.find((e) => e.memberId === 2)?.targetRole, 'Administrator')
    assert.equal(desired.find((e) => e.memberId === 3)?.targetRole, 'Administrator')
    assert.equal(desired.find((e) => e.memberId === 5)?.targetRole, 'Developer')
    assert.equal(desired.find((e) => e.memberId === 4)?.targetRole, 'Administrator')
  })

  test('mailgun: ONLY Head of IT gets automatic default access; President & VP do NOT unless explicitly granted, yet all 3 can grant access', () => {
    const defaultOnly = evaluateDesiredEntitlements(SAMPLE_MEMBERS, [], 'mailgun')
    assert.deepEqual(
      defaultOnly.map((e) => ({ memberId: e.memberId, targetRole: e.targetRole })),
      [{ memberId: 1, targetRole: 'admin' }],
    )

    // President & VP can still grant Mailgun access to others
    assert.equal(canGrantPlatformAccess(SAMPLE_MEMBERS[0], 'mailgun'), true)
    assert.equal(canGrantPlatformAccess(SAMPLE_MEMBERS[1], 'mailgun'), true)
    assert.equal(canGrantPlatformAccess(SAMPLE_MEMBERS[2], 'mailgun'), true)

    // Explicit grants work for both President/VP and regular members
    const withGrants = evaluateDesiredEntitlements(
      SAMPLE_MEMBERS,
      [
        { memberId: 2, platformId: 'mailgun', role: 'admin' },
        { memberId: 5, platformId: 'mailgun' },
      ],
      'mailgun',
    )
    assert.deepEqual(
      withGrants.map((e) => ({ memberId: e.memberId, targetRole: e.targetRole })),
      [
        { memberId: 1, targetRole: 'admin' },
        { memberId: 2, targetRole: 'admin' },
        { memberId: 5, targetRole: 'developer' },
      ],
    )
  })

  test('plausible: leadership -> admin, explicit members -> viewer (or explicit role)', () => {
    const grants = [
      { memberId: 4, platformId: 'plausible' },
      { memberId: 5, platformId: 'plausible', role: 'admin' },
    ]
    const desired = evaluateDesiredEntitlements(
      SAMPLE_MEMBERS,
      grants,
      'plausible',
    )

    assert.equal(desired.find((e) => e.memberId === 1)?.targetRole, 'admin')
    assert.equal(desired.find((e) => e.memberId === 2)?.targetRole, 'admin')
    assert.equal(desired.find((e) => e.memberId === 3)?.targetRole, 'admin')
    assert.equal(desired.find((e) => e.memberId === 4)?.targetRole, 'viewer')
    assert.equal(desired.find((e) => e.memberId === 5)?.targetRole, 'admin')
  })

  test('google-workspace: active members get members@ + dept group, board gets board@, advisors keep ONLY dept group, non-active get zero groups (with preserveUserAccounts: true)', () => {
    const advisorMember = {
      id: 20,
      'TBC Email': 'advisor-it@tum-blockchain.com',
      Status: 'Advisor',
      Role: 'Ex-Core Member',
      Department: 'IT & Development',
    }
    assert.equal(isAdvisorMember(advisorMember), true)
    assert.equal(isAdvisorMember(SAMPLE_MEMBERS[4]), false)
    assert.deepEqual(resolveDepartmentGoogleGroups(advisorMember), [
      'it@tum-blockchain.com',
    ])

    const desired = evaluateDesiredEntitlements(
      [...SAMPLE_MEMBERS, advisorMember],
      [],
      'google-workspace',
    )

    // Active Head of IT -> members@, it@, board@
    const headIt = desired.find((e) => e.memberId === 1)
    assert.deepEqual(headIt?.metadata?.groups, [
      GOOGLE_WORKSPACE_ALL_MEMBERS_GROUP,
      'it@tum-blockchain.com',
      GOOGLE_WORKSPACE_BOARD_GROUP,
    ])
    assert.equal(headIt?.metadata?.preserveUserAccounts, true)

    // Active Marketing Board Member -> members@, marketing@, board@
    const mktBoard = desired.find((e) => e.memberId === 4)
    assert.deepEqual(mktBoard?.metadata?.groups, [
      GOOGLE_WORKSPACE_ALL_MEMBERS_GROUP,
      'marketing@tum-blockchain.com',
      GOOGLE_WORKSPACE_BOARD_GROUP,
    ])

    // Active IT Core Member -> members@, it@ (NO board@)
    const itMember = desired.find((e) => e.memberId === 5)
    assert.deepEqual(itMember?.metadata?.groups, [
      GOOGLE_WORKSPACE_ALL_MEMBERS_GROUP,
      'it@tum-blockchain.com',
    ])

    // Department Advisor -> ONLY it@ (NO members@ and NO board@)
    const advisorEnt = desired.find((e) => e.memberId === 20)
    assert.deepEqual(advisorEnt?.metadata?.groups, ['it@tum-blockchain.com'])
    assert.equal(advisorEnt?.metadata?.preserveUserAccounts, true)

    // Passive / Left / Kicked out -> removed from all groups
    assert.equal(desired.some((e) => e.memberId === 8), false)
    assert.equal(desired.some((e) => e.memberId === 9), false)
    assert.equal(desired.some((e) => e.memberId === 10), false)
  })

  test('notion: board gets board_group; other active members and advisors get their teamspaces', () => {
    const desired = evaluateDesiredEntitlements(
      [
        ...SAMPLE_MEMBERS,
        {
          id: 11,
          'TBC Email': 'advisor@tum-blockchain.com',
          Status: 'Advisor',
          Role: 'Ex-Core Member',
          Department: 'Marketing',
        },
      ],
      [
        {
          memberId: 5,
          platformId: 'notion',
          metadata: { teamspaces: ['IT & Dev', 'Platform'] },
        },
      ],
      'notion',
    )

    // Leadership + Board Member (1, 2, 3, 4) -> board_group
    for (const id of [1, 2, 3, 4]) {
      assert.equal(
        desired.find((e) => e.memberId === id)?.targetRole,
        NOTION_POLICY_BOARD_GROUP_ROLE,
      )
    }
    // Passive, Left and Kicked out (8, 9, 10) -> NONE
    assert.deepEqual(
      desired.map((e) => e.memberId),
      [1, 2, 3, 4, 5, 6, 7, 11],
    )

    // Non-board with explicit teamspaces
    const itMember = desired.find((e) => e.memberId === 5)
    assert.equal(itMember?.targetRole, NOTION_POLICY_TEAMSPACE_MEMBER_ROLE)
    assert.deepEqual(itMember?.metadata?.teamspaces, ['IT & Dev', 'Platform'])

    // Without a grant, active members and advisors get their department teamspace
    const researchMember = desired.find((e) => e.memberId === 7)
    assert.equal(researchMember?.targetRole, NOTION_POLICY_TEAMSPACE_MEMBER_ROLE)
    assert.deepEqual(researchMember?.metadata?.teamspaces, ['Research'])
    const advisor = desired.find((e) => e.memberId === 11)
    assert.equal(advisor?.targetRole, NOTION_POLICY_TEAMSPACE_MEMBER_ROLE)
    assert.deepEqual(advisor?.metadata?.teamspaces, ['Marketing'])
  })

  test('notion uses only the university email, other platforms keep the club email', () => {
    const president = {
      ...SAMPLE_MEMBERS[1],
      'University Email': ' president@tum.de ',
    }
    const emailFor = (member, platform) =>
      evaluateDesiredEntitlements([member], [], platform)[0].email

    assert.equal(emailFor(president, 'notion'), 'president@tum.de')
    assert.equal(emailFor(president, 'tally'), 'president@tum-blockchain.com')
    assert.equal(emailFor(SAMPLE_MEMBERS[1], 'notion'), '')
  })

  test('tally: every active member and advisor has access, other statuses do not', () => {
    const tally = evaluateDesiredEntitlements(
      [
        ...SAMPLE_MEMBERS,
        {
          id: 11,
          'TBC Email': 'advisor@tum-blockchain.com',
          Status: 'Advisor',
          Role: 'Ex-Core Member',
        },
      ],
      [],
      'tally',
    )
    assert.deepEqual(
      tally.map((e) => ({ memberId: e.memberId, targetRole: e.targetRole })),
      [
        { memberId: 1, targetRole: 'admin' },
        { memberId: 2, targetRole: 'admin' },
        { memberId: 3, targetRole: 'admin' },
        { memberId: 4, targetRole: 'member' },
        { memberId: 5, targetRole: 'member' },
        { memberId: 6, targetRole: 'member' },
        { memberId: 7, targetRole: 'member' },
        { memberId: 11, targetRole: 'member' },
      ],
    )
  })

  test('whatsapp and ghost: default none; leadership admin + explicit active member grants only', () => {
    const whatsapp = evaluateDesiredEntitlements(
      SAMPLE_MEMBERS,
      [{ memberId: 5, platformId: 'whatsapp' }],
      'whatsapp',
    )
    assert.deepEqual(
      whatsapp.map((e) => ({ memberId: e.memberId, targetRole: e.targetRole })),
      [
        { memberId: 1, targetRole: 'admin' },
        { memberId: 2, targetRole: 'admin' },
        { memberId: 3, targetRole: 'admin' },
        { memberId: 5, targetRole: 'community_member' },
      ],
    )

    const ghost = evaluateDesiredEntitlements(
      SAMPLE_MEMBERS,
      [
        { memberId: 4, platformId: 'ghost', role: 'editor' },
        { memberId: 5, platformId: 'ghost' },
      ],
      'ghost',
    )
    assert.deepEqual(
      ghost.map((e) => ({ memberId: e.memberId, targetRole: e.targetRole })),
      [
        { memberId: 1, targetRole: 'admin' },
        { memberId: 2, targetRole: 'admin' },
        { memberId: 3, targetRole: 'admin' },
        { memberId: 4, targetRole: 'editor' },
        { memberId: 5, targetRole: 'author' },
      ],
    )
  })

  test('pitch: every active member has access via Google sign-in, and everyone is an admin (free plan)', () => {
    const pitch = evaluateDesiredEntitlements(SAMPLE_MEMBERS, [], 'pitch')
    assert.deepEqual(
      pitch.map((e) => ({
        memberId: e.memberId,
        targetRole: e.targetRole,
        accessModel: e.metadata?.accessModel,
      })),
      [
        { memberId: 1, targetRole: 'admin', accessModel: 'google_sso' },
        { memberId: 2, targetRole: 'admin', accessModel: 'google_sso' },
        { memberId: 3, targetRole: 'admin', accessModel: 'google_sso' },
        { memberId: 4, targetRole: 'admin', accessModel: 'google_sso' },
        { memberId: 5, targetRole: 'admin', accessModel: 'google_sso' },
        { memberId: 6, targetRole: 'admin', accessModel: 'google_sso' },
        { memberId: 7, targetRole: 'admin', accessModel: 'google_sso' },
      ],
    )
  })

  test('future custom platforms default to NONE and honor explicit grants cleanly', () => {
    const desired = evaluateDesiredEntitlements(
      SAMPLE_MEMBERS,
      [{ memberId: 5, platformId: 'figma', role: 'editor' }],
      'figma',
    )
    assert.deepEqual(
      desired.map((e) => ({ memberId: e.memberId, targetRole: e.targetRole })),
      [{ memberId: 5, targetRole: 'editor' }],
    )
  })
})
