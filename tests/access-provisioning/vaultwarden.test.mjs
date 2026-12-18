import assert from 'node:assert/strict'
import test, { describe } from 'node:test'

import {
  loadProvisioningModule,
  runAdapterContractTests,
} from './contract.helper.mjs'

const secretsMod = loadProvisioningModule('secrets.ts')
const vaultwardenMod = loadProvisioningModule('adapters/vaultwarden/index.ts')

const { createInMemorySecretProvider } = secretsMod
const {
  createVaultwardenAdapter,
  createVaultwardenCollectionAdapter,
  vaultwardenAdapter,
  listCollections,
  listCollectionMembers,
  grantCollectionAccess,
  revokeCollectionAccess,
  detectVaultwardenApiMode,
  deriveVaultwardenDeviceIdentifier,
  mapVaultwardenMemberTypeToRole,
  mapVaultwardenRoleToMemberType,
  mapVaultwardenMemberStatus,
} = vaultwardenMod

const DEFAULT_SECRETS = {
  'vaultwarden.base_url': 'https://vault.tum-blockchain.com',
  'vaultwarden.client_id': 'organization.tbc-org-uuid',
  'vaultwarden.client_secret': 'vw_org_super_secret',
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

function createStatefulVaultwardenMock({
  members = [],
  collections = [
    { id: 'col_vercel', name: 'Vercel Pro Shared' },
    { id: 'col_domains', name: 'United Domains' },
    { id: 'col_finance', name: 'Finance Tools' },
  ],
  accessToken = 'vw_access_token_123',
  expiresIn = 3600,
} = {}) {
  const state = {
    members: members.map((m) => ({
      ...m,
      collections: Array.isArray(m.collections)
        ? m.collections.map((c) => ({ ...c }))
        : [],
    })),
    collections: collections.map((c) => ({ ...c })),
    nextInviteSeq: 1,
  }
  const requests = []

  const fetchFn = async (url, init = {}) => {
    const method = (init.method ?? 'GET').toUpperCase()
    const parsed = new URL(url)
    const bodyText = typeof init.body === 'string' ? init.body : undefined
    requests.push({
      method,
      url,
      pathname: parsed.pathname,
      headers: init.headers ?? {},
      bodyText,
      bodyJson:
        bodyText &&
        (init.headers?.['Content-Type'] === 'application/json' ||
          init.headers?.['content-type'] === 'application/json')
          ? JSON.parse(bodyText)
          : undefined,
    })

    if (method === 'POST' && parsed.pathname === '/identity/connect/token') {
      const form = new URLSearchParams(bodyText ?? '')
      if (
        form.get('grant_type') !== 'client_credentials' ||
        form.get('scope') !== 'api.organization' ||
        form.get('client_id') !== DEFAULT_SECRETS['vaultwarden.client_id'] ||
        form.get('client_secret') !==
          DEFAULT_SECRETS['vaultwarden.client_secret']
      ) {
        return jsonResponse(
          {
            error: 'invalid_client',
            error_description: 'Invalid organization API credentials',
          },
          { status: 400 },
        )
      }
      return jsonResponse({
        access_token: accessToken,
        expires_in: expiresIn,
        token_type: 'Bearer',
      })
    }

    if (init.headers?.Authorization !== `Bearer ${accessToken}`) {
      return jsonResponse({ message: 'Unauthorized' }, { status: 401 })
    }

    if (method === 'GET' && parsed.pathname === '/public/members') {
      return jsonResponse({
        object: 'list',
        data: state.members,
      })
    }

    if (method === 'GET' && parsed.pathname === '/public/collections') {
      return jsonResponse({
        object: 'list',
        data: state.collections,
      })
    }

    if (method === 'POST' && parsed.pathname === '/public/members') {
      const body = JSON.parse(bodyText ?? '{}')
      const created = {
        id: `mem_invited_${state.nextInviteSeq++}`,
        userId: null,
        email: body.email,
        type: body.type,
        status: 0,
        accessAll: Boolean(body.accessAll),
        collections: Array.isArray(body.collections) ? body.collections : [],
      }
      state.members.push(created)
      return jsonResponse(created, { status: 200 })
    }

    const memberMatch = parsed.pathname.match(/^\/public\/members\/([^/]+)$/)
    if (memberMatch) {
      const memberId = decodeURIComponent(memberMatch[1])
      const idx = state.members.findIndex((m) => m.id === memberId)
      if (idx === -1) {
        return jsonResponse({ message: 'Member not found' }, { status: 404 })
      }

      if (method === 'PUT') {
        const body = JSON.parse(bodyText ?? '{}')
        const updated = {
          ...state.members[idx],
          type: body.type,
          accessAll: Boolean(body.accessAll),
          collections: Array.isArray(body.collections) ? body.collections : [],
        }
        state.members[idx] = updated
        return jsonResponse(updated, { status: 200 })
      }

      if (method === 'DELETE') {
        state.members.splice(idx, 1)
        return new Response(null, { status: 204 })
      }
    }

    return jsonResponse(
      { message: `Unhandled ${method} ${parsed.pathname}` },
      { status: 404 },
    )
  }

  return { fetchFn, requests, state }
}

const contractSampleRawMembers = [
  {
    id: 'mem_owner',
    email: 'it@tum-blockchain.com',
    type: 0,
    status: 2,
    accessAll: true,
    collections: [],
  },
  {
    id: 'mem_alice',
    email: 'alice@tum-blockchain.com',
    type: 2,
    status: 2,
    accessAll: false,
    collections: [
      {
        id: 'col_vercel',
        readOnly: false,
        hidePasswords: false,
        manage: false,
      },
    ],
  },
  {
    id: 'mem_bob',
    email: 'bob@tum-blockchain.com',
    type: 3,
    status: 0,
    accessAll: false,
    collections: [],
  },
]

const contractSampleActual = [
  {
    externalId: 'mem_owner',
    email: 'it@tum-blockchain.com',
    role: 'owner',
    status: 'active',
  },
  {
    externalId: 'mem_alice',
    email: 'alice@tum-blockchain.com',
    role: 'user',
    status: 'active',
  },
  {
    externalId: 'mem_bob',
    email: 'bob@tum-blockchain.com',
    role: 'manager',
    status: 'pending_invite',
  },
]

const contractSampleDesired = [
  {
    memberId: 1,
    email: 'it@tum-blockchain.com',
    targetRole: 'owner',
  },
  {
    memberId: 2,
    email: 'carol@tum-blockchain.com',
    targetRole: 'user',
  },
]

let latestContractRequests = []

runAdapterContractTests({
  name: 'Vaultwarden Adapter',
  createAdapter: () => {
    const mock = createStatefulVaultwardenMock({
      members: contractSampleRawMembers,
    })
    latestContractRequests = mock.requests
    return createVaultwardenAdapter({ fetchFn: mock.fetchFn })
  },
  createContext: ({ dryRun }) => createTestContext({ dryRun }),
  sampleActual: contractSampleActual,
  sampleDesired: contractSampleDesired,
  assertNoMutations: () => {
    const mutations = latestContractRequests.filter(
      (req) =>
        req.pathname !== '/identity/connect/token' && req.method !== 'GET',
    )
    assert.deepEqual(
      mutations,
      [],
      'dryRunDiff must not perform mutating Vaultwarden Public API calls',
    )
  },
})

describe('Vaultwarden Adapter — unit tests', () => {
  test('default vaultwardenAdapter exposes expected metadata and required secrets', () => {
    assert.equal(vaultwardenAdapter.id, 'vaultwarden')
    assert.equal(
      vaultwardenAdapter.displayName,
      'Vaultwarden (Role-Scoped Collections)',
    )
    assert.equal(vaultwardenAdapter.mode, 'automated')
    assert.equal(vaultwardenAdapter.identityKey, 'email')
    assert.deepEqual(
      vaultwardenAdapter.requiredSecrets.map((s) => ({
        name: s.name,
        envVar: s.envVar,
        required: s.required,
      })),
      [
        {
          name: 'vaultwarden.base_url',
          envVar: 'VAULTWARDEN_BASE_URL',
          required: true,
        },
        {
          name: 'vaultwarden.client_id',
          envVar: 'VAULTWARDEN_CLIENT_ID',
          required: true,
        },
        {
          name: 'vaultwarden.client_secret',
          envVar: 'VAULTWARDEN_CLIENT_SECRET',
          required: true,
        },
        {
          name: 'vaultwarden.organization_id',
          envVar: 'VAULTWARDEN_ORGANIZATION_ID',
          required: false,
        },
      ],
    )

    assert.equal(mapVaultwardenMemberTypeToRole(0), 'owner')
    assert.equal(mapVaultwardenMemberTypeToRole(1), 'admin')
    assert.equal(mapVaultwardenMemberTypeToRole(2), 'user')
    assert.equal(mapVaultwardenMemberTypeToRole(3), 'manager')
    assert.equal(mapVaultwardenMemberTypeToRole(4), 'custom')
    assert.equal(mapVaultwardenRoleToMemberType('owner'), 0)
    assert.equal(mapVaultwardenRoleToMemberType('admin'), 1)
    assert.equal(mapVaultwardenRoleToMemberType('user'), 2)
    assert.equal(mapVaultwardenRoleToMemberType('manager'), 3)
    assert.equal(mapVaultwardenMemberStatus(-1), 'inactive')
    assert.equal(mapVaultwardenMemberStatus(0), 'pending_invite')
    assert.equal(mapVaultwardenMemberStatus(1), 'pending_invite')
    assert.equal(mapVaultwardenMemberStatus(2), 'active')
  })

  test('performs OAuth client_credentials token exchange, caches token until expiry, and lists members + collections', async () => {
    let currentTime = 1_700_000_000_000
    const mock = createStatefulVaultwardenMock({
      members: [
        {
          id: 'mem_1',
          email: 'it@tum-blockchain.com',
          type: 0,
          status: 2,
          accessAll: true,
          collections: [],
        },
        {
          id: 'mem_2',
          email: 'admin@tum-blockchain.com',
          type: 1,
          status: 1,
          accessAll: false,
          collections: [{ id: 'col_vercel', readOnly: false }],
        },
        {
          id: 'mem_3',
          email: 'revoked@tum-blockchain.com',
          type: 2,
          status: -1,
          accessAll: false,
          collections: [],
        },
      ],
      expiresIn: 300,
    })

    const adapter = createVaultwardenAdapter({
      fetchFn: mock.fetchFn,
      now: () => new Date(currentTime),
    })
    const ctx = createTestContext()

    const records = await adapter.listAccess(ctx)
    assert.equal(records.length, 3)
    assert.deepEqual(
      records.map((r) => ({
        externalId: r.externalId,
        email: r.email,
        role: r.role,
        status: r.status,
        collections: r.raw?.collections,
      })),
      [
        {
          externalId: 'mem_1',
          email: 'it@tum-blockchain.com',
          role: 'owner',
          status: 'active',
          collections: [],
        },
        {
          externalId: 'mem_2',
          email: 'admin@tum-blockchain.com',
          role: 'admin',
          status: 'pending_invite',
          collections: [
            {
              id: 'col_vercel',
              readOnly: false,
              hidePasswords: false,
              manage: false,
            },
          ],
        },
        {
          externalId: 'mem_3',
          email: 'revoked@tum-blockchain.com',
          role: 'user',
          status: 'inactive',
          collections: [],
        },
      ],
    )

    // Verify form-encoded token request
    const tokenReqs1 = mock.requests.filter(
      (r) => r.pathname === '/identity/connect/token',
    )
    assert.equal(tokenReqs1.length, 1)
    assert.equal(
      tokenReqs1[0].headers['Content-Type'],
      'application/x-www-form-urlencoded',
    )
    const tokenParams = new URLSearchParams(tokenReqs1[0].bodyText)
    assert.equal(tokenParams.get('grant_type'), 'client_credentials')
    assert.equal(tokenParams.get('scope'), 'api.organization')
    assert.equal(tokenParams.get('client_id'), 'organization.tbc-org-uuid')
    assert.equal(tokenParams.get('client_secret'), 'vw_org_super_secret')

    // Second call within token TTL reuses cached token
    await adapter.listAccess(ctx)
    assert.equal(
      mock.requests.filter((r) => r.pathname === '/identity/connect/token')
        .length,
      1,
    )

    // Advancing clock past TTL refreshes token
    currentTime += 310_000
    await adapter.listAccess(ctx)
    assert.equal(
      mock.requests.filter((r) => r.pathname === '/identity/connect/token')
        .length,
      2,
    )

    // Standalone listCollections helper
    const collections = await listCollections(ctx, { fetchFn: mock.fetchFn })
    assert.deepEqual(
      collections.map((c) => c.id),
      ['col_vercel', 'col_domains', 'col_finance'],
    )
  })

  test('grantCollectionAccess adds target collection without wiping other collections and invites new org members', async () => {
    const mock = createStatefulVaultwardenMock({
      members: [
        {
          id: 'mem_alice',
          email: 'alice@tum-blockchain.com',
          type: 2,
          status: 2,
          accessAll: false,
          collections: [
            {
              id: 'col_finance',
              readOnly: true,
              hidePasswords: true,
              manage: false,
            },
            {
              id: 'col_domains',
              readOnly: false,
              hidePasswords: false,
              manage: false,
            },
          ],
        },
      ],
    })
    const ctx = createTestContext()

    const results = await grantCollectionAccess(
      'col_vercel',
      [
        {
          action: 'grant',
          identifier: 'alice@tum-blockchain.com',
          desiredRole: 'member',
          reason: 'Grant Vercel shared access',
        },
        {
          action: 'grant',
          identifier: 'new-dev@tum-blockchain.com',
          desiredRole: 'read_only',
          reason: 'Invite new IT member with Vercel collection',
        },
      ],
      ctx,
      { fetchFn: mock.fetchFn },
    )

    assert.deepEqual(
      results.map((r) => r.outcome),
      ['applied', 'applied'],
    )

    // Alice keeps col_finance & col_domains AND gains col_vercel
    const alice = mock.state.members.find(
      (m) => m.email === 'alice@tum-blockchain.com',
    )
    assert.deepEqual(alice.collections, [
      {
        id: 'col_finance',
        readOnly: true,
        hidePasswords: true,
        manage: false,
      },
      {
        id: 'col_domains',
        readOnly: false,
        hidePasswords: false,
        manage: false,
      },
      {
        id: 'col_vercel',
        readOnly: false,
        hidePasswords: false,
        manage: false,
      },
    ])

    // New member was invited via POST /public/members with col_vercel (readOnly: true)
    const invited = mock.state.members.find(
      (m) => m.email === 'new-dev@tum-blockchain.com',
    )
    assert.ok(invited)
    assert.equal(invited.type, 2)
    assert.equal(invited.accessAll, false)
    assert.deepEqual(invited.collections, [
      {
        id: 'col_vercel',
        readOnly: true,
        hidePasswords: false,
        manage: false,
      },
    ])

    // listCollectionMembers now returns both Alice (member) and new-dev (read_only)
    const colMembers = await listCollectionMembers('col_vercel', ctx, {
      fetchFn: mock.fetchFn,
    })
    assert.deepEqual(
      colMembers.map((r) => ({
        email: r.email,
        role: r.role,
        status: r.status,
      })),
      [
        { email: 'alice@tum-blockchain.com', role: 'member', status: 'active' },
        {
          email: 'new-dev@tum-blockchain.com',
          role: 'read_only',
          status: 'pending_invite',
        },
      ],
    )
  })

  test('revokeCollectionAccess removes ONLY target collection and preserves all other collections (never DELETEs org member)', async () => {
    const mock = createStatefulVaultwardenMock({
      members: [
        {
          id: 'mem_alice',
          email: 'alice@tum-blockchain.com',
          type: 2,
          status: 2,
          accessAll: false,
          collections: [
            {
              id: 'col_finance',
              readOnly: true,
              hidePasswords: false,
              manage: false,
            },
            {
              id: 'col_vercel',
              readOnly: false,
              hidePasswords: false,
              manage: false,
            },
            {
              id: 'col_domains',
              readOnly: false,
              hidePasswords: false,
              manage: true,
            },
          ],
        },
      ],
    })
    const ctx = createTestContext()

    const results = await revokeCollectionAccess(
      'col_vercel',
      [
        {
          action: 'revoke',
          identifier: 'alice@tum-blockchain.com',
          externalId: 'mem_alice',
          reason: 'Left IT department',
        },
      ],
      ctx,
      { fetchFn: mock.fetchFn },
    )

    assert.deepEqual(
      results.map((r) => r.outcome),
      ['applied'],
    )

    // No DELETE /public/members call was ever made
    const deleteCalls = mock.requests.filter((r) => r.method === 'DELETE')
    assert.deepEqual(deleteCalls, [])

    // Alice still exists in Vaultwarden with col_finance and col_domains intact
    const alice = mock.state.members.find((m) => m.id === 'mem_alice')
    assert.ok(alice)
    assert.deepEqual(alice.collections, [
      {
        id: 'col_finance',
        readOnly: true,
        hidePasswords: false,
        manage: false,
      },
      {
        id: 'col_domains',
        readOnly: false,
        hidePasswords: false,
        manage: true,
      },
    ])
  })

  test('grantAccess preserves existing collections by default unless replaceCollections is true', async () => {
    const mock = createStatefulVaultwardenMock({
      members: [
        {
          id: 'mem_bob',
          email: 'bob@tum-blockchain.com',
          type: 2,
          status: 2,
          accessAll: false,
          collections: [
            {
              id: 'col_finance',
              readOnly: false,
              hidePasswords: false,
              manage: false,
            },
          ],
        },
      ],
    })

    const adapter = createVaultwardenAdapter({ fetchFn: mock.fetchFn })
    const ctx = createTestContext()

    // Update role + add col_domains -> preserves col_finance
    const mergeRes = await adapter.grantAccess(
      [
        {
          action: 'update',
          identifier: 'bob@tum-blockchain.com',
          externalId: 'mem_bob',
          desiredRole: 'manager',
          reason: 'Promote to manager + add domains',
          metadata: { collectionIds: ['col_domains'] },
        },
      ],
      ctx,
    )
    assert.equal(mergeRes[0].outcome, 'applied')
    assert.equal(mock.state.members[0].type, 3)
    assert.deepEqual(
      mock.state.members[0].collections.map((c) => c.id),
      ['col_finance', 'col_domains'],
    )

    // Explicit replaceCollections: true replaces collection set
    const replaceRes = await adapter.grantAccess(
      [
        {
          action: 'update',
          identifier: 'bob@tum-blockchain.com',
          externalId: 'mem_bob',
          desiredRole: 'user',
          reason: 'Replace collections explicitly',
          metadata: {
            replaceCollections: true,
            collections: [{ id: 'col_vercel', readOnly: true }],
          },
        },
      ],
      ctx,
    )
    assert.equal(replaceRes[0].outcome, 'applied')
    assert.equal(mock.state.members[0].type, 2)
    assert.deepEqual(mock.state.members[0].collections, [
      {
        id: 'col_vercel',
        readOnly: true,
        hidePasswords: false,
        manage: false,
      },
    ])
  })

  test('protects owner role and it@tum-blockchain.com in dryRunDiff, revokeAccess, and revokeCollectionAccess', async () => {
    const mock = createStatefulVaultwardenMock({
      members: [
        {
          id: 'mem_it',
          email: 'it@tum-blockchain.com',
          type: 0,
          status: 2,
          accessAll: true,
          collections: [
            {
              id: 'col_vercel',
              readOnly: false,
              hidePasswords: false,
              manage: true,
            },
          ],
        },
        {
          id: 'mem_backup_owner',
          email: 'president@tum-blockchain.com',
          type: 0,
          status: 2,
          accessAll: true,
          collections: [
            {
              id: 'col_vercel',
              readOnly: false,
              hidePasswords: false,
              manage: true,
            },
          ],
        },
        {
          id: 'mem_departed',
          email: 'departed@tum-blockchain.com',
          type: 2,
          status: 2,
          accessAll: false,
          collections: [
            {
              id: 'col_vercel',
              readOnly: false,
              hidePasswords: false,
              manage: false,
            },
          ],
        },
      ],
    })

    const adapter = createVaultwardenAdapter({ fetchFn: mock.fetchFn })
    const ctx = createTestContext()

    const diff = await adapter.dryRunDiff([], ctx)
    assert.deepEqual(diff.protectedSkipped.sort(), [
      'it@tum-blockchain.com',
      'president@tum-blockchain.com',
    ])
    assert.deepEqual(
      diff.toRevoke.map((i) => i.identifier),
      ['departed@tum-blockchain.com'],
    )

    // Direct revokeAccess on protected accounts must skip without DELETE
    const revokeRes = await adapter.revokeAccess(
      [
        {
          action: 'revoke',
          identifier: 'it@tum-blockchain.com',
          externalId: 'mem_it',
          reason: 'Should be skipped',
        },
        {
          action: 'revoke',
          identifier: 'president@tum-blockchain.com',
          currentRole: 'owner',
          externalId: 'mem_backup_owner',
          reason: 'Should be skipped',
        },
        {
          action: 'revoke',
          identifier: 'departed@tum-blockchain.com',
          reason: 'Offboarded',
        },
      ],
      ctx,
    )
    assert.deepEqual(
      revokeRes.map((r) => r.outcome),
      ['skipped', 'skipped', 'applied'],
    )
    assert.deepEqual(
      mock.state.members.map((m) => m.email),
      ['it@tum-blockchain.com', 'president@tum-blockchain.com'],
    )

    // Direct revokeCollectionAccess on protected accounts must also skip
    const colRevokeRes = await revokeCollectionAccess(
      'col_vercel',
      [
        {
          action: 'revoke',
          identifier: 'it@tum-blockchain.com',
          reason: 'Protected email',
        },
        {
          action: 'revoke',
          identifier: 'president@tum-blockchain.com',
          reason: 'Protected owner role',
        },
      ],
      ctx,
      { fetchFn: mock.fetchFn },
    )
    assert.deepEqual(
      colRevokeRes.map((r) => r.outcome),
      ['skipped', 'skipped'],
    )
  })

  test('createVaultwardenCollectionAdapter creates reusable shared-account adapters (e.g. United Domains)', async () => {
    const mock = createStatefulVaultwardenMock({
      members: [
        {
          id: 'mem_owner',
          email: 'it@tum-blockchain.com',
          type: 0,
          status: 2,
          accessAll: true,
          collections: [],
        },
        {
          id: 'mem_alice',
          email: 'alice@tum-blockchain.com',
          type: 2,
          status: 2,
          accessAll: false,
          collections: [
            {
              id: 'col_domains',
              readOnly: false,
              hidePasswords: false,
              manage: false,
            },
            {
              id: 'col_finance',
              readOnly: true,
              hidePasswords: false,
              manage: false,
            },
          ],
        },
      ],
    })

    const domainsAdapter = createVaultwardenCollectionAdapter({
      id: 'united-domains',
      displayName: 'United Domains (via Vaultwarden)',
      collectionIdSecretName: 'vaultwarden.domains_collection_id',
      collectionIdEnvVar: 'VAULTWARDEN_DOMAINS_COLLECTION_ID',
      fetchFn: mock.fetchFn,
    })

    const ctx = createTestContext({
      secrets: { 'vaultwarden.domains_collection_id': 'col_domains' },
    })

    const listed = await domainsAdapter.listAccess(ctx)
    assert.deepEqual(
      listed.map((r) => r.email),
      ['it@tum-blockchain.com', 'alice@tum-blockchain.com'],
    )

    const health = await domainsAdapter.healthCheck(ctx)
    assert.equal(health.ok, true)
    assert.match(health.details ?? '', /col_domains/)
  })

  test('handles token errors, 404 public API hints, 429 rate limits, and per-item failures cleanly', async () => {
    const failingFetch = async (url, init = {}) => {
      const parsed = new URL(url)
      const method = (init.method ?? 'GET').toUpperCase()

      if (parsed.pathname === '/identity/connect/token') {
        return jsonResponse({ access_token: 'tok', expires_in: 3600 })
      }
      if (method === 'GET' && parsed.pathname === '/public/collections') {
        return jsonResponse({ message: 'Not Found' }, { status: 404 })
      }
      if (method === 'GET' && parsed.pathname === '/public/members') {
        return jsonResponse({ data: [] })
      }
      if (method === 'POST' && parsed.pathname === '/public/members') {
        const body = JSON.parse(init.body ?? '{}')
        if (body.email === 'rl@tum-blockchain.com') {
          return jsonResponse(
            { message: 'Too many requests' },
            { status: 429, headers: { 'retry-after': '30' } },
          )
        }
        return jsonResponse({ id: 'mem_ok', email: body.email, type: 2, status: 0 })
      }
      return jsonResponse({ message: 'Server error' }, { status: 500 })
    }

    const adapter = createVaultwardenAdapter({ fetchFn: failingFetch })
    const ctx = createTestContext()

    const health = await adapter.healthCheck(ctx)
    assert.equal(health.ok, false)
    assert.match(health.details ?? '', /404/)
    assert.match(health.details ?? '', /Organization Public API/i)

    const grantResults = await adapter.grantAccess(
      [
        {
          action: 'grant',
          identifier: 'rl@tum-blockchain.com',
          desiredRole: 'user',
          reason: 'Rate limited',
        },
        {
          action: 'grant',
          identifier: 'ok@tum-blockchain.com',
          desiredRole: 'user',
          reason: 'Succeeds',
        },
      ],
      ctx,
    )

    assert.equal(grantResults[0].outcome, 'failed')
    assert.match(grantResults[0].details ?? '', /429/)
    assert.match(grantResults[0].details ?? '', /retry after 30s/i)
    assert.equal(grantResults[1].outcome, 'applied')

    // Missing secrets fail healthCheck cleanly
    const missingSecretHealth = await adapter.healthCheck({
      secrets: createInMemorySecretProvider({}),
    })
    assert.equal(missingSecretHealth.ok, false)
    assert.match(missingSecretHealth.details ?? '', /vaultwarden\.base_url/)
  })
})

const NATIVE_ORG_ID = 'org-native-uuid-1234'
const NATIVE_SECRETS = {
  'vaultwarden.base_url': 'https://password.tum-blockchain.com',
  'vaultwarden.client_id': 'user.it-owner-uuid-5678',
  'vaultwarden.client_secret': 'vw_personal_api_secret',
}

function createNativeTestContext(overrides = {}) {
  return {
    secrets: createInMemorySecretProvider({
      ...NATIVE_SECRETS,
      ...(overrides.secrets ?? {}),
    }),
    dryRun: overrides.dryRun ?? false,
  }
}

function createStatefulNativeVaultwardenMock({
  members = [],
  collections = [
    { id: 'col_it', organizationId: NATIVE_ORG_ID, name: '2.enc_it' },
    { id: 'col_vercel', organizationId: NATIVE_ORG_ID, name: '2.enc_vercel' },
    { id: 'col_finance', organizationId: NATIVE_ORG_ID, name: '2.enc_finance' },
  ],
  profileOrganizations = [
    { id: NATIVE_ORG_ID, name: 'TUM Blockchain Club', type: 0, status: 2 },
  ],
  accessToken = 'vw_native_access_token',
  expiresIn = 3600,
  ciphers = [],
} = {}) {
  // Vaultwarden stores Custom as Manager (3); access_all comes from the three collection permissions.
  const MANAGE_ALL = ['editAnyCollection', 'deleteAnyCollection', 'createNewCollections']
  const storedTypeAndAccess = (body) => {
    const type = body.type === 4 ? 3 : body.type
    const managesAll = body.type === 4 && MANAGE_ALL.every((key) => body.permissions?.[key] === true)
    return { type, accessAll: type <= 1 || managesAll }
  }
  const state = {
    ciphers: ciphers.map((c) => ({ ...c })),
    members: members.map((m) => ({
      ...m,
      groups: Array.isArray(m.groups) ? [...m.groups] : [],
      collections: Array.isArray(m.collections)
        ? m.collections.map((c) => ({ ...c }))
        : [],
    })),
    collections: collections.map((c) => ({ ...c })),
    nextInviteSeq: 1,
  }
  const requests = []

  const fetchFn = async (url, init = {}) => {
    const method = (init.method ?? 'GET').toUpperCase()
    const parsed = new URL(url)
    const bodyText = typeof init.body === 'string' ? init.body : undefined
    requests.push({
      method,
      url,
      pathname: parsed.pathname,
      search: parsed.search,
      headers: init.headers ?? {},
      bodyText,
      bodyJson:
        bodyText &&
        (init.headers?.['Content-Type'] === 'application/json' ||
          init.headers?.['content-type'] === 'application/json')
          ? JSON.parse(bodyText)
          : undefined,
    })

    if (method === 'POST' && parsed.pathname === '/identity/connect/token') {
      const form = new URLSearchParams(bodyText ?? '')
      if (
        form.get('grant_type') !== 'client_credentials' ||
        form.get('scope') !== 'api' ||
        form.get('client_id') !== NATIVE_SECRETS['vaultwarden.client_id'] ||
        form.get('client_secret') !==
          NATIVE_SECRETS['vaultwarden.client_secret'] ||
        !form.get('deviceIdentifier') ||
        !form.get('deviceName') ||
        !form.get('deviceType')
      ) {
        return jsonResponse(
          {
            error: 'invalid_client',
            error_description: 'Invalid user API key credentials',
          },
          { status: 400 },
        )
      }
      return jsonResponse({
        access_token: accessToken,
        expires_in: expiresIn,
        token_type: 'Bearer',
      })
    }

    if (init.headers?.Authorization !== `Bearer ${accessToken}`) {
      return jsonResponse({ message: 'Unauthorized' }, { status: 401 })
    }

    if (method === 'GET' && parsed.pathname === '/api/accounts/profile') {
      return jsonResponse({
        id: 'it-owner-uuid-5678',
        email: 'it@tum-blockchain.com',
        organizations: profileOrganizations,
        object: 'profile',
      })
    }

    const orgPrefix = `/api/organizations/${NATIVE_ORG_ID}`

    if (method === 'GET' && parsed.pathname === `${orgPrefix}/users`) {
      const includeCollections =
        parsed.searchParams.get('includeCollections') === 'true'
      const includeGroups = parsed.searchParams.get('includeGroups') === 'true'
      return jsonResponse({
        object: 'list',
        data: state.members.map((m) => ({
          id: m.id,
          userId: m.userId ?? null,
          email: m.email,
          // Upstream Vaultwarden reports a Manager as Custom (type 4).
          type: m.type === 3 ? 4 : m.type,
          status: m.status,
          ...(includeGroups ? { groups: m.groups ?? [] } : {}),
          permissions:
            m.type === 3
              ? Object.fromEntries(MANAGE_ALL.map((key) => [key, m.accessAll === true]))
              : (m.permissions ?? null),
          // Upstream Vaultwarden omits `accessAll` and only returns direct collections for non-full-access members
          collections: includeCollections ? m.collections : [],
        })),
        continuationToken: null,
      })
    }

    if (method === 'GET' && parsed.pathname === '/api/ciphers/organization-details') {
      if (parsed.searchParams.get('organizationId') !== NATIVE_ORG_ID) {
        return jsonResponse({ message: 'Organization not found' }, { status: 404 })
      }
      return jsonResponse({ object: 'list', data: state.ciphers, continuationToken: null })
    }

    if (method === 'GET' && parsed.pathname === `${orgPrefix}/collections`) {
      return jsonResponse({
        object: 'list',
        data: state.collections,
        continuationToken: null,
      })
    }

    if (method === 'POST' && parsed.pathname === `${orgPrefix}/users/invite`) {
      const body = JSON.parse(bodyText ?? '{}')
      for (const email of body.emails ?? []) {
        state.members.push({
          id: `mem_native_invited_${state.nextInviteSeq++}`,
          userId: null,
          email,
          ...storedTypeAndAccess(body),
          status: 0,
          groups: body.groups ?? [],
          permissions: body.permissions ?? null,
          collections: Array.isArray(body.collections) ? body.collections : [],
        })
      }
      // Upstream Vaultwarden returns 200 with empty body on invite
      return new Response(null, { status: 200 })
    }

    const memberMatch = parsed.pathname.match(
      new RegExp(`^${orgPrefix}/users/([^/]+)$`),
    )
    if (memberMatch) {
      const memberId = decodeURIComponent(memberMatch[1])
      const idx = state.members.findIndex((m) => m.id === memberId)
      if (idx === -1) {
        return jsonResponse({ message: 'Member not found' }, { status: 404 })
      }

      if (method === 'PUT') {
        const body = JSON.parse(bodyText ?? '{}')
        state.members[idx] = {
          ...state.members[idx],
          ...storedTypeAndAccess(body),
          // Upstream replaces every group membership with the ones sent.
          groups: Array.isArray(body.groups) ? body.groups : [],
          permissions: body.permissions ?? null,
          collections: Array.isArray(body.collections) ? body.collections : [],
        }
        // Upstream Vaultwarden returns 200 with empty body on edit
        return new Response(null, { status: 200 })
      }

      if (method === 'DELETE') {
        state.members.splice(idx, 1)
        return new Response(null, { status: 200 })
      }
    }

    return jsonResponse(
      { message: `Unhandled ${method} ${parsed.pathname}` },
      { status: 404 },
    )
  }

  return { fetchFn, requests, state }
}

let latestNativeContractRequests = []

runAdapterContractTests({
  name: 'Vaultwarden Adapter (native dani-garcia/vaultwarden Personal API Key)',
  createAdapter: () => {
    const mock = createStatefulNativeVaultwardenMock({
      members: [
        {
          id: 'mem_owner',
          email: 'it@tum-blockchain.com',
          type: 0,
          status: 2,
          collections: [],
        },
        {
          id: 'mem_alice',
          email: 'alice@tum-blockchain.com',
          type: 2,
          status: 2,
          collections: [
            {
              id: 'col_vercel',
              readOnly: false,
              hidePasswords: false,
              manage: false,
            },
          ],
        },
      ],
    })
    latestNativeContractRequests = mock.requests
    return createVaultwardenAdapter({ fetchFn: mock.fetchFn })
  },
  createContext: ({ dryRun }) => createNativeTestContext({ dryRun }),
  sampleActual: [
    {
      externalId: 'mem_owner',
      email: 'it@tum-blockchain.com',
      role: 'owner',
      status: 'active',
    },
    {
      externalId: 'mem_alice',
      email: 'alice@tum-blockchain.com',
      role: 'user',
      status: 'active',
    },
  ],
  sampleDesired: [
    {
      memberId: 1,
      email: 'it@tum-blockchain.com',
      targetRole: 'owner',
    },
    {
      memberId: 2,
      email: 'carol@tum-blockchain.com',
      targetRole: 'user',
    },
  ],
  assertNoMutations: () => {
    const mutations = latestNativeContractRequests.filter(
      (req) =>
        req.pathname !== '/identity/connect/token' && req.method !== 'GET',
    )
    assert.deepEqual(
      mutations,
      [],
      'dryRunDiff must not perform mutating native Vaultwarden API calls',
    )
  },
})

describe('Vaultwarden Adapter — native dani-garcia/vaultwarden API mode', () => {
  test('detects native vs public mode from client_id and derives deterministic deviceIdentifier', () => {
    assert.equal(detectVaultwardenApiMode('user.abc-123'), 'native')
    assert.equal(detectVaultwardenApiMode('USER.ABC-123'), 'native')
    assert.equal(detectVaultwardenApiMode('organization.org-123'), 'public')

    const id1 = deriveVaultwardenDeviceIdentifier('user.abc-123')
    const id2 = deriveVaultwardenDeviceIdentifier('USER.ABC-123')
    const id3 = deriveVaultwardenDeviceIdentifier('user.def-456')
    assert.equal(id1, id2)
    assert.notEqual(id1, id3)
    assert.match(
      id1,
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/,
    )
  })

  test('authenticates with Personal API Key (scope=api), auto-discovers org ID, and manages members + collections natively', async () => {
    const mock = createStatefulNativeVaultwardenMock({
      members: [
        {
          id: 'mem_owner',
          email: 'it@tum-blockchain.com',
          type: 0,
          status: 2,
          collections: [],
        },
        {
          id: 'mem_alice',
          email: 'alice@tum-blockchain.com',
          type: 2,
          status: 2,
          groups: ['grp_it'],
          collections: [
            {
              id: 'col_finance',
              readOnly: true,
              hidePasswords: false,
              manage: false,
            },
          ],
        },
      ],
    })

    const adapter = createVaultwardenAdapter({ fetchFn: mock.fetchFn })
    const ctx = createNativeTestContext()

    const health = await adapter.healthCheck(ctx)
    assert.equal(health.ok, true)
    assert.match(health.details ?? '', /native Vaultwarden Organization API/)
    assert.match(health.details ?? '', /3 collection/)

    // Verify token exchange sent scope=api + device metadata
    const tokenReq = mock.requests.find(
      (r) => r.pathname === '/identity/connect/token',
    )
    const tokenParams = new URLSearchParams(tokenReq.bodyText)
    assert.equal(tokenParams.get('scope'), 'api')
    assert.equal(tokenParams.get('deviceType'), '21')
    assert.equal(tokenParams.get('deviceName'), 'tbc-access-provisioning')
    assert.equal(
      tokenParams.get('deviceIdentifier'),
      deriveVaultwardenDeviceIdentifier(NATIVE_SECRETS['vaultwarden.client_id']),
    )

    // Profile was called once to auto-discover the org ID and cached thereafter
    const listed = await adapter.listAccess(ctx)
    assert.equal(listed.length, 2)
    assert.equal(
      mock.requests.filter((r) => r.pathname === '/api/accounts/profile')
        .length,
      1,
    )
    const usersReq = mock.requests.find(
      (r) => r.pathname === `/api/organizations/${NATIVE_ORG_ID}/users`,
    )
    assert.equal(usersReq.search, '?includeCollections=true&includeGroups=true')

    // Grant: update Alice (adds col_vercel while preserving col_finance + grp_it) and invite Bob
    const grantRes = await adapter.grantAccess(
      [
        {
          action: 'update',
          identifier: 'alice@tum-blockchain.com',
          externalId: 'mem_alice',
          desiredRole: 'user',
          reason: 'Add Vercel collection',
          metadata: { collectionIds: ['col_vercel'] },
        },
        {
          action: 'grant',
          identifier: 'bob@tum-blockchain.com',
          desiredRole: 'admin',
          reason: 'New Head of IT',
        },
      ],
      ctx,
    )
    assert.deepEqual(
      grantRes.map((r) => r.outcome),
      ['applied', 'applied'],
    )

    const alice = mock.state.members.find(
      (m) => m.email === 'alice@tum-blockchain.com',
    )
    assert.deepEqual(alice.groups, ['grp_it'])
    assert.deepEqual(
      alice.collections.map((c) => c.id),
      ['col_finance', 'col_vercel'],
    )

    const bob = mock.state.members.find(
      (m) => m.email === 'bob@tum-blockchain.com',
    )
    assert.ok(bob)
    assert.equal(bob.type, 1)
    assert.equal(bob.status, 0)

    // Collection adapter works natively and recognizes implicit owner/admin accessAll
    const vercelColAdapter = createVaultwardenCollectionAdapter({
      id: 'vercel-native-test',
      displayName: 'Vercel Native Test',
      collectionIdSecretName: 'vaultwarden.vercel_collection_id',
      fetchFn: mock.fetchFn,
    })
    const colCtx = createNativeTestContext({
      secrets: { 'vaultwarden.vercel_collection_id': 'col_vercel' },
    })
    const colMembers = await vercelColAdapter.listAccess(colCtx)
    assert.deepEqual(
      colMembers.map((m) => m.email).sort(),
      [
        'alice@tum-blockchain.com',
        'bob@tum-blockchain.com',
        'it@tum-blockchain.com',
      ],
    )

    // Revoke Alice's Vercel collection -> removes only col_vercel, keeps col_finance + grp_it
    const colRevokeRes = await vercelColAdapter.revokeAccess(
      [
        {
          action: 'revoke',
          identifier: 'alice@tum-blockchain.com',
          externalId: 'mem_alice',
          reason: 'Remove Vercel collection',
        },
      ],
      colCtx,
    )
    assert.equal(colRevokeRes[0].outcome, 'applied')
    assert.deepEqual(
      mock.state.members
        .find((m) => m.id === 'mem_alice')
        .collections.map((c) => c.id),
      ['col_finance'],
    )

    // Revoke Bob from org via DELETE /api/organizations/{orgId}/users/{id}
    const revokeRes = await adapter.revokeAccess(
      [
        {
          action: 'revoke',
          identifier: 'bob@tum-blockchain.com',
          externalId: bob.id,
          reason: 'Offboarded',
        },
      ],
      ctx,
    )
    assert.equal(revokeRes[0].outcome, 'applied')
    assert.equal(
      mock.state.members.some((m) => m.email === 'bob@tum-blockchain.com'),
      false,
    )
  })

  test('skips /api/accounts/profile when vaultwarden.organization_id is explicitly set, and errors clearly on ambiguous multi-org profiles', async () => {
    const mock = createStatefulNativeVaultwardenMock({
      profileOrganizations: [
        { id: 'org-1', name: 'Org One', type: 0 },
        { id: 'org-2', name: 'Org Two', type: 1 },
      ],
    })
    const adapter = createVaultwardenAdapter({ fetchFn: mock.fetchFn })

    // Without explicit org ID and two owner/admin orgs -> healthCheck fails with clear guidance
    const ambiguousHealth = await adapter.healthCheck(createNativeTestContext())
    assert.equal(ambiguousHealth.ok, false)
    assert.match(ambiguousHealth.details ?? '', /vaultwarden\.organization_id/)

    // With explicit vaultwarden.organization_id -> skips /api/accounts/profile and succeeds
    const explicitRequestsBefore = mock.requests.filter(
      (r) => r.pathname === '/api/accounts/profile',
    ).length
    const explicitHealth = await adapter.healthCheck(
      createNativeTestContext({
        secrets: { 'vaultwarden.organization_id': NATIVE_ORG_ID },
      }),
    )
    assert.equal(explicitHealth.ok, true)
    assert.equal(
      mock.requests.filter((r) => r.pathname === '/api/accounts/profile')
        .length,
      explicitRequestsBefore,
    )
  })
})

describe('Vaultwarden revoke idempotency and cancellation (Step 4)', () => {
  const members = [
    { id: 'mem_leaver', email: 'leaver@tum-blockchain.com', type: 2, status: 2, accessAll: false, collections: [] },
  ]

  test('a member already out of the organization is skipped as absent', async () => {
    const mock = createStatefulVaultwardenMock({ members })
    const adapter = createVaultwardenAdapter({ fetchFn: mock.fetchFn })
    const results = await adapter.revokeAccess(
      [
        { action: 'revoke', identifier: 'never-joined@tum-blockchain.com', currentRole: 'user', reason: 'Offboard' },
        { action: 'revoke', identifier: 'gone@tum-blockchain.com', externalId: 'mem_deleted', currentRole: 'user', reason: 'Offboard' },
      ],
      createTestContext(),
    )
    assert.deepEqual(results.map((r) => r.outcome), ['skipped', 'skipped'])
    assert.deepEqual(results.map((r) => r.code), ['absent', 'absent'])
  })

  test('a collection revoke for someone outside the organization is skipped as absent', async () => {
    const mock = createStatefulVaultwardenMock({ members })
    const adapter = createVaultwardenCollectionAdapter({
      id: 'test-collection',
      displayName: 'Test collection',
      collectionIdSecretName: 'vaultwarden.test_collection_id',
      fetchFn: mock.fetchFn,
    })
    const [result] = await adapter.revokeAccess(
      [{ action: 'revoke', identifier: 'never-joined@tum-blockchain.com', reason: 'Offboard' }],
      createTestContext({ secrets: { 'vaultwarden.test_collection_id': 'col_vercel' } }),
    )
    assert.equal(result.outcome, 'skipped')
    assert.equal(result.code, 'absent')
  })

  test('every request of a revoke, the token included, carries the abort signal', async () => {
    const mock = createStatefulVaultwardenMock({ members })
    const signals = []
    const fetchFn = (url, init = {}) => {
      signals.push(init.signal)
      return mock.fetchFn(url, init)
    }
    const adapter = createVaultwardenAdapter({ fetchFn })
    const controller = new AbortController()
    const [result] = await adapter.revokeAccess(
      [{ action: 'revoke', identifier: 'leaver@tum-blockchain.com', currentRole: 'user', reason: 'Offboard' }],
      { ...createTestContext(), signal: controller.signal },
    )
    assert.equal(result.outcome, 'applied')
    assert.ok(signals.length >= 3, 'token, member list and delete')
    assert.ok(signals.every((signal) => signal === controller.signal))
  })
})

describe('Vaultwarden owner protection on role changes', () => {
  const owner = () => ({
    id: 'mem_owner',
    email: 'president@tum-blockchain.com',
    type: 0,
    status: 2,
    accessAll: true,
    collections: [{ id: 'col_vercel', readOnly: false, hidePasswords: false, manage: true }],
  })
  const user = () => ({
    id: 'mem_user',
    email: 'member@tum-blockchain.com',
    type: 2,
    status: 2,
    accessAll: false,
    collections: [],
  })
  const mutations = (mock) => mock.requests.filter((req) => req.method !== 'GET' && !req.url.includes('/connect/token'))

  test('grantAccess refuses to change the role of a live owner, even when the plan said admin', async () => {
    const mock = createStatefulVaultwardenMock({ members: [owner()] })
    const adapter = createVaultwardenAdapter({ fetchFn: mock.fetchFn })
    const [result] = await adapter.grantAccess(
      [{ action: 'update', identifier: 'president@tum-blockchain.com', externalId: 'mem_owner', currentRole: 'admin', desiredRole: 'user', reason: 'Demote' }],
      createTestContext(),
    )
    assert.equal(result.outcome, 'skipped')
    assert.equal(result.code, 'protected')
    assert.equal(mock.state.members[0].type, 0)
    assert.deepEqual(mutations(mock), [])
  })

  test('grantAccess refuses a role change for a protected address and never retypes a protected member through a grant', async () => {
    const mock = createStatefulVaultwardenMock({
      members: [{ ...user(), id: 'mem_it', email: 'it@tum-blockchain.com' }, owner()],
    })
    const adapter = createVaultwardenAdapter({ fetchFn: mock.fetchFn })
    const results = await adapter.grantAccess(
      [
        { action: 'update', identifier: 'IT@tum-blockchain.com', currentRole: 'user', desiredRole: 'manager', reason: 'Promote' },
        { action: 'grant', identifier: 'president@tum-blockchain.com', desiredRole: 'user', reason: 'Stale grant' },
      ],
      createTestContext(),
    )
    assert.deepEqual(results.map((r) => [r.outcome, r.code]), [['skipped', 'protected'], ['skipped', 'protected']])
    assert.deepEqual(mock.state.members.map((m) => m.type), [2, 0])
    assert.deepEqual(mutations(mock), [])
  })

  test('an unprotected role change still goes through', async () => {
    const mock = createStatefulVaultwardenMock({ members: [user()] })
    const adapter = createVaultwardenAdapter({ fetchFn: mock.fetchFn })
    const [result] = await adapter.grantAccess(
      [{ action: 'update', identifier: 'member@tum-blockchain.com', currentRole: 'user', desiredRole: 'manager', reason: 'Promote' }],
      createTestContext(),
    )
    assert.equal(result.outcome, 'applied')
    assert.equal(mock.state.members[0].type, 3)
  })

  test('grantCollectionAccess refuses to change a protected owner\'s access to the collection', async () => {
    const mock = createStatefulVaultwardenMock({ members: [owner()] })
    const [result] = await grantCollectionAccess(
      'col_vercel',
      [{ action: 'update', identifier: 'president@tum-blockchain.com', currentRole: 'manage', desiredRole: 'read_only', reason: 'Demote' }],
      createTestContext(),
      { fetchFn: mock.fetchFn },
    )
    assert.equal(result.outcome, 'skipped')
    assert.equal(result.code, 'protected')
    assert.deepEqual(mock.state.members[0].collections, owner().collections)
    assert.deepEqual(mutations(mock), [])
  })
})

describe('Vaultwarden native: Managers reported as Custom, groups, error codes and dedicated collections', () => {
  const manager = (overrides = {}) => ({
    id: 'mem_manager',
    email: 'head@tum-blockchain.com',
    type: 3,
    status: 2,
    groups: ['grp_board'],
    collections: [{ id: 'col_it', readOnly: false, hidePasswords: false, manage: true }],
    ...overrides,
  })
  const desiredManager = [{ memberId: 7, email: 'head@tum-blockchain.com', targetRole: 'manager', reason: 'Head of department' }]

  test('a Manager that Vaultwarden reports as Custom matches a Manager rule, so no role change is planned', async () => {
    const mock = createStatefulNativeVaultwardenMock({ members: [manager()] })
    const adapter = createVaultwardenAdapter({ fetchFn: mock.fetchFn })
    const ctx = createNativeTestContext()

    const [record] = await adapter.listAccess(ctx)
    assert.equal(record.role, 'manager')
    const diff = await adapter.dryRunDiff(desiredManager, ctx)
    assert.deepEqual(diff.toUpdate, [])
    assert.equal(diff.unchangedCount, 1)
  })

  test('promoting to Manager converges: after the write the next diff is empty', async () => {
    const mock = createStatefulNativeVaultwardenMock({ members: [manager({ type: 2 })] })
    const adapter = createVaultwardenAdapter({ fetchFn: mock.fetchFn })
    const ctx = createNativeTestContext()

    const before = await adapter.dryRunDiff(desiredManager, ctx)
    assert.deepEqual(before.toUpdate.map((item) => [item.currentRole, item.desiredRole]), [['user', 'manager']])
    const [result] = await adapter.grantAccess(before.toUpdate, ctx)
    assert.equal(result.outcome, 'applied')
    assert.equal(mock.state.members[0].type, 3)
    assert.deepEqual(mock.state.members[0].groups, ['grp_board'], 'groups are read and sent back, not wiped')
    const after = await adapter.dryRunDiff(desiredManager, ctx)
    assert.deepEqual(after.toUpdate, [])
  })

  test('a Manager who manages every collection keeps that access when a collection is added', async () => {
    const mock = createStatefulNativeVaultwardenMock({ members: [manager({ accessAll: true })] })
    const adapter = createVaultwardenAdapter({ fetchFn: mock.fetchFn })
    const [result] = await adapter.grantAccess(
      [{ action: 'update', identifier: 'head@tum-blockchain.com', currentRole: 'manager_all_collections', desiredRole: 'manager_all_collections', reason: 'Add collection', metadata: { collectionIds: ['col_finance'] } }],
      createNativeTestContext(),
    )
    assert.equal(result.outcome, 'applied')
    const put = mock.requests.find((r) => r.method === 'PUT')
    assert.equal(put.bodyJson.type, 4)
    assert.deepEqual(put.bodyJson.permissions, { editAnyCollection: true, deleteAnyCollection: true, createNewCollections: true })
    assert.equal(mock.state.members[0].type, 3)
    assert.equal(mock.state.members[0].accessAll, true)
  })

  test('a Manager with every collection is its own role, so a plain Manager rule plans taking that access away', async () => {
    const mock = createStatefulNativeVaultwardenMock({ members: [manager({ accessAll: true })] })
    const adapter = createVaultwardenAdapter({ fetchFn: mock.fetchFn })
    const ctx = createNativeTestContext()

    const [record] = await adapter.listAccess(ctx)
    assert.equal(record.role, 'manager_all_collections')
    const diff = await adapter.dryRunDiff(desiredManager, ctx)
    assert.deepEqual(diff.toUpdate.map((item) => [item.currentRole, item.desiredRole]), [['manager_all_collections', 'manager']])
    await adapter.grantAccess(diff.toUpdate, ctx)
    assert.deepEqual([mock.state.members[0].type, mock.state.members[0].accessAll], [3, false])
    assert.deepEqual(mock.state.members[0].collections.map((c) => c.id), ['col_it'], 'assigned collections stay')
    assert.deepEqual((await adapter.dryRunDiff(desiredManager, ctx)).toUpdate, [])
  })

  test('an Admin made Manager loses the access to every collection that only Admin gave', async () => {
    const mock = createStatefulNativeVaultwardenMock({ members: [manager({ type: 1, collections: [] })] })
    const adapter = createVaultwardenAdapter({ fetchFn: mock.fetchFn })
    const ctx = createNativeTestContext()

    const diff = await adapter.dryRunDiff(desiredManager, ctx)
    assert.deepEqual(diff.toUpdate.map((item) => [item.currentRole, item.desiredRole]), [['admin', 'manager']])
    await adapter.grantAccess(diff.toUpdate, ctx)
    const put = mock.requests.find((r) => r.method === 'PUT')
    assert.deepEqual([put.bodyJson.type, put.bodyJson.permissions], [3, {}])
    assert.deepEqual([mock.state.members[0].type, mock.state.members[0].accessAll], [3, false])
    assert.deepEqual((await adapter.dryRunDiff(desiredManager, ctx)).toUpdate, [])
  })

  test('a collection cannot be taken from someone who can open every collection; the failure says why', async () => {
    const mock = createStatefulNativeVaultwardenMock({ members: [manager({ accessAll: true, collections: [] })] })
    const vercel = createVaultwardenCollectionAdapter({
      id: 'vercel-access-all-test',
      displayName: 'Vercel',
      collectionIdSecretName: 'vaultwarden.vercel_collection_id',
      fetchFn: mock.fetchFn,
    })
    const ctx = createNativeTestContext({ secrets: { 'vaultwarden.vercel_collection_id': 'col_vercel' } })
    const listed = await vercel.listAccess(ctx)
    assert.deepEqual(listed.map((r) => [r.email, r.raw.viaAccessAll]), [['head@tum-blockchain.com', true]])
    const [result] = await vercel.revokeAccess([{ action: 'revoke', identifier: 'head@tum-blockchain.com', reason: 'Not a Vercel user' }], ctx)
    assert.deepEqual([result.outcome, result.code], ['failed', 'access_all'])
  })

  test('a refused write fails with a short code, never only the platform text', async () => {
    const mock = createStatefulNativeVaultwardenMock({ members: [manager({ type: 2 })] })
    const fetchFn = async (url, init = {}) =>
      (init.method ?? 'GET').toUpperCase() === 'PUT'
        ? jsonResponse({ message: 'Only owners can grant this role' }, { status: 400 })
        : mock.fetchFn(url, init)
    const adapter = createVaultwardenAdapter({ fetchFn })
    const [result] = await adapter.grantAccess(
      [{ action: 'update', identifier: 'head@tum-blockchain.com', currentRole: 'user', desiredRole: 'manager', reason: 'Promote' }],
      createNativeTestContext(),
    )
    assert.equal(result.outcome, 'failed')
    assert.equal(result.code, 'platform_rejected')
  })

  test('a dedicated collection refuses grants while it holds other items too', async () => {
    const shared = createStatefulNativeVaultwardenMock({
      members: [manager({ type: 2, collections: [] })],
      ciphers: [
        { id: 'c1', collectionIds: ['col_vercel'] },
        { id: 'c2', collectionIds: ['col_vercel', 'col_it'] },
        { id: 'c3', collectionIds: ['col_it'] },
      ],
    })
    const config = {
      id: 'vercel-dedicated-test',
      displayName: 'Vercel',
      collectionIdSecretName: 'vaultwarden.vercel_collection_id',
      dedicatedCollection: true,
    }
    const ctx = createNativeTestContext({ secrets: { 'vaultwarden.vercel_collection_id': 'col_vercel' } })
    const grant = [{ action: 'grant', identifier: 'head@tum-blockchain.com', desiredRole: 'member', reason: 'Head of IT' }]

    const refused = await createVaultwardenCollectionAdapter({ ...config, fetchFn: shared.fetchFn }).grantAccess(grant, ctx)
    assert.deepEqual(refused.map((r) => [r.outcome, r.code]), [['failed', 'shared_collection']])
    assert.equal(shared.requests.some((r) => r.method === 'PUT' || r.method === 'POST' && r.pathname !== '/identity/connect/token'), false)

    const dedicated = createStatefulNativeVaultwardenMock({
      members: [manager({ type: 2, collections: [] })],
      ciphers: [{ id: 'c1', collectionIds: ['col_vercel'] }, { id: 'c3', collectionIds: ['col_it'] }],
    })
    const [applied] = await createVaultwardenCollectionAdapter({ ...config, fetchFn: dedicated.fetchFn }).grantAccess(grant, ctx)
    assert.equal(applied.outcome, 'applied')
    assert.deepEqual(dedicated.state.members[0].collections.map((c) => c.id), ['col_vercel'])
  })
})
