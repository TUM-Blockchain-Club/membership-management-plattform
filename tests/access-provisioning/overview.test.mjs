import assert from 'node:assert/strict'
import test, { describe } from 'node:test'
import { loadProvisioningModule } from './contract.helper.mjs'

const { checkPlatformAccess, checkPlatformConnection, summarizeAccessDiff } = loadProvisioningModule('overview.ts')
const { createNotionAdapter } = loadProvisioningModule('adapters/notion/index.ts')
const { createInMemorySecretProvider } = loadProvisioningModule('secrets.ts')

const { defaultAdapterRegistry } = loadProvisioningModule('adapters/index.ts')
const { PLATFORMS } = loadProvisioningModule('lib/accessOverview.ts')

const plain = (value) => JSON.parse(JSON.stringify(value))

const MEMBERS = [
  {
    id: 1,
    Name: 'Ada Example',
    Status: 'Active',
    Role: 'Core Member',
    'TBC Email': 'ada@club.example',
    'University Email': 'ada@uni.example',
    GitHub: 'https://github.com/Ada-X',
  },
  {
    id: 2,
    Name: 'Bob Example',
    Status: 'Active',
    Role: 'Core Member',
    'TBC Email': 'bob@club.example',
    'University Email': null,
    GitHub: null,
  },
  {
    id: 3,
    Name: 'Cy Example',
    Status: 'Left',
    Role: 'Core Member',
    'TBC Email': 'cy@club.example',
    'University Email': 'cy@uni.example',
    GitHub: null,
  },
]

const emptyDiff = {
  adapterId: 'notion',
  generatedAt: '2026-01-01T00:00:00.000Z',
  toGrant: [],
  toRevoke: [],
  toUpdate: [],
  manualTasks: [],
  unchangedCount: 0,
  unmappedIdentities: [],
  protectedSkipped: [],
}

const notionRule = {
  id: 'rule',
  platform_id: 'notion',
  subject_type: 'default',
  subject_value: '*',
  target_role: 'teamspace_member',
  metadata: {},
  enabled: true,
  version: 1,
}

function fakeAdapter(overrides = {}) {
  return {
    id: 'github',
    displayName: 'GitHub',
    mode: 'automated',
    identityKey: 'externalHandle',
    requiredSecrets: [{ name: 'github.key', description: 'key', required: true }],
    capabilities: {},
    listAccess: async () => [],
    dryRunDiff: async () => ({ ...emptyDiff, adapterId: 'github' }),
    grantAccess: async () => {
      throw new Error('grantAccess must not be called')
    },
    revokeAccess: async () => {
      throw new Error('revokeAccess must not be called')
    },
    ...overrides,
  }
}

const run = (overrides) =>
  checkPlatformAccess({
    adapter: fakeAdapter(),
    secrets: createInMemorySecretProvider({ 'github.key': 'top-secret' }),
    members: MEMBERS,
    state: { rules: [], grants: [] },
    ...overrides,
  })

describe('access overview summary', () => {
  test('groups manual tasks with direct differences by what they would change', () => {
    const result = plain(
      summarizeAccessDiff(
        {
          ...emptyDiff,
          toGrant: [
            { action: 'grant', memberId: 2, identifier: 'bob@club.example', desiredRole: 'member', reason: '' },
          ],
          manualTasks: [
            {
              action: 'manual_task',
              memberId: 1,
              identifier: 'ada@uni.example',
              desiredRole: 'member',
              reason: '',
              metadata: { originalAction: 'grant' },
            },
            {
              action: 'manual_task',
              identifier: 'cy@uni.example',
              currentRole: 'member',
              reason: '',
              metadata: { originalAction: 'revoke' },
            },
            {
              action: 'manual_task',
              memberId: 1,
              identifier: 'ada@uni.example',
              currentRole: 'member',
              desiredRole: 'admin',
              reason: '',
              metadata: { originalAction: 'update' },
            },
          ],
          unchangedCount: 4,
        },
        MEMBERS,
      ),
    )

    assert.deepEqual(
      result.missing.map((row) => row.name),
      ['Ada Example', 'Bob Example'],
    )
    assert.deepEqual(result.remove, [
      { memberKey: 3, name: 'Cy Example', memberStatus: 'Left', account: 'cy@uni.example', currentRole: 'member' },
    ])
    assert.equal(result.wrongRole.length, 1)
    assert.equal(result.wrongRole[0].currentRole, 'member')
    assert.equal(result.wrongRole[0].expectedRole, 'admin')
    assert.equal(result.correct, 4)
  })

  test('splits Google group memberships into account and group', () => {
    const result = plain(
      summarizeAccessDiff(
        {
          ...emptyDiff,
          adapterId: 'google-workspace',
          toRevoke: [
            { action: 'revoke', identifier: 'cy@club.example|all@club.example', currentRole: 'MEMBER', reason: '' },
          ],
          protectedSkipped: ['admin@club.example|all@club.example'],
        },
        MEMBERS,
      ),
    )

    assert.equal(result.remove[0].name, 'Cy Example')
    assert.equal(result.remove[0].account, 'cy@club.example')
    assert.equal(result.remove[0].group, 'all@club.example')
    assert.deepEqual(result.protectedAccounts, [
      { memberKey: null, name: null, memberStatus: null, account: 'admin@club.example', group: 'all@club.example' },
    ])
  })

  test('account tasks are role changes, not missing access', () => {
    const result = plain(
      summarizeAccessDiff(
        {
          ...emptyDiff,
          adapterId: 'google-workspace',
          manualTasks: [
            {
              action: 'manual_task',
              identifier: 'cy@club.example',
              currentRole: 'NO_ACCOUNT',
              desiredRole: 'MEMBER',
              reason: 'Create',
              metadata: { originalAction: 'update' },
            },
          ],
        },
        MEMBERS,
      ),
    )
    assert.deepEqual(result.missing, [])
    assert.deepEqual(
      result.wrongRole.map((entry) => [entry.name, entry.currentRole, entry.expectedRole]),
      [['Cy Example', 'NO_ACCOUNT', 'MEMBER']],
    )
  })

  test('names the department of members who should get or lose access', () => {
    const members = MEMBERS.map((member) =>
      member.Name === 'Cy Example' ? { ...member, Department: ' Research ' } : member,
    )
    const result = plain(
      summarizeAccessDiff(
        {
          ...emptyDiff,
          adapterId: 'google-workspace',
          toRevoke: [
            { action: 'revoke', identifier: 'cy@club.example|all@club.example', currentRole: 'MEMBER', reason: '' },
          ],
        },
        members,
      ),
    )
    assert.equal(result.remove[0].department, 'Research')
  })

  test('recognizes members by GitHub username even when stored as a profile link', () => {
    const result = summarizeAccessDiff(
      {
        ...emptyDiff,
        adapterId: 'github',
        toRevoke: [{ action: 'revoke', identifier: 'ada-x', currentRole: 'member', reason: '' }],
      },
      MEMBERS,
    )
    assert.equal(result.remove[0].name, 'Ada Example')
  })

  test('does not show a bare id for GitHub invitations sent to an email address', () => {
    const result = summarizeAccessDiff(
      {
        ...emptyDiff,
        adapterId: 'github',
        toRevoke: [{ action: 'revoke', identifier: '4711', externalId: '4711', currentRole: 'member', reason: '' }],
      },
      MEMBERS,
    )
    assert.equal(result.remove[0].account, 'Pending email invitation')
  })

  test('lists members without a stored address once and names the missing field', () => {
    const unmapped = { memberId: 2, email: '', missingField: 'email', reason: '' }
    const notion = plain(summarizeAccessDiff({ ...emptyDiff, unmappedIdentities: [unmapped, unmapped] }, MEMBERS))
    assert.deepEqual(notion.unmatched, [
      { memberKey: 2, name: 'Bob Example', memberStatus: 'Active', account: null, missingField: 'University email' },
    ])

    const github = summarizeAccessDiff(
      { ...emptyDiff, adapterId: 'github', unmappedIdentities: [{ ...unmapped, missingField: 'externalHandle' }] },
      MEMBERS,
    )
    assert.equal(github.unmatched[0].missingField, 'GitHub username')

    const supabase = summarizeAccessDiff(
      { ...emptyDiff, adapterId: 'supabase', unmappedIdentities: [unmapped] },
      MEMBERS,
    )
    assert.equal(supabase.unmatched[0].missingField, 'Club email')
  })

  test('gives every entry a member key and lists who is fully correct', () => {
    const result = plain(
      summarizeAccessDiff(
        {
          ...emptyDiff,
          adapterId: 'google-workspace',
          toGrant: [
            {
              action: 'grant',
              memberId: 2,
              identifier: 'bob@club.example|all@club.example',
              desiredRole: 'MEMBER',
              reason: '',
            },
          ],
          toRevoke: [
            { action: 'revoke', identifier: 'cy@club.example|all@club.example', currentRole: 'MEMBER', reason: '' },
            {
              action: 'revoke',
              identifier: 'stranger@else.example|all@club.example',
              currentRole: 'MEMBER',
              reason: '',
            },
          ],
          unchangedCount: 3,
        },
        MEMBERS,
        [{ memberId: 1 }, { memberId: 1 }, { memberId: 2 }, { memberId: 99 }],
      ),
    )

    // Ada (1) has everything; Bob (2) misses a group; 99 is not a member row.
    assert.deepEqual(result.correctMemberKeys, [1])
    assert.equal(result.correct, 3)
    assert.deepEqual(
      result.missing.map((entry) => entry.memberKey),
      [2],
    )
    // Cy is found through the account; a stranger has no member row.
    assert.deepEqual(
      result.remove.map((entry) => entry.memberKey),
      [3, null],
    )
    // Only these fields reach the browser: no emails beyond the platform account, no GitHub, no department.
    for (const entry of [...result.missing, ...result.remove]) {
      assert.deepEqual(
        Object.keys(entry).sort(),
        [
          'account',
          'group',
          'memberKey',
          'memberStatus',
          'name',
          ...(entry.currentRole ? ['currentRole'] : []),
          ...(entry.expectedRole ? ['expectedRole'] : []),
        ].sort(),
      )
    }
  })

  test('a Google account suspension and a reactivation show as role changes of the member', () => {
    const result = plain(
      summarizeAccessDiff(
        {
          ...emptyDiff,
          adapterId: 'google-workspace',
          toUpdate: [
            {
              action: 'update',
              memberId: 3,
              identifier: 'cy@club.example',
              currentRole: 'MEMBER',
              desiredRole: 'SUSPENDED',
              reason: '',
              requiresApproval: true,
              metadata: { accountAction: 'suspend' },
            },
          ],
          manualTasks: [
            {
              action: 'manual_task',
              memberId: 2,
              identifier: 'bob@club.example',
              currentRole: 'SUSPENDED',
              desiredRole: 'MEMBER',
              reason: '',
              metadata: { originalAction: 'update', accountAction: 'reactivate' },
            },
          ],
        },
        MEMBERS,
      ),
    )
    assert.deepEqual(
      result.wrongRole.map((entry) => [entry.memberKey, entry.account, entry.currentRole, entry.expectedRole]),
      [
        [2, 'bob@club.example', 'SUSPENDED', 'MEMBER'],
        [3, 'cy@club.example', 'MEMBER', 'SUSPENDED'],
      ],
    )
    assert.deepEqual(result.protectedAccounts, [])
  })

  test('passes on neither metadata nor external ids', () => {
    const json = JSON.stringify(
      summarizeAccessDiff(
        {
          ...emptyDiff,
          toUpdate: [
            {
              action: 'update',
              memberId: 1,
              identifier: 'ada@uni.example',
              externalId: 'ext-id-1',
              currentRole: 'a',
              desiredRole: 'b',
              reason: 'internal reason',
              metadata: { hidden: 'metadata-value' },
            },
          ],
        },
        MEMBERS,
      ),
    )
    assert.doesNotMatch(json, /ext-id-1|metadata-value|internal reason/)
  })
})

describe('access overview platform check', () => {
  test('compares stored rules with the platform using only dryRunDiff', async () => {
    const adapter = createNotionAdapter({
      fetchFn: async () =>
        Response.json({ results: [{ type: 'person', id: 'n1', person: { email: 'cy@uni.example' } }] }),
    })
    const result = plain(
      await run({
        adapter,
        secrets: createInMemorySecretProvider({ 'notion.api_token': 'token' }),
        state: { rules: [notionRule], grants: [] },
      }),
    )

    assert.equal(result.status, 'checked')
    assert.deepEqual(
      result.missing.map((row) => row.name),
      ['Ada Example'],
    )
    assert.deepEqual(
      result.remove.map((row) => row.name),
      ['Cy Example'],
    )
    assert.deepEqual(
      result.unmatched.map((row) => row.name),
      ['Bob Example'],
    )
  })

  test('reports a platform without credentials as not connected and does not contact it', async () => {
    let called = false
    const result = await run({
      adapter: fakeAdapter({
        dryRunDiff: async () => {
          called = true
          return emptyDiff
        },
      }),
      secrets: createInMemorySecretProvider(),
    })
    assert.deepEqual(plain(result), { status: 'not_connected' })
    assert.equal(called, false)
  })

  test('treats Notion without its optional token as not connected instead of everyone missing', async () => {
    const result = await run({
      adapter: createNotionAdapter({
        fetchFn: async () => {
          throw new Error('must not fetch')
        },
      }),
      secrets: createInMemorySecretProvider(),
      state: { rules: [notionRule], grants: [] },
    })
    assert.deepEqual(plain(result), { status: 'not_connected' })
  })

  test('hides adapter error text from the result and the log', async () => {
    const logged = []
    const result = await run({
      adapter: fakeAdapter({
        dryRunDiff: async () => {
          throw Object.assign(new Error('HTTP 500 top-secret payload'), { status: 500 })
        },
      }),
      onError: (details) => logged.push(details),
    })
    assert.deepEqual(plain(result), { status: 'failed', reason: 'error' })
    assert.deepEqual(plain(logged), [{ platform: 'github', error: 'Error', httpStatus: 500 }])
  })

  test('reports a vault failure as failed, not as not connected', async () => {
    const broken = async () => {
      throw new Error('vault down')
    }
    const result = await run({ secrets: { getSecret: broken, requireSecret: broken, hasSecret: broken } })
    assert.deepEqual(plain(result), { status: 'failed', reason: 'error' })
  })

  test('gives up on a platform that does not answer in time', async () => {
    const result = await run({
      adapter: fakeAdapter({ dryRunDiff: () => new Promise(() => {}) }),
      timeoutMs: 10,
    })
    assert.deepEqual(plain(result), { status: 'failed', reason: 'timeout' })
  })
})

describe('access overview connection status', () => {
  const connection = (overrides = {}, secrets = { 'github.key': 'top-secret' }) => {
    const logged = []
    return checkPlatformConnection({
      adapter: fakeAdapter(overrides),
      secrets: createInMemorySecretProvider(secrets),
      timeoutMs: 10,
      onError: (details) => logged.push(details),
    }).then((status) => ({ status, logged: plain(logged) }))
  }

  test('lists every registered adapter except the generic manual one', () => {
    assert.deepEqual(
      PLATFORMS.map((platform) => platform.id).sort(),
      defaultAdapterRegistry
        .list()
        .map((adapter) => adapter.id)
        .filter((id) => id !== 'manual-task')
        .sort(),
    )
  })

  test('is connected only when the platform answers its health check', async () => {
    assert.equal(
      (await connection({ healthCheck: async () => ({ ok: true, details: 'as someone@club.example' }) })).status,
      'connected',
    )
  })

  test('needs setup when credentials are missing, without contacting the platform', async () => {
    const result = await connection(
      {
        healthCheck: async () => {
          throw new Error('must not be called')
        },
      },
      {},
    )
    assert.deepEqual(result, { status: 'setup_needed', logged: [] })
  })

  test('reports a refused, broken or silent platform as failed without its error text', async () => {
    const refused = await connection({ healthCheck: async () => ({ ok: false, details: 'top-secret payload' }) })
    assert.deepEqual(refused, { status: 'failed', logged: [{ platform: 'github', error: 'HealthCheckFailed' }] })
    const broken = await connection({
      healthCheck: async () => {
        throw new TypeError('top-secret payload')
      },
    })
    assert.deepEqual(broken, { status: 'failed', logged: [{ platform: 'github', error: 'TypeError' }] })
    const silent = await connection({ healthCheck: () => new Promise(() => {}) })
    assert.deepEqual(silent, { status: 'failed', logged: [{ platform: 'github', error: 'Timeout' }] })
  })

  test('manual platforms are never called connected', async () => {
    assert.equal(
      (await connection({ mode: 'manual', requiredSecrets: [], healthCheck: async () => ({ ok: true }) }, {})).status,
      'manual',
    )
  })

  test('with an empty vault no built-in adapter claims to be connected', async () => {
    for (const { id } of PLATFORMS) {
      const status = await checkPlatformConnection({
        adapter: defaultAdapterRegistry.require(id),
        secrets: createInMemorySecretProvider(),
        timeoutMs: 1000,
      })
      const expected =
        id === 'pitch' || id === 'access-management'
          ? 'automatic'
          : ['plausible', 'ghost', 'whatsapp'].includes(id)
            ? 'manual'
            : 'setup_needed'
      assert.equal(status, expected, id)
    }
  })
})
