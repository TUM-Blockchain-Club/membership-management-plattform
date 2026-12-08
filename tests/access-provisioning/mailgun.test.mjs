import assert from 'node:assert/strict'
import test, { describe } from 'node:test'
import {
  loadProvisioningModule,
  runAdapterContractTests,
} from './contract.helper.mjs'

const { createInMemorySecretProvider, MissingSecretError } =
  loadProvisioningModule('secrets.ts')

const {
  MAILGUN_ACCOUNT_ROLES,
  MAILGUN_API_KEY_ENV_VAR,
  MAILGUN_API_KEY_SECRET_NAME,
  MAILGUN_EU_BASE_URL,
  MAILGUN_REGION_ENV_VAR,
  MAILGUN_REGION_SECRET_NAME,
  MAILGUN_US_BASE_URL,
  buildMailgunAuthHeader,
  createMailgunAdapter,
  mailgunAdapter,
  resolveMailgunBaseUrl,
} = loadProvisioningModule('adapters/mailgun/index.ts')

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

const contractUsers = [
  {
    id: 'mg-1',
    email: 'it@tum-blockchain.com',
    role: 'admin',
    name: 'TBC IT',
  },
  {
    id: 'mg-2',
    email: 'alice@tum-blockchain.com',
    role: 'developer',
    name: 'Alice',
  },
  {
    id: 'mg-3',
    email: 'former@tum-blockchain.com',
    role: 'support',
    name: 'Former Member',
  },
]

let contractRequests = []

runAdapterContractTests({
  name: 'mailgunAdapter (hybrid EU audit + manual panel)',
  createAdapter: () => {
    contractRequests = []
    return createMailgunAdapter({
      fetchFn: async (url, init = {}) => {
        contractRequests.push({
          url: String(url),
          method: init.method ?? 'GET',
        })
        const parsed = new URL(String(url))
        if (parsed.pathname === '/v5/users') {
          const skip = Number(parsed.searchParams.get('skip') ?? 0)
          const limit = Number(parsed.searchParams.get('limit') ?? 100)
          const slice = contractUsers.slice(skip, skip + limit)
          return makeJsonResponse({ users: slice, total: contractUsers.length })
        }
        if (parsed.pathname === '/v5/users/me') {
          return makeJsonResponse({
            user: { id: 'mg-1', email: 'it@tum-blockchain.com', role: 'admin' },
          })
        }
        return makeJsonResponse({ message: 'Not Found' }, 404)
      },
    })
  },
  createContext: ({ dryRun = true } = {}) => ({
    secrets: createInMemorySecretProvider({
      'mailgun.api_key': 'key-contract-test-123',
    }),
    dryRun,
  }),
  sampleDesired: [
    {
      memberId: 1,
      email: 'alice@tum-blockchain.com',
      targetRole: 'admin',
    },
    {
      memberId: 2,
      email: 'new-board@tum-blockchain.com',
      targetRole: 'basic',
    },
  ],
  sampleActual: contractUsers.map((u) => ({
    externalId: u.id,
    email: u.email,
    role: u.role,
    status: 'active',
  })),
  expectManualOnly: true,
  assertNoMutations: () => {
    assert.ok(
      contractRequests.every((req) => req.method === 'GET'),
      'dryRunDiff must only issue GET requests to Mailgun',
    )
  },
})

describe('Mailgun adapter — metadata, region & auth', () => {
  test('exposes expected metadata, secrets, and hybrid capabilities on default mailgunAdapter', () => {
    assert.equal(mailgunAdapter.id, 'mailgun')
    assert.equal(mailgunAdapter.displayName, 'Mailgun (EU Account Users)')
    assert.equal(mailgunAdapter.mode, 'hybrid')
    assert.equal(mailgunAdapter.identityKey, 'email')

    assert.deepEqual(mailgunAdapter.capabilities, {
      canList: true,
      canGrant: false,
      canRevoke: false,
      canUpdateRole: false,
      supportsDryRun: true,
    })

    const apiKeySecret = mailgunAdapter.requiredSecrets.find(
      (s) => s.name === MAILGUN_API_KEY_SECRET_NAME,
    )
    const regionSecret = mailgunAdapter.requiredSecrets.find(
      (s) => s.name === MAILGUN_REGION_SECRET_NAME,
    )

    assert.ok(apiKeySecret)
    assert.equal(apiKeySecret.envVar, MAILGUN_API_KEY_ENV_VAR)
    assert.equal(apiKeySecret.required, true)

    assert.ok(regionSecret)
    assert.equal(regionSecret.envVar, MAILGUN_REGION_ENV_VAR)
    assert.equal(regionSecret.required, false)

    assert.deepEqual(MAILGUN_ACCOUNT_ROLES, [
      'admin',
      'developer',
      'support',
      'billing',
      'basic',
    ])
  })

  test('defaults to EU base URL (https://api.eu.mailgun.net) and supports US override', async () => {
    assert.equal(resolveMailgunBaseUrl(), MAILGUN_EU_BASE_URL)
    assert.equal(resolveMailgunBaseUrl(null), MAILGUN_EU_BASE_URL)
    assert.equal(resolveMailgunBaseUrl('eu'), MAILGUN_EU_BASE_URL)
    assert.equal(resolveMailgunBaseUrl('EU'), MAILGUN_EU_BASE_URL)
    assert.equal(resolveMailgunBaseUrl('us'), MAILGUN_US_BASE_URL)
    assert.equal(resolveMailgunBaseUrl(' US '), MAILGUN_US_BASE_URL)

    const seenUrls = []
    const adapter = createMailgunAdapter({
      fetchFn: async (url) => {
        seenUrls.push(String(url))
        return makeJsonResponse({ users: [], total: 0 })
      },
    })

    // Default (no mailgun.region secret) -> EU
    await adapter.listAccess({
      secrets: createInMemorySecretProvider({
        'mailgun.api_key': 'key-eu-default',
      }),
    })

    // Explicit EU -> EU
    await adapter.listAccess({
      secrets: createInMemorySecretProvider({
        'mailgun.api_key': 'key-eu-explicit',
        'mailgun.region': 'eu',
      }),
    })

    // US override -> US
    await adapter.listAccess({
      secrets: createInMemorySecretProvider({
        'mailgun.api_key': 'key-us-override',
        'mailgun.region': 'US',
      }),
    })

    assert.equal(seenUrls[0], 'https://api.eu.mailgun.net/v5/users?limit=100&skip=0')
    assert.equal(seenUrls[1], 'https://api.eu.mailgun.net/v5/users?limit=100&skip=0')
    assert.equal(seenUrls[2], 'https://api.mailgun.net/v5/users?limit=100&skip=0')
  })

  test('sends HTTP Basic Auth header (api:<apiKey> base64-encoded)', async () => {
    const apiKey = 'key-super-secret-value-42'
    const expectedAuth = `Basic ${Buffer.from(`api:${apiKey}`, 'utf8').toString('base64')}`
    assert.equal(buildMailgunAuthHeader(apiKey), expectedAuth)

    const capturedHeaders = []
    const adapter = createMailgunAdapter({
      fetchFn: async (_url, init) => {
        capturedHeaders.push(init.headers)
        return makeJsonResponse({ users: [], total: 0 })
      },
    })

    await adapter.listAccess({
      secrets: createInMemorySecretProvider({ 'mailgun.api_key': apiKey }),
    })

    assert.equal(capturedHeaders.length, 1)
    assert.equal(capturedHeaders[0].Authorization, expectedAuth)
    assert.equal(capturedHeaders[0].Accept, 'application/json')
  })
})

describe('Mailgun adapter — pagination, diff, protection & manual tasks', () => {
  test('paginates GET /v5/users until exhausted and maps all Mailgun roles with status active', async () => {
    const allUsers = [
      { id: 'u1', email: 'it@tum-blockchain.com', role: 'admin' },
      { id: 'u2', email: 'dev@tum-blockchain.com', role: 'developer' },
      { id: 'u3', email: 'sup@tum-blockchain.com', role: 'support' },
      { id: 'u4', email: 'bill@tum-blockchain.com', role: 'billing' },
      { id: 'u5', email: 'analyst@tum-blockchain.com', role: 'basic' },
    ]

    const requests = []
    const adapter = createMailgunAdapter({
      pageLimit: 2,
      fetchFn: async (url) => {
        requests.push(String(url))
        const parsed = new URL(String(url))
        const limit = Number(parsed.searchParams.get('limit'))
        const skip = Number(parsed.searchParams.get('skip'))
        const page = allUsers.slice(skip, skip + limit)
        return makeJsonResponse({ users: page, total: allUsers.length })
      },
    })

    const records = await adapter.listAccess({
      secrets: createInMemorySecretProvider({ 'mailgun.api_key': 'key-page' }),
    })

    assert.deepEqual(requests, [
      'https://api.eu.mailgun.net/v5/users?limit=2&skip=0',
      'https://api.eu.mailgun.net/v5/users?limit=2&skip=2',
      'https://api.eu.mailgun.net/v5/users?limit=2&skip=4',
    ])

    assert.equal(records.length, 5)
    assert.deepEqual(
      records.map((r) => ({
        externalId: r.externalId,
        email: r.email,
        role: r.role,
        status: r.status,
      })),
      [
        { externalId: 'u1', email: 'it@tum-blockchain.com', role: 'admin', status: 'active' },
        { externalId: 'u2', email: 'dev@tum-blockchain.com', role: 'developer', status: 'active' },
        { externalId: 'u3', email: 'sup@tum-blockchain.com', role: 'support', status: 'active' },
        { externalId: 'u4', email: 'bill@tum-blockchain.com', role: 'billing', status: 'active' },
        { externalId: 'u5', email: 'analyst@tum-blockchain.com', role: 'basic', status: 'active' },
      ],
    )
    assert.deepEqual(records[0].raw, allUsers[0])
  })

  test('detects drift into manualTasks and protects it@tum-blockchain.com from removal', async () => {
    const adapter = createMailgunAdapter({
      fetchFn: async () =>
        makeJsonResponse({
          users: [
            { id: 'mg-it', email: 'IT@TUM-BLOCKCHAIN.COM', role: 'admin' },
            { id: 'mg-keep', email: 'keep@tum-blockchain.com', role: 'developer' },
            { id: 'mg-drift', email: 'drift@tum-blockchain.com', role: 'basic' },
            { id: 'mg-stale', email: 'stale@tum-blockchain.com', role: 'support' },
          ],
          total: 4,
        }),
    })

    const diff = await adapter.dryRunDiff(
      [
        { memberId: 1, email: 'keep@tum-blockchain.com', targetRole: 'developer' },
        { memberId: 2, email: 'drift@tum-blockchain.com', targetRole: 'admin' },
        { memberId: 3, email: 'invite@tum-blockchain.com', targetRole: 'billing' },
      ],
      {
        secrets: createInMemorySecretProvider({ 'mailgun.api_key': 'key-diff' }),
        dryRun: true,
      },
    )

    assert.equal(diff.adapterId, 'mailgun')
    assert.equal(diff.unchangedCount, 1)
    assert.deepEqual(diff.toGrant, [])
    assert.deepEqual(diff.toRevoke, [])
    assert.deepEqual(diff.toUpdate, [])
    assert.deepEqual(diff.protectedSkipped, ['it@tum-blockchain.com'])

    assert.deepEqual(
      diff.manualTasks.map((t) => ({
        action: t.action,
        identifier: t.identifier,
        originalAction: t.metadata?.originalAction,
        currentRole: t.currentRole,
        desiredRole: t.desiredRole,
      })),
      [
        {
          action: 'manual_task',
          identifier: 'invite@tum-blockchain.com',
          originalAction: 'grant',
          currentRole: undefined,
          desiredRole: 'billing',
        },
        {
          action: 'manual_task',
          identifier: 'drift@tum-blockchain.com',
          originalAction: 'update',
          currentRole: 'basic',
          desiredRole: 'admin',
        },
        {
          action: 'manual_task',
          identifier: 'stale@tum-blockchain.com',
          originalAction: 'revoke',
          currentRole: 'support',
          desiredRole: undefined,
        },
      ],
    )
  })

  test('grantAccess & revokeAccess queue manual Control Panel instructions without making HTTP calls', async () => {
    let fetchCalled = false
    const adapter = createMailgunAdapter({
      ownerRole: 'Head of IT',
      fetchFn: async () => {
        fetchCalled = true
        return makeJsonResponse({ users: [] })
      },
    })

    const logs = []
    const ctx = {
      secrets: createInMemorySecretProvider(),
      logger: {
        info: (msg, meta) => logs.push({ level: 'info', msg, meta }),
        warn: (msg, meta) => logs.push({ level: 'warn', msg, meta }),
        error: (msg, meta) => logs.push({ level: 'error', msg, meta }),
      },
    }

    const grantResults = await adapter.grantAccess(
      [
        {
          action: 'manual_task',
          identifier: 'new@tum-blockchain.com',
          desiredRole: 'developer',
          reason: 'Grant developer access',
          metadata: { originalAction: 'grant' },
        },
        {
          action: 'manual_task',
          identifier: 'upgrade@tum-blockchain.com',
          currentRole: 'basic',
          desiredRole: 'admin',
          reason: 'Update role from basic to admin',
          metadata: { originalAction: 'update' },
        },
      ],
      ctx,
    )

    assert.equal(grantResults.length, 2)
    assert.equal(grantResults[0].adapterId, 'mailgun')
    assert.equal(grantResults[0].outcome, 'queued_manual')
    assert.match(grantResults[0].details, /Mailgun Control Panel > User Management/)
    assert.match(grantResults[0].details, /new@tum-blockchain\.com/)
    assert.match(grantResults[0].details, /developer/)
    assert.match(grantResults[0].details, /Head of IT/)
    assert.match(grantResults[0].details, /GET \/v5\/users/)

    assert.equal(grantResults[1].outcome, 'queued_manual')
    assert.match(grantResults[1].details, /Update user upgrade@tum-blockchain\.com/)
    assert.match(grantResults[1].details, /basic.*admin/)

    const revokeResults = await adapter.revokeAccess(
      [
        {
          action: 'manual_task',
          identifier: 'stale@tum-blockchain.com',
          currentRole: 'support',
          reason: 'Revoke support access',
          metadata: { originalAction: 'revoke' },
        },
      ],
      ctx,
    )

    assert.equal(revokeResults.length, 1)
    assert.equal(revokeResults[0].adapterId, 'mailgun')
    assert.equal(revokeResults[0].outcome, 'queued_manual')
    assert.match(revokeResults[0].details, /Remove user stale@tum-blockchain\.com/)
    assert.match(revokeResults[0].details, /Mailgun Control Panel > User Management/)
    assert.match(revokeResults[0].details, /GET \/v5\/users/)

    assert.equal(fetchCalled, false)
    assert.equal(logs.length, 3)
  })
})

describe('Mailgun adapter — healthCheck & error handling', () => {
  test('healthCheck calls GET {baseUrl}/v5/users/me and reports ok/failure states', async () => {
    const calls = []
    const adapter = createMailgunAdapter({
      fetchFn: async (url, init) => {
        calls.push({ url: String(url), auth: init.headers.Authorization })
        return makeJsonResponse({
          user: { id: 'me-1', email: 'it@tum-blockchain.com', role: 'admin' },
        })
      },
    })

    // Success (EU default)
    const okResult = await adapter.healthCheck({
      secrets: createInMemorySecretProvider({ 'mailgun.api_key': 'key-health' }),
    })
    assert.equal(okResult.ok, true)
    assert.match(okResult.details, /https:\/\/api\.eu\.mailgun\.net/)
    assert.match(okResult.details, /it@tum-blockchain\.com/)
    assert.equal(calls[0].url, 'https://api.eu.mailgun.net/v5/users/me')
    assert.equal(calls[0].auth, buildMailgunAuthHeader('key-health'))

    // Missing API key -> ok: false without calling fetch
    const missingResult = await adapter.healthCheck({
      secrets: createInMemorySecretProvider(),
    })
    assert.equal(missingResult.ok, false)
    assert.match(missingResult.details, /mailgun\.api_key/)
    assert.equal(calls.length, 1)

    // HTTP 401 -> ok: false
    const unauthorizedAdapter = createMailgunAdapter({
      fetchFn: async () => makeJsonResponse({ message: 'Forbidden' }, 401),
    })
    const unauthResult = await unauthorizedAdapter.healthCheck({
      secrets: createInMemorySecretProvider({
        'mailgun.api_key': 'bad-key',
        'mailgun.region': 'us',
      }),
    })
    assert.equal(unauthResult.ok, false)
    assert.match(unauthResult.details, /401/)
    assert.match(unauthResult.details, /us/)

    // Network failure -> ok: false
    const networkFailAdapter = createMailgunAdapter({
      fetchFn: async () => {
        throw new Error('ECONNREFUSED')
      },
    })
    const netResult = await networkFailAdapter.healthCheck({
      secrets: createInMemorySecretProvider({ 'mailgun.api_key': 'key-net' }),
    })
    assert.equal(netResult.ok, false)
    assert.match(netResult.details, /ECONNREFUSED/)
  })

  test('listAccess throws MissingSecretError when mailgun.api_key is absent and surfaces API/payload errors safely', async () => {
    const adapter = createMailgunAdapter({
      fetchFn: async () => makeJsonResponse({ users: [] }),
    })

    await assert.rejects(
      () => adapter.listAccess({ secrets: createInMemorySecretProvider() }),
      (err) => {
        assert.ok(err instanceof MissingSecretError)
        assert.equal(err.secretName, 'mailgun.api_key')
        assert.equal(err.envVar, 'MAILGUN_API_KEY')
        return true
      },
    )

    const secretKey = 'key-never-leak-this-secret'
    const rateLimitedAdapter = createMailgunAdapter({
      fetchFn: async () => makeJsonResponse('Rate limit exceeded', 429),
    })
    await assert.rejects(
      () =>
        rateLimitedAdapter.listAccess({
          secrets: createInMemorySecretProvider({ 'mailgun.api_key': secretKey }),
        }),
      (err) => {
        assert.match(err.message, /429/)
        assert.doesNotMatch(err.message, new RegExp(secretKey))
        return true
      },
    )

    const badPayloadAdapter = createMailgunAdapter({
      fetchFn: async () => makeJsonResponse({ unexpected: true }, 200),
    })
    await assert.rejects(
      () =>
        badPayloadAdapter.listAccess({
          secrets: createInMemorySecretProvider({ 'mailgun.api_key': 'key-ok' }),
        }),
      /unexpected payload shape/,
    )
  })
})
