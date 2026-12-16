import assert from 'node:assert/strict'
import test, { describe } from 'node:test'

import {
  loadProvisioningModule,
  runAdapterContractTests,
} from './contract.helper.mjs'

const secretsMod = loadProvisioningModule('secrets.ts')
const tallyMod = loadProvisioningModule('adapters/tally/index.ts')

const { createInMemorySecretProvider } = secretsMod
const {
  createTallyAdapter,
  tallyAdapter,
  TALLY_ADAPTER_ID,
  TALLY_DEFAULT_BASE_URL,
  TALLY_OWNERSHIP_PREREQUISITE_NOTE,
  parseTallyWorkspaceIds,
} = tallyMod

const DEFAULT_SECRETS = {
  'tally.api_key': 'tly-test-secret-key',
  'tally.organization_id': 'org_tbc_001',
  'tally.workspace_id': 'ws_tbc_main',
}

function jsonResponse(body, { status = 200, headers = {} } = {}) {
  return new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json',
      ...headers,
    },
  })
}

function createTestContext(overrides = {}) {
  return {
    secrets: createInMemorySecretProvider({
      ...DEFAULT_SECRETS,
      ...(overrides.secrets ?? {}),
    }),
    dryRun: overrides.dryRun ?? false,
  }
}

function createContractMockFetch(records) {
  const requests = []
  const fetchFn = async (url, init = {}) => {
    const method = (init.method ?? 'GET').toUpperCase()
    requests.push({ method, url, init })
    const parsed = new URL(url)

    assert.equal(init.headers?.Authorization, 'Bearer tly-test-secret-key')

    if (
      method === 'GET' &&
      parsed.pathname === '/organizations/org_tbc_001/users'
    ) {
      return jsonResponse(
        records
          .filter((r) => r.status !== 'pending_invite')
          .map((r) => ({
            id: r.externalId.replace(/^user:/, ''),
            email: r.email,
            organizationId: 'org_tbc_001',
            isDeleted: r.status === 'inactive',
          })),
      )
    }

    if (
      method === 'GET' &&
      parsed.pathname === '/organizations/org_tbc_001/invites'
    ) {
      return jsonResponse(
        records
          .filter((r) => r.status === 'pending_invite')
          .map((r) => ({
            id: r.externalId.replace(/^invite:/, ''),
            email: r.email,
            organizationId: 'org_tbc_001',
          })),
      )
    }

    return jsonResponse(
      { message: `Unhandled ${method} ${url}` },
      { status: 404 },
    )
  }

  return { fetchFn, requests }
}

const contractSampleActual = [
  {
    externalId: 'user:usr_it_owner',
    email: 'it@tum-blockchain.com',
    role: 'member',
    status: 'active',
  },
  {
    externalId: 'user:usr_alice',
    email: 'alice@tum-blockchain.com',
    role: 'member',
    status: 'active',
  },
  {
    externalId: 'invite:inv_pending',
    email: 'pending@tum-blockchain.com',
    role: 'member',
    status: 'pending_invite',
  },
]

const contractSampleDesired = [
  {
    memberId: 1,
    email: 'alice@tum-blockchain.com',
    targetRole: 'member',
  },
  {
    memberId: 2,
    email: 'bob@tum-blockchain.com',
    targetRole: 'admin',
  },
]

let lastContractRequests = []

runAdapterContractTests({
  name: 'tally',
  createAdapter: () => {
    const mock = createContractMockFetch(contractSampleActual)
    lastContractRequests = mock.requests
    return createTallyAdapter({ fetchFn: mock.fetchFn })
  },
  createContext: ({ dryRun }) => createTestContext({ dryRun }),
  sampleDesired: contractSampleDesired,
  sampleActual: contractSampleActual,
  assertNoMutations: () => {
    const nonGetCalls = lastContractRequests.filter((r) => r.method !== 'GET')
    assert.deepEqual(nonGetCalls, [])
  },
})

describe('tally adapter — unit tests', () => {
  test('default singleton exposes expected metadata, capabilities, and secrets', () => {
    assert.equal(tallyAdapter.id, TALLY_ADAPTER_ID)
    assert.equal(tallyAdapter.displayName, 'Tally Forms')
    assert.equal(tallyAdapter.mode, 'hybrid')
    assert.equal(tallyAdapter.identityKey, 'email')
    assert.deepEqual(tallyAdapter.capabilities, {
      canList: true,
      canGrant: true,
      canRevoke: true,
      canUpdateRole: false,
      supportsDryRun: true,
    })
    assert.deepEqual(
      tallyAdapter.requiredSecrets.map((s) => s.name),
      [
        'tally.api_key',
        'tally.workspace_id',
        'tally.organization_id',
        'tally.protected_emails',
      ],
    )
    assert.equal(TALLY_DEFAULT_BASE_URL, 'https://api.tally.so')
  })

  test('parseTallyWorkspaceIds handles single ID, comma/semicolon list, and JSON array', () => {
    assert.deepEqual(parseTallyWorkspaceIds('ws_1'), ['ws_1'])
    assert.deepEqual(parseTallyWorkspaceIds('ws_1, ws_2; ws_1'), [
      'ws_1',
      'ws_2',
    ])
    assert.deepEqual(parseTallyWorkspaceIds('["ws_a", "ws_b", "ws_a"]'), [
      'ws_a',
      'ws_b',
    ])
  })

  test('listAccess auto-discovers organizationId from GET /users/me and combines active users, deleted users, and pending invites', async () => {
    const requestedPaths = []
    const fetchFn = async (url, init = {}) => {
      const parsed = new URL(url)
      requestedPaths.push(`${init.method ?? 'GET'} ${parsed.pathname}`)

      if (parsed.pathname === '/users/me') {
        return jsonResponse({
          id: 'usr_it',
          email: 'it@tum-blockchain.com',
          organizationId: 'org_discovered',
          isDeleted: false,
        })
      }
      if (parsed.pathname === '/organizations/org_discovered/users') {
        return jsonResponse([
          {
            id: 'usr_it',
            email: 'it@tum-blockchain.com',
            organizationId: 'org_discovered',
            isDeleted: false,
          },
          {
            id: 'usr_deleted',
            email: 'deleted@tum-blockchain.com',
            organizationId: 'org_discovered',
            isDeleted: true,
          },
        ])
      }
      if (parsed.pathname === '/organizations/org_discovered/invites') {
        return jsonResponse([
          // Duplicate of active user should be skipped
          {
            id: 'inv_dup',
            email: 'it@tum-blockchain.com',
            organizationId: 'org_discovered',
          },
          {
            id: 'inv_1',
            email: 'NewUser@tum-blockchain.com',
            organizationId: 'org_discovered',
          },
        ])
      }

      return jsonResponse({ message: 'Not found' }, { status: 404 })
    }

    const adapter = createTallyAdapter({ fetchFn })
    const ctx = {
      secrets: createInMemorySecretProvider({
        'tally.api_key': 'tly-test-secret-key',
      }),
    }

    const records = await adapter.listAccess(ctx)
    assert.deepEqual(requestedPaths, [
      'GET /users/me',
      'GET /organizations/org_discovered/users',
      'GET /organizations/org_discovered/invites',
    ])
    assert.deepEqual(
      records.map((r) => ({
        externalId: r.externalId,
        email: r.email,
        role: r.role,
        status: r.status,
      })),
      [
        {
          externalId: 'user:usr_it',
          email: 'it@tum-blockchain.com',
          role: 'member',
          status: 'active',
        },
        {
          externalId: 'user:usr_deleted',
          email: 'deleted@tum-blockchain.com',
          role: 'member',
          status: 'inactive',
        },
        {
          externalId: 'invite:inv_1',
          email: 'newuser@tum-blockchain.com',
          role: 'member',
          status: 'pending_invite',
        },
      ],
    )
  })

  test('dryRunDiff normalizes leadership roles to flat Tally member and protects it@tum-blockchain.com', async () => {
    const fetchFn = async (url) => {
      const parsed = new URL(url)
      if (parsed.pathname === '/organizations/org_tbc_001/users') {
        return jsonResponse([
          { id: 'u1', email: 'it@tum-blockchain.com', isDeleted: false },
          { id: 'u2', email: 'president@tum-blockchain.com', isDeleted: false },
          { id: 'u3', email: 'former@tum-blockchain.com', isDeleted: false },
        ])
      }
      if (parsed.pathname === '/organizations/org_tbc_001/invites') {
        return jsonResponse([
          { id: 'i1', email: 'stale-invite@tum-blockchain.com' },
        ])
      }
      return jsonResponse({}, { status: 404 })
    }

    const adapter = createTallyAdapter({ fetchFn })
    const diff = await adapter.dryRunDiff(
      [
        // Leadership role "admin" should match existing flat Tally "member" with zero toUpdate
        {
          memberId: 1,
          email: 'president@tum-blockchain.com',
          targetRole: 'admin',
        },
        {
          memberId: 2,
          email: 'new-grantee@tum-blockchain.com',
          targetRole: 'member',
        },
      ],
      createTestContext(),
    )

    assert.equal(diff.unchangedCount, 1)
    assert.deepEqual(diff.toUpdate, [])
    assert.deepEqual(
      diff.toGrant.map((i) => i.identifier),
      ['new-grantee@tum-blockchain.com'],
    )
    // Removing is manual: the workspace is not the club's, so removals become tasks for a person.
    assert.deepEqual(diff.toRevoke, [])
    assert.deepEqual(
      diff.manualTasks.map((i) => ({ id: i.identifier, ext: i.externalId, action: i.action, original: i.metadata?.originalAction })),
      [
        { id: 'former@tum-blockchain.com', ext: 'user:u3', action: 'manual_task', original: 'revoke' },
        { id: 'stale-invite@tum-blockchain.com', ext: 'invite:i1', action: 'manual_task', original: 'revoke' },
      ],
    )
    assert.deepEqual(diff.protectedSkipped, ['it@tum-blockchain.com'])
  })

  test('grantAccess posts invites with workspaceIds (auto-discovering paginated /workspaces when secret omitted) and handles 409 idempotently', async () => {
    const postPayloads = []
    const fetchFn = async (url, init = {}) => {
      const method = (init.method ?? 'GET').toUpperCase()
      const parsed = new URL(url)

      if (method === 'GET' && parsed.pathname === '/workspaces') {
        const page = Number(parsed.searchParams.get('page') ?? '1')
        if (page === 1) {
          return jsonResponse({
            items: [{ id: 'ws_1', name: 'Main' }],
            page: 1,
            limit: 1,
            total: 2,
            hasMore: true,
          })
        }
        return jsonResponse({
          items: [{ id: 'ws_2', name: 'Events' }],
          page: 2,
          limit: 1,
          total: 2,
          hasMore: false,
        })
      }

      if (
        method === 'POST' &&
        parsed.pathname === '/organizations/org_tbc_001/invites'
      ) {
        const body = JSON.parse(init.body)
        postPayloads.push(body)
        if (body.emails === 'already@tum-blockchain.com') {
          return jsonResponse({ message: 'Already invited' }, { status: 409 })
        }
        return jsonResponse({ ok: true }, { status: 201 })
      }

      return jsonResponse({ message: 'Not found' }, { status: 404 })
    }

    const adapter = createTallyAdapter({ fetchFn })
    const ctx = {
      secrets: createInMemorySecretProvider({
        'tally.api_key': 'tly-test-secret-key',
        'tally.organization_id': 'org_tbc_001',
        // omit tally.workspace_id to exercise GET /workspaces pagination discovery
      }),
    }

    const results = await adapter.grantAccess(
      [
        {
          action: 'grant',
          identifier: 'alice@tum-blockchain.com',
          desiredRole: 'member',
          reason: 'Grant Tally workspace access',
        },
        {
          action: 'grant',
          identifier: 'override@tum-blockchain.com',
          desiredRole: 'member',
          reason: 'Grant specific workspace',
          metadata: { workspaceIds: ['ws_custom'] },
        },
        {
          action: 'grant',
          identifier: 'already@tum-blockchain.com',
          desiredRole: 'member',
          reason: 'Idempotent invite',
        },
      ],
      ctx,
    )

    assert.deepEqual(
      results.map((r) => r.outcome),
      ['applied', 'applied', 'skipped'],
    )
    assert.deepEqual(postPayloads, [
      { workspaceIds: ['ws_1', 'ws_2'], emails: 'alice@tum-blockchain.com' },
      { workspaceIds: ['ws_custom'], emails: 'override@tum-blockchain.com' },
      { workspaceIds: ['ws_1', 'ws_2'], emails: 'already@tum-blockchain.com' },
    ])
  })

  test('revokeAccess deletes users & cancels invites, resolves by email fallback, handles 404 idempotently, and explains 403 ownership rule', async () => {
    const deletePaths = []
    const fetchFn = async (url, init = {}) => {
      const method = (init.method ?? 'GET').toUpperCase()
      const parsed = new URL(url)

      if (
        method === 'GET' &&
        parsed.pathname === '/organizations/org_tbc_001/users'
      ) {
        return jsonResponse([
          { id: 'usr_lookup', email: 'lookup@tum-blockchain.com', isDeleted: false },
        ])
      }
      if (
        method === 'GET' &&
        parsed.pathname === '/organizations/org_tbc_001/invites'
      ) {
        return jsonResponse([])
      }

      if (method === 'DELETE') {
        deletePaths.push(parsed.pathname)
        if (parsed.pathname.endsWith('/users/usr_404')) {
          return jsonResponse({ message: 'User not found' }, { status: 404 })
        }
        if (parsed.pathname.endsWith('/users/usr_403')) {
          return jsonResponse(
            { message: 'Only organization creator can remove users' },
            { status: 403 },
          )
        }
        return new Response(null, { status: 204 })
      }

      return jsonResponse({}, { status: 404 })
    }

    const adapter = createTallyAdapter({ fetchFn })
    const results = await adapter.revokeAccess(
      [
        {
          action: 'revoke',
          identifier: 'former@tum-blockchain.com',
          externalId: 'user:usr_123',
          reason: 'Revoke org user',
        },
        {
          action: 'revoke',
          identifier: 'pending@tum-blockchain.com',
          externalId: 'invite:inv_456',
          reason: 'Cancel pending invite',
        },
        {
          action: 'revoke',
          identifier: 'lookup@tum-blockchain.com',
          reason: 'Resolve userId by email fallback',
        },
        {
          action: 'revoke',
          identifier: 'gone@tum-blockchain.com',
          externalId: 'user:usr_404',
          reason: 'Idempotent 404',
        },
        {
          action: 'revoke',
          identifier: 'forbidden@tum-blockchain.com',
          externalId: 'user:usr_403',
          reason: '403 non-creator error',
        },
      ],
      createTestContext(),
    )

    assert.deepEqual(
      results.map((r) => r.outcome),
      ['applied', 'applied', 'applied', 'skipped', 'failed'],
    )
    assert.deepEqual(deletePaths, [
      '/organizations/org_tbc_001/users/usr_123',
      '/organizations/org_tbc_001/invites/inv_456',
      '/organizations/org_tbc_001/users/usr_lookup',
      '/organizations/org_tbc_001/users/usr_404',
      '/organizations/org_tbc_001/users/usr_403',
    ])
    assert.ok(
      results[4].details.includes(TALLY_OWNERSHIP_PREREQUISITE_NOTE),
      '403 failure should include Tally org ownership transfer prerequisite note',
    )
  })

  test('explains the ownership rule when Tally answers a removal with 401 UNAUTHORIZED_ACTION', async () => {
    const adapter = createTallyAdapter({
      organizationId: 'org_tbc_001',
      fetchFn: async () =>
        Response.json(
          {
            message: 'You are not authorized to perform this action',
            errorType: 'UNAUTHORIZED_ACTION',
          },
          { status: 401 },
        ),
    })
    const [result] = await adapter.revokeAccess(
      [
        {
          action: 'revoke',
          identifier: 'former@tum-blockchain.com',
          externalId: 'user:usr_1',
          reason: 'Left',
        },
      ],
      createTestContext(),
    )
    assert.equal(result.outcome, 'failed')
    assert.ok(result.details.includes(TALLY_OWNERSHIP_PREREQUISITE_NOTE))
  })

  test('accounts in tally.protected_emails are never proposed for removal or removed', async () => {
    const deleted = []
    const adapter = createTallyAdapter({
      organizationId: 'org_tbc_001',
      fetchFn: async (url, init = {}) => {
        if (init.method === 'DELETE') {
          deleted.push(url)
          return new Response(null, { status: 204 })
        }
        return Response.json(
          url.endsWith('/users')
            ? [
                { id: 'usr_1', email: 'one@partner.example' },
                { id: 'usr_2', email: 'former@tum-blockchain.com' },
              ]
            : [],
        )
      },
    })
    const ctx = {
      secrets: createInMemorySecretProvider({
        'tally.api_key': 'tly-test',
        'tally.protected_emails': 'One@partner.example, two@partner.example',
      }),
    }
    const diff = await adapter.dryRunDiff([], ctx)
    assert.deepEqual(diff.protectedSkipped, ['one@partner.example'])
    assert.deepEqual(
      diff.manualTasks.map((item) => item.identifier),
      ['former@tum-blockchain.com'],
    )

    const [result] = await adapter.revokeAccess(
      [
        {
          action: 'revoke',
          identifier: 'one@partner.example',
          externalId: 'user:usr_1',
          reason: 'Not a member',
        },
      ],
      ctx,
    )
    assert.equal(result.outcome, 'skipped')
    assert.deepEqual(deleted, [])
  })

  test('healthCheck verifies GET /users/me + workspace and flags non-role-account ownership', async () => {
    const adapter = createTallyAdapter({
      fetchFn: async (url) => {
        const parsed = new URL(url)
        if (parsed.pathname === '/users/me') {
          return jsonResponse({
            id: 'usr_personal',
            email: 'personal@tum-blockchain.com',
            organizationId: 'org_tbc_001',
          })
        }
        if (parsed.pathname === '/workspaces/ws_tbc_main') {
          return jsonResponse({
            id: 'ws_tbc_main',
            name: 'TUM Blockchain Club',
          })
        }
        return jsonResponse({}, { status: 404 })
      },
    })

    const result = await adapter.healthCheck(createTestContext())
    assert.equal(result.ok, true)
    assert.match(result.details, /TUM Blockchain Club/)
    assert.match(result.details, /it@tum-blockchain\.com/)

    const failAdapter = createTallyAdapter({
      fetchFn: async () =>
        jsonResponse({ message: 'Unauthorized' }, { status: 401 }),
    })
    const failResult = await failAdapter.healthCheck(createTestContext())
    assert.equal(failResult.ok, false)
    assert.match(failResult.details, /HTTP 401/)
  })
})

describe('Tally writes are cancellable (Step 4)', () => {
  test('grant and revoke pass the abort signal to their write requests', async () => {
    const writes = []
    const fetchFn = async (url, init = {}) => {
      const method = (init.method ?? 'GET').toUpperCase()
      if (method !== 'GET') writes.push({ method, signal: init.signal })
      if (method === 'POST') return jsonResponse({ ok: true })
      if (method === 'DELETE') return new Response(null, { status: 204 })
      return jsonResponse({ message: 'unexpected' }, { status: 500 })
    }
    const adapter = createTallyAdapter({ fetchFn })
    const controller = new AbortController()
    const ctx = { ...createTestContext(), signal: controller.signal }
    const [granted] = await adapter.grantAccess(
      [{ action: 'grant', identifier: 'new@tum-blockchain.com', desiredRole: 'member', reason: 'Join' }],
      ctx,
    )
    const [revoked] = await adapter.revokeAccess(
      [{ action: 'revoke', identifier: 'old@tum-blockchain.com', externalId: 'user:u_1', reason: 'Leave' }],
      ctx,
    )
    assert.equal(granted.outcome, 'applied')
    assert.equal(revoked.outcome, 'applied')
    assert.deepEqual(writes.map((w) => w.method), ['POST', 'DELETE'])
    assert.ok(writes.every((w) => w.signal === controller.signal))
  })
})
