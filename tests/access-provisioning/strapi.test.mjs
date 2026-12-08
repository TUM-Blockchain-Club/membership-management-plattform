import assert from 'node:assert/strict'
import test, { describe } from 'node:test'
import {
  loadProvisioningModule,
  runAdapterContractTests,
} from './contract.helper.mjs'

const { createInMemorySecretProvider } = loadProvisioningModule('secrets.ts')
const {
  STRAPI_ADAPTER_ID,
  STRAPI_SECRET_NAMES,
  createStrapiAdapter,
  strapiAdapter,
} = loadProvisioningModule('adapters/strapi/index.ts')

function jsonResponse(body, status = 200) {
  return new Response(body === null ? null : JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

const DEFAULT_STRAPI_BASE_URL = 'https://cms.tum-blockchain.com'

const DEFAULT_STRAPI_ROLES = [
  { id: 1, name: 'Super Admin', code: 'strapi-super-admin' },
  { id: 2, name: 'Editor', code: 'strapi-editor' },
  { id: 3, name: 'Author', code: 'strapi-author' },
]

function createMockStrapiServer({
  baseUrl = DEFAULT_STRAPI_BASE_URL,
  users = [],
  roles = DEFAULT_STRAPI_ROLES,
  expectedToken = 'strapi_v5_admin_token',
  v4Email = 'it@tum-blockchain.com',
  v4Password = 'v4_super_secret_password',
  v4Jwt = 'strapi_v4_minted_jwt',
  onRequest,
} = {}) {
  const calls = []

  const fetchFn = async (url, init = {}) => {
    const method = (init.method ?? 'GET').toUpperCase()
    const headers = Object.fromEntries(
      Object.entries(init.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]),
    )
    const body =
      typeof init.body === 'string' && init.body.length > 0
        ? JSON.parse(init.body)
        : undefined
    const record = { method, url, headers, body }
    calls.push(record)

    if (typeof onRequest === 'function') {
      const override = await onRequest(record)
      if (override !== undefined) {
        return override
      }
    }

    if (method === 'POST' && url === `${baseUrl}/admin/login`) {
      if (body?.email === v4Email && body?.password === v4Password) {
        return jsonResponse({ data: { token: v4Jwt } }, 200)
      }
      return jsonResponse({ error: { message: 'Invalid credentials' } }, 401)
    }

    const auth = headers.authorization
    if (auth !== `Bearer ${expectedToken}` && auth !== `Bearer ${v4Jwt}`) {
      return jsonResponse({ error: { message: 'Unauthorized' } }, 401)
    }

    const parsedUrl = new URL(url)

    if (method === 'GET' && parsedUrl.pathname === '/admin/users') {
      const page = Number(parsedUrl.searchParams.get('page') ?? '1')
      const pageSize = Number(parsedUrl.searchParams.get('pageSize') ?? '100')
      const total = users.length
      const pageCount = Math.max(1, Math.ceil(total / pageSize))
      const start = (page - 1) * pageSize
      const results = users.slice(start, start + pageSize)
      return jsonResponse(
        {
          data: {
            results,
            pagination: {
              page,
              pageSize,
              pageCount,
              total,
            },
          },
        },
        200,
      )
    }

    if (method === 'GET' && parsedUrl.pathname === '/admin/roles') {
      return jsonResponse({ data: roles }, 200)
    }

    if (method === 'POST' && parsedUrl.pathname === '/admin/users') {
      return jsonResponse(
        {
          data: {
            id: 999,
            email: body.email,
            firstname: body.firstname,
            lastname: body.lastname,
            isActive: body.isActive,
          },
        },
        201,
      )
    }

    if (method === 'PUT' && parsedUrl.pathname.startsWith('/admin/users/')) {
      return jsonResponse({ data: { updated: true, ...body } }, 200)
    }

    return jsonResponse({ error: { message: `Unhandled ${method} ${url}` } }, 404)
  }

  return { fetchFn, calls }
}

function createStrapiContext({
  baseUrl = DEFAULT_STRAPI_BASE_URL,
  adminToken = 'strapi_v5_admin_token',
  adminEmail = null,
  adminPassword = null,
  dryRun = false,
} = {}) {
  const initial = {}
  if (baseUrl !== null) {
    initial[STRAPI_SECRET_NAMES.baseUrl] = baseUrl
  }
  if (adminToken !== null) {
    initial[STRAPI_SECRET_NAMES.adminToken] = adminToken
  }
  if (adminEmail !== null) {
    initial[STRAPI_SECRET_NAMES.adminEmail] = adminEmail
  }
  if (adminPassword !== null) {
    initial[STRAPI_SECRET_NAMES.adminPassword] = adminPassword
  }
  return {
    secrets: createInMemorySecretProvider(initial),
    dryRun,
  }
}

const contractSampleActual = [
  {
    id: 1,
    email: 'it@tum-blockchain.com',
    isActive: true,
    registrationToken: null,
    roles: [{ id: 1, name: 'Super Admin', code: 'strapi-super-admin' }],
  },
  {
    id: 2,
    email: 'editor@tum-blockchain.com',
    isActive: true,
    registrationToken: null,
    roles: [{ id: 2, name: 'Editor', code: 'strapi-editor' }],
  },
  {
    id: 3,
    email: 'pending@tum-blockchain.com',
    isActive: false,
    registrationToken: 'reg-tok-123',
    roles: [{ id: 3, name: 'Author', code: 'strapi-author' }],
  },
  {
    id: 4,
    email: 'inactive@tum-blockchain.com',
    isActive: false,
    registrationToken: null,
    roles: [{ id: 3, name: 'Author', code: 'strapi-author' }],
  },
]

const contractSampleDesired = [
  {
    memberId: 1,
    email: 'editor@tum-blockchain.com',
    targetRole: 'Editor',
  },
  {
    memberId: 2,
    email: 'new-author@tum-blockchain.com',
    targetRole: 'Author',
  },
]

let contractServer = null

runAdapterContractTests({
  name: 'Strapi Admin Panel adapter',
  createAdapter: () => {
    contractServer = createMockStrapiServer({
      users: contractSampleActual,
    })
    return createStrapiAdapter({ fetchFn: contractServer.fetchFn })
  },
  createContext: ({ dryRun }) => createStrapiContext({ dryRun }),
  sampleActual: contractSampleActual,
  sampleDesired: contractSampleDesired,
  assertNoMutations: () => {
    const mutations = contractServer.calls.filter(
      (call) => call.method !== 'GET',
    )
    assert.deepEqual(
      mutations,
      [],
      `Expected zero mutating requests during dryRunDiff, got ${mutations.length}`,
    )
  },
})

describe('Strapi Admin Panel adapter — unit tests', () => {
  test('default export has expected metadata and required/optional secrets', () => {
    assert.equal(strapiAdapter.id, STRAPI_ADAPTER_ID)
    assert.equal(strapiAdapter.id, 'strapi')
    assert.equal(strapiAdapter.displayName, 'Strapi Admin Panel')
    assert.equal(strapiAdapter.mode, 'automated')
    assert.equal(strapiAdapter.identityKey, 'email')

    const secretsByName = new Map(
      strapiAdapter.requiredSecrets.map((s) => [s.name, s]),
    )
    assert.equal(secretsByName.get('strapi.base_url')?.required, true)
    assert.equal(secretsByName.get('strapi.admin_token')?.required, false)
    assert.equal(secretsByName.get('strapi.admin_email')?.required, false)
    assert.equal(secretsByName.get('strapi.admin_password')?.required, false)
  })

  test('v5 auth prefers strapi.admin_token directly without calling /admin/login', async () => {
    const server = createMockStrapiServer({
      users: contractSampleActual,
      expectedToken: 'v5_direct_token',
    })
    const adapter = createStrapiAdapter({ fetchFn: server.fetchFn })

    const records = await adapter.listAccess(
      createStrapiContext({
        adminToken: 'v5_direct_token',
        adminEmail: 'it@tum-blockchain.com',
        adminPassword: 'v4_super_secret_password',
      }),
    )

    assert.equal(records.length, 4)
    assert.equal(
      server.calls.some((c) => c.url.endsWith('/admin/login')),
      false,
    )
    assert.equal(
      server.calls[0].headers.authorization,
      'Bearer v5_direct_token',
    )
  })

  test('v4 auth falls back to POST /admin/login when strapi.admin_token is absent', async () => {
    const server = createMockStrapiServer({
      users: contractSampleActual.slice(0, 2),
      v4Email: 'it@tum-blockchain.com',
      v4Password: 'v4_super_secret_password',
      v4Jwt: 'minted_jwt_xyz',
    })
    const adapter = createStrapiAdapter({ fetchFn: server.fetchFn })

    const records = await adapter.listAccess(
      createStrapiContext({
        baseUrl: `${DEFAULT_STRAPI_BASE_URL}/`,
        adminToken: null,
        adminEmail: 'it@tum-blockchain.com',
        adminPassword: 'v4_super_secret_password',
      }),
    )

    assert.equal(records.length, 2)
    assert.equal(server.calls.length, 2)
    assert.equal(server.calls[0].method, 'POST')
    assert.equal(server.calls[0].url, `${DEFAULT_STRAPI_BASE_URL}/admin/login`)
    assert.deepEqual(server.calls[0].body, {
      email: 'it@tum-blockchain.com',
      password: 'v4_super_secret_password',
    })
    assert.equal(server.calls[1].method, 'GET')
    assert.equal(server.calls[1].headers.authorization, 'Bearer minted_jwt_xyz')
  })

  test('fails with a clear error when neither v5 admin_token nor v4 email+password is configured', async () => {
    const server = createMockStrapiServer()
    const adapter = createStrapiAdapter({ fetchFn: server.fetchFn })

    await assert.rejects(
      () =>
        adapter.listAccess(
          createStrapiContext({
            adminToken: null,
            adminEmail: null,
            adminPassword: null,
          }),
        ),
      /strapi\.admin_token.*strapi\.admin_email.*strapi\.admin_password/i,
    )

    await assert.rejects(
      () =>
        adapter.listAccess(
          createStrapiContext({
            adminToken: null,
            adminEmail: 'it@tum-blockchain.com',
            adminPassword: null,
          }),
        ),
      /strapi\.admin_password/i,
    )

    assert.equal(server.calls.length, 0)
  })

  test('listAccess paginates across pages and maps active, pending_invite, inactive, and role fallbacks', async () => {
    const users = [
      {
        id: 10,
        email: 'active@tum-blockchain.com',
        isActive: true,
        registrationToken: null,
        roles: [{ id: 2, name: 'Editor', code: 'strapi-editor' }],
      },
      {
        id: 11,
        email: 'pending@tum-blockchain.com',
        isActive: false,
        registrationToken: 'invite-token-abc',
        roles: [{ id: 3, code: 'strapi-author' }],
      },
      {
        id: 12,
        email: 'inactive@tum-blockchain.com',
        isActive: false,
        registrationToken: null,
        roles: [{ id: 3, name: 'Author', code: 'strapi-author' }],
      },
    ]

    const server = createMockStrapiServer({ users })
    const adapter = createStrapiAdapter({
      fetchFn: server.fetchFn,
      pageSize: 2,
    })

    const records = await adapter.listAccess(createStrapiContext())

    assert.equal(records.length, 3)
    assert.equal(server.calls.length, 2)
    assert.equal(
      server.calls[0].url,
      `${DEFAULT_STRAPI_BASE_URL}/admin/users?page=1&pageSize=2`,
    )
    assert.equal(
      server.calls[1].url,
      `${DEFAULT_STRAPI_BASE_URL}/admin/users?page=2&pageSize=2`,
    )

    assert.equal(records[0].externalId, '10')
    assert.equal(records[0].role, 'Editor')
    assert.equal(records[0].status, 'active')

    assert.equal(records[1].externalId, '11')
    assert.equal(records[1].role, 'strapi-author')
    assert.equal(records[1].status, 'pending_invite')

    assert.equal(records[2].externalId, '12')
    assert.equal(records[2].role, 'Author')
    assert.equal(records[2].status, 'inactive')
  })

  test('dryRunDiff protects Super Admin, gates Super Admin grants with requiresApproval, and marks inactive users for reactivation', async () => {
    const server = createMockStrapiServer({
      users: [
        {
          id: 1,
          email: 'it@tum-blockchain.com',
          isActive: true,
          registrationToken: null,
          roles: [{ id: 1, name: 'Super Admin', code: 'strapi-super-admin' }],
        },
        {
          id: 2,
          email: 'backup-admin@tum-blockchain.com',
          isActive: true,
          registrationToken: null,
          roles: [{ id: 1, name: 'Super Admin', code: 'strapi-super-admin' }],
        },
        {
          id: 3,
          email: 'returning@tum-blockchain.com',
          isActive: false,
          registrationToken: null,
          roles: [{ id: 3, name: 'Author', code: 'strapi-author' }],
        },
        {
          id: 4,
          email: 'leaving@tum-blockchain.com',
          isActive: true,
          registrationToken: null,
          roles: [{ id: 2, name: 'Editor', code: 'strapi-editor' }],
        },
      ],
    })
    const adapter = createStrapiAdapter({ fetchFn: server.fetchFn })

    const diff = await adapter.dryRunDiff(
      [
        { memberId: 10, email: 'returning@tum-blockchain.com', targetRole: 'Editor' },
        { memberId: 11, email: 'new-super@tum-blockchain.com', targetRole: 'Super Admin' },
        { memberId: 12, email: 'new-author@tum-blockchain.com', targetRole: 'Author' },
      ],
      createStrapiContext({ dryRun: true }),
    )

    assert.deepEqual(
      diff.protectedSkipped.sort(),
      ['backup-admin@tum-blockchain.com', 'it@tum-blockchain.com'],
    )

    assert.equal(diff.toRevoke.length, 1)
    assert.equal(diff.toRevoke[0].identifier, 'leaving@tum-blockchain.com')
    assert.equal(diff.toRevoke[0].externalId, '4')

    const grants = new Map(diff.toGrant.map((g) => [g.identifier, g]))
    assert.equal(grants.get('returning@tum-blockchain.com')?.externalId, '3')
    assert.equal(grants.get('returning@tum-blockchain.com')?.requiresApproval, undefined)
    assert.equal(grants.get('new-super@tum-blockchain.com')?.requiresApproval, true)
    assert.equal(grants.get('new-author@tum-blockchain.com')?.requiresApproval, undefined)
  })

  test('grantAccess creates new users via POST /admin/users and updates/reactivates via PUT /admin/users/{id}', async () => {
    const server = createMockStrapiServer({
      users: contractSampleActual,
    })
    const adapter = createStrapiAdapter({ fetchFn: server.fetchFn })

    const results = await adapter.grantAccess(
      [
        {
          action: 'grant',
          identifier: 'alice.smith@tum-blockchain.com',
          desiredRole: 'Author',
          reason: 'New content author',
        },
        {
          action: 'grant',
          identifier: 'inactive@tum-blockchain.com',
          externalId: '4',
          desiredRole: 'Editor',
          reason: 'Reactivate returning member',
        },
        {
          action: 'update',
          identifier: 'editor@tum-blockchain.com',
          externalId: '2',
          currentRole: 'Editor',
          desiredRole: 'Author',
          reason: 'Role change',
        },
      ],
      createStrapiContext(),
    )

    assert.equal(results.length, 3)
    assert.equal(results.every((r) => r.outcome === 'applied'), true)

    const createCall = server.calls.find(
      (c) => c.method === 'POST' && c.url === `${DEFAULT_STRAPI_BASE_URL}/admin/users`,
    )
    assert.ok(createCall)
    assert.deepEqual(createCall.body, {
      email: 'alice.smith@tum-blockchain.com',
      firstname: 'Alice',
      lastname: 'Smith',
      roles: [3],
      isActive: true,
    })

    const reactivateCall = server.calls.find(
      (c) => c.method === 'PUT' && c.url === `${DEFAULT_STRAPI_BASE_URL}/admin/users/4`,
    )
    assert.ok(reactivateCall)
    assert.deepEqual(reactivateCall.body, {
      roles: [2],
      isActive: true,
    })

    const updateCall = server.calls.find(
      (c) => c.method === 'PUT' && c.url === `${DEFAULT_STRAPI_BASE_URL}/admin/users/2`,
    )
    assert.ok(updateCall)
    assert.deepEqual(updateCall.body, {
      roles: [3],
      isActive: true,
    })
  })

  test('revokeAccess performs SAFE DEACTIVATION ONLY via PUT { isActive: false } and never calls DELETE', async () => {
    const server = createMockStrapiServer({
      users: [
        {
          id: 20,
          email: 'fallback@tum-blockchain.com',
          isActive: true,
          registrationToken: null,
          roles: [{ id: 2, name: 'Editor', code: 'strapi-editor' }],
        },
        {
          id: 21,
          email: 'hidden-super@tum-blockchain.com',
          isActive: true,
          registrationToken: null,
          roles: [{ id: 1, name: 'Super Admin', code: 'strapi-super-admin' }],
        },
      ],
    })
    const adapter = createStrapiAdapter({ fetchFn: server.fetchFn })

    const results = await adapter.revokeAccess(
      [
        {
          action: 'revoke',
          identifier: 'editor@tum-blockchain.com',
          externalId: '2',
          currentRole: 'Editor',
          reason: 'Offboarded',
        },
        {
          action: 'revoke',
          identifier: 'fallback@tum-blockchain.com',
          currentRole: 'Editor',
          reason: 'No externalId supplied',
        },
        {
          action: 'revoke',
          identifier: 'it@tum-blockchain.com',
          externalId: '1',
          currentRole: 'Super Admin',
          reason: 'Protected Super Admin',
        },
        {
          action: 'revoke',
          identifier: 'hidden-super@tum-blockchain.com',
          reason: 'Resolved as Super Admin via listAccess',
        },
      ],
      createStrapiContext(),
    )

    assert.equal(results.length, 4)
    assert.equal(results[0].outcome, 'applied')
    assert.equal(results[1].outcome, 'applied')
    assert.equal(results[2].outcome, 'skipped')
    assert.equal(results[3].outcome, 'skipped')

    const deleteCalls = server.calls.filter((c) => c.method === 'DELETE')
    assert.deepEqual(deleteCalls, [], 'Strapi revokeAccess must NEVER call DELETE')

    const putCalls = server.calls.filter((c) => c.method === 'PUT')
    assert.equal(putCalls.length, 2)
    assert.equal(putCalls[0].url, `${DEFAULT_STRAPI_BASE_URL}/admin/users/2`)
    assert.deepEqual(putCalls[0].body, { isActive: false })
    assert.equal(putCalls[1].url, `${DEFAULT_STRAPI_BASE_URL}/admin/users/20`)
    assert.deepEqual(putCalls[1].body, { isActive: false })
  })

  test('grantAccess and revokeAccess handle per-item API and role errors cleanly', async () => {
    const server = createMockStrapiServer({
      onRequest: ({ method, url, body }) => {
        if (
          method === 'POST' &&
          url === `${DEFAULT_STRAPI_BASE_URL}/admin/users` &&
          body?.email === 'duplicate@tum-blockchain.com'
        ) {
          return jsonResponse({ error: { message: 'Email already taken' } }, 400)
        }
        if (
          method === 'PUT' &&
          url === `${DEFAULT_STRAPI_BASE_URL}/admin/users/55`
        ) {
          return jsonResponse({ error: { message: 'Internal server error' } }, 500)
        }
        return undefined
      },
    })
    const adapter = createStrapiAdapter({ fetchFn: server.fetchFn })

    const grantResults = await adapter.grantAccess(
      [
        {
          action: 'grant',
          identifier: 'badrole@tum-blockchain.com',
          desiredRole: 'GhostRole',
          reason: 'Unknown role',
        },
        {
          action: 'grant',
          identifier: 'duplicate@tum-blockchain.com',
          desiredRole: 'Author',
          reason: 'Duplicate email',
        },
        {
          action: 'grant',
          identifier: 'valid@tum-blockchain.com',
          desiredRole: 'Author',
          reason: 'Valid invite',
        },
      ],
      createStrapiContext(),
    )

    assert.equal(grantResults[0].outcome, 'failed')
    assert.match(grantResults[0].details ?? '', /Unknown Strapi admin role/i)
    assert.equal(grantResults[1].outcome, 'failed')
    assert.match(grantResults[1].details ?? '', /Email already taken/)
    assert.equal(grantResults[2].outcome, 'applied')

    const revokeResults = await adapter.revokeAccess(
      [
        {
          action: 'revoke',
          identifier: 'broken@tum-blockchain.com',
          externalId: '55',
          currentRole: 'Editor',
          reason: 'Server 500',
        },
      ],
      createStrapiContext(),
    )
    assert.equal(revokeResults[0].outcome, 'failed')
    assert.match(revokeResults[0].details ?? '', /500/)
  })

  test('healthCheck calls GET /admin/roles for both v5 and v4 auth and reports failures without leaking secrets', async () => {
    const server = createMockStrapiServer()
    const adapter = createStrapiAdapter({ fetchFn: server.fetchFn })

    const v5Health = await adapter.healthCheck(createStrapiContext())
    assert.equal(v5Health.ok, true)
    assert.match(v5Health.details ?? '', /3 roles/)
    assert.match(v5Health.details ?? '', /admin_token/)

    const v4Health = await adapter.healthCheck(
      createStrapiContext({
        adminToken: null,
        adminEmail: 'it@tum-blockchain.com',
        adminPassword: 'v4_super_secret_password',
      }),
    )
    assert.equal(v4Health.ok, true)
    assert.match(v4Health.details ?? '', /admin_jwt/)

    const badLoginHealth = await adapter.healthCheck(
      createStrapiContext({
        adminToken: null,
        adminEmail: 'it@tum-blockchain.com',
        adminPassword: 'wrong_secret_password_999',
      }),
    )
    assert.equal(badLoginHealth.ok, false)
    assert.match(badLoginHealth.details ?? '', /401/)
    assert.equal(
      (badLoginHealth.details ?? '').includes('wrong_secret_password_999'),
      false,
    )

    const missingAuthHealth = await adapter.healthCheck(
      createStrapiContext({ adminToken: null }),
    )
    assert.equal(missingAuthHealth.ok, false)
    assert.match(missingAuthHealth.details ?? '', /strapi\.admin_token/)
  })
})
