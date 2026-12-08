import assert from 'node:assert/strict'
import test, { describe } from 'node:test'
import {
  loadProvisioningModule,
  runAdapterContractTests,
} from './contract.helper.mjs'

const { createInMemorySecretProvider } = loadProvisioningModule('secrets.ts')

const {
  NOTION_ADAPTER_ID,
  NOTION_API_BASE_URL,
  NOTION_API_VERSION,
  NOTION_AUDIT_FALLBACK_ROLE,
  NOTION_BOARD_GROUP_ROLE,
  NOTION_DEFAULT_OWNER_ROLE,
  NOTION_DEFAULT_PROTECTED_IDENTIFIERS,
  NOTION_DISPLAY_NAME,
  NOTION_ENV_VARS,
  NOTION_REQUIRED_SECRETS,
  NOTION_SECRET_NAMES,
  NOTION_TEAMSPACE_MEMBER_ROLE,
  createNotionAdapter,
  notionAdapter,
} = loadProvisioningModule('adapters/notion/index.ts')

function makeJsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async json() {
      return body
    },
    async text() {
      return typeof body === 'string' ? body : JSON.stringify(body)
    },
  }
}

const contractNotionUsers = [
  {
    object: 'user',
    id: 'notion-user-it',
    type: 'person',
    name: 'TBC IT',
    person: { email: 'it@tum-blockchain.com' },
  },
  {
    object: 'user',
    id: 'notion-user-alice',
    type: 'person',
    name: 'Alice Board',
    person: { email: 'alice@tum-blockchain.com' },
  },
  {
    object: 'user',
    id: 'notion-bot-sync',
    type: 'bot',
    name: 'Provisioning Audit Bot',
  },
  {
    object: 'user',
    id: 'notion-user-former',
    type: 'person',
    name: 'Former Member',
    person: { email: 'former@tum-blockchain.com' },
  },
]

let contractRequests = []

runAdapterContractTests({
  name: 'notionAdapter (hybrid optional GET /v1/users audit)',
  createAdapter: () => {
    contractRequests = []
    return createNotionAdapter({
      fetchFn: async (url, init = {}) => {
        contractRequests.push({
          url: String(url),
          method: init.method ?? 'GET',
        })
        const parsed = new URL(String(url))
        if (parsed.pathname === '/v1/users') {
          return makeJsonResponse({
            object: 'list',
            results: contractNotionUsers,
            has_more: false,
            next_cursor: null,
          })
        }
        if (parsed.pathname === '/v1/users/me') {
          return makeJsonResponse({
            object: 'user',
            id: 'notion-bot-sync',
            type: 'bot',
            name: 'Provisioning Audit Bot',
          })
        }
        return makeJsonResponse({ message: 'Not Found' }, 404)
      },
    })
  },
  createContext: ({ dryRun = true } = {}) => ({
    secrets: createInMemorySecretProvider({
      'notion.api_token': 'secret_notion_contract_token',
    }),
    dryRun,
  }),
  sampleDesired: [
    {
      memberId: 1,
      email: 'alice@tum-blockchain.com',
      targetRole: NOTION_BOARD_GROUP_ROLE,
    },
    {
      memberId: 2,
      email: 'dev@tum-blockchain.com',
      targetRole: NOTION_TEAMSPACE_MEMBER_ROLE,
      metadata: { teamspaces: ['IT & Dev'] },
    },
  ],
  sampleActual: contractNotionUsers
    .filter((u) => u.type === 'person')
    .map((u) => ({
      externalId: u.id,
      email: u.person.email,
      role: NOTION_AUDIT_FALLBACK_ROLE,
      status: 'active',
    })),
  expectManualOnly: true,
  assertNoMutations: () => {
    assert.ok(
      contractRequests.every((req) => req.method === 'GET'),
      'dryRunDiff must only issue GET requests to Notion',
    )
  },
})

runAdapterContractTests({
  name: 'notionAdapter (pure-manual fallback without token)',
  createAdapter: () => notionAdapter,
  createContext: ({ dryRun = true } = {}) => ({
    secrets: createInMemorySecretProvider(),
    dryRun,
  }),
  sampleDesired: [
    {
      memberId: 10,
      email: 'board@tum-blockchain.com',
      targetRole: NOTION_BOARD_GROUP_ROLE,
    },
    {
      memberId: 11,
      email: 'marketing@tum-blockchain.com',
      targetRole: NOTION_TEAMSPACE_MEMBER_ROLE,
      metadata: { teamspaces: ['Marketing', 'Events'] },
    },
  ],
  sampleActual: [],
  expectManualOnly: true,
})

describe('Notion adapter — metadata & exported constants', () => {
  test('exposes expected constants, optional notion.api_token secret, and hybrid capabilities', () => {
    assert.equal(NOTION_ADAPTER_ID, 'notion')
    assert.equal(notionAdapter.id, 'notion')
    assert.equal(
      NOTION_DISPLAY_NAME,
      'Notion Workspaces (Teamspaces & Board Group)',
    )
    assert.equal(
      notionAdapter.displayName,
      'Notion Workspaces (Teamspaces & Board Group)',
    )
    assert.equal(notionAdapter.mode, 'hybrid')
    assert.equal(notionAdapter.identityKey, 'email')
    assert.equal(NOTION_BOARD_GROUP_ROLE, 'board_group')
    assert.equal(NOTION_TEAMSPACE_MEMBER_ROLE, 'teamspace_member')
    assert.equal(NOTION_DEFAULT_OWNER_ROLE, 'Board / Head of IT')
    assert.equal(NOTION_API_BASE_URL, 'https://api.notion.com')
    assert.equal(NOTION_API_VERSION, '2022-06-28')
    assert.deepEqual(NOTION_DEFAULT_PROTECTED_IDENTIFIERS, [
      'it@tum-blockchain.com',
    ])
    assert.deepEqual(NOTION_SECRET_NAMES, { apiToken: 'notion.api_token' })
    assert.deepEqual(NOTION_ENV_VARS, { apiToken: 'NOTION_API_TOKEN' })

    assert.deepEqual(notionAdapter.capabilities, {
      canList: true,
      canGrant: false,
      canRevoke: false,
      canUpdateRole: false,
      supportsDryRun: true,
    })

    assert.equal(NOTION_REQUIRED_SECRETS.length, 1)
    const tokenSecret = notionAdapter.requiredSecrets.find(
      (s) => s.name === 'notion.api_token',
    )
    assert.ok(tokenSecret)
    assert.equal(tokenSecret.envVar, 'NOTION_API_TOKEN')
    assert.equal(tokenSecret.required, false)
  })
})

describe('Notion adapter — optional GET /v1/users pagination audit & pure-manual fallback', () => {
  test('returns [] cleanly without making HTTP calls when notion.api_token is absent or blank', async () => {
    let fetchCalls = 0
    const adapter = createNotionAdapter({
      fetchFn: async () => {
        fetchCalls += 1
        return makeJsonResponse({ results: [] })
      },
    })

    const logs = []
    const logger = {
      info: (msg, meta) => logs.push({ level: 'info', msg, meta }),
      warn: (msg, meta) => logs.push({ level: 'warn', msg, meta }),
      error: (msg, meta) => logs.push({ level: 'error', msg, meta }),
    }

    const emptyRecords = await adapter.listAccess({
      secrets: createInMemorySecretProvider(),
      logger,
    })
    assert.deepEqual(emptyRecords, [])

    const blankRecords = await adapter.listAccess({
      secrets: createInMemorySecretProvider({ 'notion.api_token': '   ' }),
      logger,
    })
    assert.deepEqual(blankRecords, [])
    assert.equal(fetchCalls, 0)
    assert.equal(logs.length, 2)
  })

  test('paginates GET https://api.notion.com/v1/users via next_cursor, sends Notion-Version 2022-06-28, and filters to person accounts only', async () => {
    const pages = {
      __first__: {
        object: 'list',
        results: [
          {
            object: 'user',
            id: 'u-1',
            type: 'person',
            name: 'TBC IT',
            person: { email: 'it@tum-blockchain.com' },
          },
          {
            object: 'user',
            id: 'bot-1',
            type: 'bot',
            name: 'Notion Automations',
          },
        ],
        has_more: true,
        next_cursor: 'cursor-page-2',
      },
      'cursor-page-2': {
        object: 'list',
        results: [
          {
            object: 'user',
            id: 'u-2',
            type: 'person',
            name: 'Clara',
            person: { email: 'clara@tum-blockchain.com' },
          },
          {
            object: 'user',
            id: 'u-3',
            type: 'person',
            name: 'David',
            person: { email: 'david@tum-blockchain.com' },
          },
        ],
        has_more: false,
        next_cursor: null,
      },
    }

    const requests = []
    const adapter = createNotionAdapter({
      pageSize: 2,
      fetchFn: async (url, init) => {
        requests.push({ url: String(url), headers: init.headers })
        const parsed = new URL(String(url))
        const cursor = parsed.searchParams.get('start_cursor') ?? '__first__'
        return makeJsonResponse(pages[cursor])
      },
    })

    const records = await adapter.listAccess({
      secrets: createInMemorySecretProvider({
        'notion.api_token': 'ntn_test_token_123',
      }),
    })

    assert.equal(requests.length, 2)
    assert.equal(
      requests[0].url,
      'https://api.notion.com/v1/users?page_size=2',
    )
    assert.equal(
      requests[1].url,
      'https://api.notion.com/v1/users?page_size=2&start_cursor=cursor-page-2',
    )
    for (const req of requests) {
      assert.equal(req.headers.Authorization, 'Bearer ntn_test_token_123')
      assert.equal(req.headers['Notion-Version'], '2022-06-28')
      assert.equal(req.headers.Accept, 'application/json')
    }

    assert.deepEqual(
      records.map((r) => ({
        externalId: r.externalId,
        email: r.email,
        role: r.role,
        status: r.status,
      })),
      [
        {
          externalId: 'u-1',
          email: 'it@tum-blockchain.com',
          role: NOTION_AUDIT_FALLBACK_ROLE,
          status: 'active',
        },
        {
          externalId: 'u-2',
          email: 'clara@tum-blockchain.com',
          role: NOTION_AUDIT_FALLBACK_ROLE,
          status: 'active',
        },
        {
          externalId: 'u-3',
          email: 'david@tum-blockchain.com',
          role: NOTION_AUDIT_FALLBACK_ROLE,
          status: 'active',
        },
      ],
    )
  })
})

describe('Notion adapter — dryRunDiff protection & Board Group vs Teamspace manual instructions', () => {
  test('dryRunDiff uses manualOnly and protects it@tum-blockchain.com from removal', async () => {
    const adapter = createNotionAdapter({
      fetchFn: async () =>
        makeJsonResponse({
          object: 'list',
          results: [
            {
              id: 'u-it',
              type: 'person',
              person: { email: 'IT@TUM-BLOCKCHAIN.COM' },
            },
            {
              id: 'u-stale',
              type: 'person',
              person: { email: 'former@tum-blockchain.com' },
            },
          ],
          has_more: false,
          next_cursor: null,
        }),
    })

    const diff = await adapter.dryRunDiff(
      [
        {
          memberId: 1,
          email: 'president@tum-blockchain.com',
          targetRole: NOTION_BOARD_GROUP_ROLE,
        },
        {
          memberId: 2,
          email: 'dev@tum-blockchain.com',
          targetRole: NOTION_TEAMSPACE_MEMBER_ROLE,
          metadata: { teamspaces: ['IT & Dev', 'Education'] },
        },
      ],
      {
        secrets: createInMemorySecretProvider({
          'notion.api_token': 'ntn_diff_token',
        }),
        dryRun: true,
      },
    )

    assert.equal(diff.adapterId, 'notion')
    assert.deepEqual(diff.toGrant, [])
    assert.deepEqual(diff.toRevoke, [])
    assert.deepEqual(diff.toUpdate, [])
    assert.deepEqual(diff.protectedSkipped, ['it@tum-blockchain.com'])

    assert.equal(diff.manualTasks.length, 3)
    assert.deepEqual(
      diff.manualTasks.map((t) => ({
        action: t.action,
        identifier: t.identifier,
        desiredRole: t.desiredRole,
        originalAction: t.metadata?.originalAction,
      })),
      [
        {
          action: 'manual_task',
          identifier: 'president@tum-blockchain.com',
          desiredRole: 'board_group',
          originalAction: 'grant',
        },
        {
          action: 'manual_task',
          identifier: 'dev@tum-blockchain.com',
          desiredRole: 'teamspace_member',
          originalAction: 'grant',
        },
        {
          action: 'manual_task',
          identifier: 'former@tum-blockchain.com',
          desiredRole: undefined,
          originalAction: 'revoke',
        },
      ],
    )
  })

  test('dryRunDiff reports existing members as unchanged because the API does not show groups or teamspaces', async () => {
    const adapter = createNotionAdapter({
      fetchFn: async () =>
        Response.json({
          results: ['Board@tum.de', 'member@tum.de'].map((email, i) => ({
            id: `user-${i}`,
            type: 'person',
            person: { email },
          })),
          has_more: false,
        }),
    })
    const diff = await adapter.dryRunDiff(
      [
        { memberId: 1, email: 'board@tum.de', targetRole: 'board_group' },
        { memberId: 2, email: 'member@tum.de', targetRole: 'teamspace_member' },
      ],
      {
        secrets: createInMemorySecretProvider({ 'notion.api_token': 'ntn_test' }),
        dryRun: true,
      },
    )
    assert.equal(diff.unchangedCount, 2)
    assert.deepEqual(diff.manualTasks, [])
  })

  test('dryRunDiff does not propose an invite for a member without an address', async () => {
    const adapter = createNotionAdapter({
      fetchFn: async () => Response.json({ results: [], has_more: false }),
    })
    const diff = await adapter.dryRunDiff(
      [{ memberId: 7, email: '', targetRole: 'teamspace_member' }],
      {
        secrets: createInMemorySecretProvider({ 'notion.api_token': 'ntn_test' }),
        dryRun: true,
      },
    )
    assert.deepEqual(diff.manualTasks, [])
    assert.deepEqual(diff.unmappedIdentities.map((u) => u.memberId), [7])
  })

  test('grantAccess & revokeAccess emit distinct actionable instructions for Board group vs individual teamspaces without HTTP calls', async () => {
    let fetchCalled = false
    const adapter = createNotionAdapter({
      fetchFn: async () => {
        fetchCalled = true
        return makeJsonResponse({ results: [] })
      },
    })

    const ctx = { secrets: createInMemorySecretProvider() }

    const grantResults = await adapter.grantAccess(
      [
        {
          action: 'manual_task',
          identifier: 'vp@tum-blockchain.com',
          desiredRole: NOTION_BOARD_GROUP_ROLE,
          reason: 'Board member Notion access',
          metadata: { originalAction: 'grant' },
        },
        {
          action: 'manual_task',
          identifier: 'member@tum-blockchain.com',
          desiredRole: NOTION_TEAMSPACE_MEMBER_ROLE,
          reason: 'Department teamspace access',
          metadata: {
            originalAction: 'grant',
            teamspaces: ['IT & Dev', 'Marketing', 'IT & Dev'],
          },
        },
        {
          action: 'manual_task',
          identifier: 'other@tum-blockchain.com',
          desiredRole: NOTION_TEAMSPACE_MEMBER_ROLE,
          reason: 'Teamspace access without explicit list',
          metadata: { originalAction: 'grant' },
        },
      ],
      ctx,
    )

    assert.equal(grantResults.length, 3)

    // Board group instruction
    assert.equal(grantResults[0].adapterId, 'notion')
    assert.equal(grantResults[0].outcome, 'queued_manual')
    assert.match(grantResults[0].details, /vp@tum-blockchain\.com/)
    assert.match(grantResults[0].details, /Board group/)
    assert.match(grantResults[0].details, /all TBC Notion teamspaces and workspaces/)
    assert.match(grantResults[0].details, /Board \/ Head of IT/)

    // Individual teamspace instruction (deduplicated & explicit, warns against blanket access)
    assert.equal(grantResults[1].outcome, 'queued_manual')
    assert.match(grantResults[1].details, /member@tum-blockchain\.com/)
    assert.match(grantResults[1].details, /IT & Dev, Marketing/)
    assert.match(grantResults[1].details, /individually/)
    assert.match(grantResults[1].details, /Do NOT add them to the Board group/)

    // Missing metadata.teamspaces safeguard
    assert.equal(grantResults[2].outcome, 'queued_manual')
    assert.match(grantResults[2].details, /no explicit metadata\.teamspaces listed/)
    assert.match(grantResults[2].details, /Do NOT add them to the Board group/)

    const revokeResults = await adapter.revokeAccess(
      [
        {
          action: 'manual_task',
          identifier: 'ex-board@tum-blockchain.com',
          currentRole: NOTION_BOARD_GROUP_ROLE,
          reason: 'Board term ended',
          metadata: { originalAction: 'revoke' },
        },
        {
          action: 'manual_task',
          identifier: 'ex-member@tum-blockchain.com',
          currentRole: NOTION_TEAMSPACE_MEMBER_ROLE,
          reason: 'Member left department',
          metadata: {
            originalAction: 'revoke',
            teamspaces: ['Marketing', 'Events'],
          },
        },
        {
          action: 'manual_task',
          identifier: 'audited-stale@tum-blockchain.com',
          currentRole: NOTION_AUDIT_FALLBACK_ROLE,
          reason: 'No longer entitled',
          metadata: { originalAction: 'revoke' },
        },
      ],
      ctx,
    )

    assert.equal(revokeResults.length, 3)

    assert.equal(revokeResults[0].outcome, 'queued_manual')
    assert.match(revokeResults[0].details, /Remove ex-board@tum-blockchain\.com from the Board group/)

    assert.equal(revokeResults[1].outcome, 'queued_manual')
    assert.match(revokeResults[1].details, /Remove ex-member@tum-blockchain\.com individually/)
    assert.match(revokeResults[1].details, /Marketing, Events/)

    assert.equal(revokeResults[2].outcome, 'queued_manual')
    assert.match(revokeResults[2].details, /Remove audited-stale@tum-blockchain\.com/)
    assert.match(revokeResults[2].details, /Settings & members -> People/)

    assert.equal(fetchCalled, false)
  })
})

describe('Notion adapter — healthCheck & API error handling', () => {
  test('healthCheck reports ok in pure manual mode and validates GET /v1/users/me when token is configured', async () => {
    const calls = []
    const adapter = createNotionAdapter({
      fetchFn: async (url, init) => {
        calls.push({ url: String(url), headers: init.headers })
        return makeJsonResponse({
          object: 'user',
          id: 'bot-1',
          type: 'bot',
          name: 'TBC Access Audit',
        })
      },
    })

    // Pure manual mode (no token) -> ok: true, no HTTP calls
    const manualHealth = await adapter.healthCheck({
      secrets: createInMemorySecretProvider(),
    })
    assert.equal(manualHealth.ok, true)
    assert.match(manualHealth.details, /pure manual mode/)
    assert.match(manualHealth.details, /notion\.api_token/)
    assert.equal(calls.length, 0)

    // Configured token -> GET /v1/users/me
    const apiHealth = await adapter.healthCheck({
      secrets: createInMemorySecretProvider({
        'notion.api_token': 'ntn_health_token',
      }),
    })
    assert.equal(apiHealth.ok, true)
    assert.match(apiHealth.details, /TBC Access Audit/)
    assert.equal(calls.length, 1)
    assert.equal(calls[0].url, 'https://api.notion.com/v1/users/me')
    assert.equal(calls[0].headers['Notion-Version'], '2022-06-28')

    // Unauthorized token -> ok: false
    const unauthAdapter = createNotionAdapter({
      fetchFn: async () => makeJsonResponse({ message: 'API token is invalid.' }, 401),
    })
    const unauthHealth = await unauthAdapter.healthCheck({
      secrets: createInMemorySecretProvider({ 'notion.api_token': 'ntn_bad' }),
    })
    assert.equal(unauthHealth.ok, false)
    assert.match(unauthHealth.details, /401/)

    // Network error -> ok: false
    const netFailAdapter = createNotionAdapter({
      fetchFn: async () => {
        throw new Error('ENOTFOUND')
      },
    })
    const netHealth = await netFailAdapter.healthCheck({
      secrets: createInMemorySecretProvider({ 'notion.api_token': 'ntn_net' }),
    })
    assert.equal(netHealth.ok, false)
    assert.match(netHealth.details, /ENOTFOUND/)
  })

  test('listAccess surfaces HTTP/payload errors safely without leaking notion.api_token', async () => {
    const secretToken = 'ntn_super_secret_do_not_leak'
    const rateLimited = createNotionAdapter({
      fetchFn: async () => makeJsonResponse('Rate limited', 429),
    })

    await assert.rejects(
      () =>
        rateLimited.listAccess({
          secrets: createInMemorySecretProvider({
            'notion.api_token': secretToken,
          }),
        }),
      (err) => {
        assert.match(err.message, /429/)
        assert.doesNotMatch(err.message, new RegExp(secretToken))
        return true
      },
    )

    const badPayload = createNotionAdapter({
      fetchFn: async () => makeJsonResponse({ unexpected: true }, 200),
    })
    await assert.rejects(
      () =>
        badPayload.listAccess({
          secrets: createInMemorySecretProvider({
            'notion.api_token': 'ntn_ok',
          }),
        }),
      /unexpected payload shape/,
    )
  })
})
