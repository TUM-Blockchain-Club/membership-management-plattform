import assert from 'node:assert/strict'
import test, { describe } from 'node:test'

import {
  loadProvisioningModule,
  runAdapterContractTests,
} from './contract.helper.mjs'

const secretsMod = loadProvisioningModule('secrets.ts')
const vercelMod = loadProvisioningModule('adapters/vercel/index.ts')

const { createInMemorySecretProvider } = secretsMod
const { createVercelAdapter, vercelAdapter, auditVercelSingleSeat } = vercelMod
const { createVaultwardenAdapter } = loadProvisioningModule('adapters/vaultwarden/index.ts')
const { resolveDesiredEntitlements, platformsAffectedByRules, platformsDecidingDesired } =
  loadProvisioningModule('desired.ts')
const { evaluateEntitlementsFromStoredRules } = loadProvisioningModule('rulesStore.ts')

const VERCEL_COLLECTION_ID = 'col_vercel_shared_pro'

const DEFAULT_SECRETS = {
  'vaultwarden.base_url': 'https://vault.tum-blockchain.com',
  'vaultwarden.client_id': 'organization.tbc-org-uuid',
  'vaultwarden.client_secret': 'vw_org_super_secret',
  'vaultwarden.vercel_collection_id': VERCEL_COLLECTION_ID,
}

const AUDIT_SECRETS = {
  ...DEFAULT_SECRETS,
  'vercel.api_token': 'vcp_readonly_audit_token',
  'vercel.team_id': 'team_tbc_prod',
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

function createCombinedMock({
  vaultwardenMembers = [],
  vaultwardenCollections = [
    { id: VERCEL_COLLECTION_ID, name: 'Vercel Pro (it@tum-blockchain.com)' },
    { id: 'col_finance', name: 'Finance Tools' },
    { id: 'col_mailgun', name: 'Mailgun EU' },
  ],
  vercelTeamMembers = [
    {
      uid: 'usr_it_owner',
      email: 'it@tum-blockchain.com',
      username: 'tbc-it',
      role: 'OWNER',
      confirmed: true,
    },
  ],
  vercelAuthFail = false,
} = {}) {
  const state = {
    vaultwardenMembers: vaultwardenMembers.map((m) => ({
      ...m,
      collections: Array.isArray(m.collections)
        ? m.collections.map((c) => ({ ...c }))
        : [],
    })),
    vaultwardenCollections: vaultwardenCollections.map((c) => ({ ...c })),
    vercelTeamMembers: vercelTeamMembers.map((m) => ({ ...m })),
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
      host: parsed.host,
      pathname: parsed.pathname,
      bodyText,
    })

    // Vaultwarden endpoints
    if (parsed.host === 'vault.tum-blockchain.com') {
      if (method === 'POST' && parsed.pathname === '/identity/connect/token') {
        return jsonResponse({
          access_token: 'vw_token_abc',
          expires_in: 3600,
          token_type: 'Bearer',
        })
      }

      if (init.headers?.Authorization !== 'Bearer vw_token_abc') {
        return jsonResponse({ message: 'Unauthorized' }, { status: 401 })
      }

      if (method === 'GET' && parsed.pathname === '/public/members') {
        return jsonResponse({ data: state.vaultwardenMembers })
      }

      if (method === 'GET' && parsed.pathname === '/public/collections') {
        return jsonResponse({ data: state.vaultwardenCollections })
      }

      if (method === 'POST' && parsed.pathname === '/public/members') {
        const body = JSON.parse(bodyText ?? '{}')
        const created = {
          id: `mem_new_${state.nextInviteSeq++}`,
          email: body.email,
          type: body.type,
          status: 0,
          accessAll: Boolean(body.accessAll),
          collections: Array.isArray(body.collections) ? body.collections : [],
        }
        state.vaultwardenMembers.push(created)
        return jsonResponse(created)
      }

      const memberMatch = parsed.pathname.match(/^\/public\/members\/([^/]+)$/)
      if (memberMatch) {
        const memberId = decodeURIComponent(memberMatch[1])
        const idx = state.vaultwardenMembers.findIndex((m) => m.id === memberId)
        if (idx === -1) {
          return jsonResponse({ message: 'Not found' }, { status: 404 })
        }

        if (method === 'PUT') {
          const body = JSON.parse(bodyText ?? '{}')
          const updated = {
            ...state.vaultwardenMembers[idx],
            type: body.type,
            accessAll: Boolean(body.accessAll),
            collections: Array.isArray(body.collections)
              ? body.collections
              : [],
          }
          state.vaultwardenMembers[idx] = updated
          return jsonResponse(updated)
        }

        if (method === 'DELETE') {
          state.vaultwardenMembers.splice(idx, 1)
          return new Response(null, { status: 204 })
        }
      }
    }

    // Vercel endpoints (read-only audit ONLY!)
    if (parsed.host === 'api.vercel.com') {
      if (vercelAuthFail) {
        return jsonResponse(
          { error: { message: 'Invalid token' } },
          { status: 401 },
        )
      }
      if (
        method === 'GET' &&
        parsed.pathname === '/v3/teams/team_tbc_prod/members'
      ) {
        return jsonResponse({
          members: state.vercelTeamMembers,
          pagination: {
            count: state.vercelTeamMembers.length,
            next: null,
            prev: null,
          },
        })
      }
    }

    return jsonResponse(
      { error: { message: `Unhandled ${method} ${url}` } },
      { status: 404 },
    )
  }

  return { fetchFn, requests, state }
}

const contractVaultwardenMembers = [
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
        id: VERCEL_COLLECTION_ID,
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
  {
    id: 'mem_bob_pending',
    email: 'bob@tum-blockchain.com',
    type: 2,
    status: 0,
    accessAll: false,
    collections: [
      {
        id: VERCEL_COLLECTION_ID,
        readOnly: true,
        hidePasswords: false,
        manage: false,
      },
    ],
  },
  {
    id: 'mem_other_only',
    email: 'other@tum-blockchain.com',
    type: 2,
    status: 2,
    accessAll: false,
    collections: [
      {
        id: 'col_mailgun',
        readOnly: false,
        hidePasswords: false,
        manage: false,
      },
    ],
  },
]

// Only the 3 members with access to VERCEL_COLLECTION_ID should be returned by listAccess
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
    role: 'member',
    status: 'active',
  },
  {
    externalId: 'mem_bob_pending',
    email: 'bob@tum-blockchain.com',
    role: 'read_only',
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
    targetRole: 'member',
  },
]

let latestContractRequests = []

runAdapterContractTests({
  name: 'Vercel (via Vaultwarden Shared Seat) Adapter',
  createAdapter: () => {
    const mock = createCombinedMock({
      vaultwardenMembers: contractVaultwardenMembers,
    })
    latestContractRequests = mock.requests
    return createVercelAdapter({ fetchFn: mock.fetchFn })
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
      'dryRunDiff must not perform mutating Vaultwarden or Vercel API calls',
    )
  },
})

describe('Vercel (via Vaultwarden Shared Seat) Adapter — unit tests', () => {
  test('vercelAdapter metadata and secrets reflect Vaultwarden-backed shared seat + optional audit', () => {
    assert.equal(vercelAdapter.id, 'vercel')
    assert.equal(
      vercelAdapter.displayName,
      'Vercel (via Vaultwarden Shared Seat)',
    )
    assert.equal(vercelAdapter.mode, 'automated')
    assert.equal(vercelAdapter.identityKey, 'email')

    assert.deepEqual(
      vercelAdapter.requiredSecrets.map((s) => ({
        name: s.name,
        required: s.required,
      })),
      [
        { name: 'vaultwarden.base_url', required: true },
        { name: 'vaultwarden.client_id', required: true },
        { name: 'vaultwarden.client_secret', required: true },
        { name: 'vaultwarden.organization_id', required: false },
        { name: 'vaultwarden.vercel_collection_id', required: true },
        { name: 'vercel.api_token', required: false },
        { name: 'vercel.team_id', required: false },
      ],
    )
  })

  test('listAccess, grantAccess, and revokeAccess delegate to Vaultwarden collection and NEVER call POST /v2/teams/.../members', async () => {
    const mock = createCombinedMock({
      vaultwardenMembers: [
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
              id: 'col_finance',
              readOnly: true,
              hidePasswords: false,
              manage: false,
            },
            {
              id: 'col_mailgun',
              readOnly: false,
              hidePasswords: false,
              manage: false,
            },
          ],
        },
      ],
    })

    const adapter = createVercelAdapter({ fetchFn: mock.fetchFn })
    const ctx = createTestContext({ secrets: AUDIT_SECRETS })

    // Initially only it@tum-blockchain.com (via accessAll) has access to the Vercel collection
    const before = await adapter.listAccess(ctx)
    assert.deepEqual(
      before.map((r) => r.email),
      ['it@tum-blockchain.com'],
    )

    // Grant Vercel access to existing Vaultwarden member (Alice) + new member (Carol)
    const grantResults = await adapter.grantAccess(
      [
        {
          action: 'grant',
          identifier: 'alice@tum-blockchain.com',
          desiredRole: 'member',
          reason: 'IT developer needs Vercel Pro shared login',
        },
        {
          action: 'grant',
          identifier: 'carol@tum-blockchain.com',
          desiredRole: 'member',
          reason: 'New IT developer needs Vercel Pro shared login',
        },
      ],
      ctx,
    )
    assert.deepEqual(
      grantResults.map((r) => r.outcome),
      ['applied', 'applied'],
    )

    // Assert ZERO calls were made to api.vercel.com (especially NEVER POST /v2/teams/.../members)
    const vercelCalls = mock.requests.filter((r) => r.host === 'api.vercel.com')
    assert.deepEqual(
      vercelCalls,
      [],
      'grantAccess must NEVER call Vercel Team API or invite a $20/mo seat',
    )
    assert.equal(
      mock.requests.some((r) => /\/v2\/teams\/.*\/members/.test(r.pathname)),
      false,
    )

    // Verify Alice received col_vercel while keeping col_finance and col_mailgun
    const aliceAfterGrant = mock.state.vaultwardenMembers.find(
      (m) => m.email === 'alice@tum-blockchain.com',
    )
    assert.deepEqual(
      aliceAfterGrant.collections.map((c) => c.id),
      ['col_finance', 'col_mailgun', VERCEL_COLLECTION_ID],
    )

    // Verify Carol was invited to Vaultwarden with ONLY col_vercel
    const carolAfterGrant = mock.state.vaultwardenMembers.find(
      (m) => m.email === 'carol@tum-blockchain.com',
    )
    assert.ok(carolAfterGrant)
    assert.deepEqual(
      carolAfterGrant.collections.map((c) => c.id),
      [VERCEL_COLLECTION_ID],
    )

    // listAccess now shows all 3 members with Vercel collection access
    const afterGrantList = await adapter.listAccess(ctx)
    assert.deepEqual(
      afterGrantList.map((r) => r.email),
      [
        'it@tum-blockchain.com',
        'alice@tum-blockchain.com',
        'carol@tum-blockchain.com',
      ],
    )
  })

  test('revokeAccess removes ONLY the Vercel collection from Vaultwarden and preserves all other collections', async () => {
    const mock = createCombinedMock({
      vaultwardenMembers: [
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
              id: 'col_finance',
              readOnly: true,
              hidePasswords: true,
              manage: false,
            },
            {
              id: VERCEL_COLLECTION_ID,
              readOnly: false,
              hidePasswords: false,
              manage: false,
            },
            {
              id: 'col_mailgun',
              readOnly: false,
              hidePasswords: false,
              manage: false,
            },
          ],
        },
      ],
    })

    const adapter = createVercelAdapter({ fetchFn: mock.fetchFn })
    const ctx = createTestContext({ secrets: AUDIT_SECRETS })

    // dryRunDiff protects it@tum-blockchain.com and queues only Alice for revoke
    const diff = await adapter.dryRunDiff([], ctx)
    assert.deepEqual(diff.protectedSkipped, ['it@tum-blockchain.com'])
    assert.deepEqual(
      diff.toRevoke.map((i) => i.identifier),
      ['alice@tum-blockchain.com'],
    )

    // Revoking both it@tum-blockchain.com and Alice skips protected account and updates Alice
    const revokeResults = await adapter.revokeAccess(
      [
        {
          action: 'revoke',
          identifier: 'it@tum-blockchain.com',
          reason: 'Should be protected',
        },
        {
          action: 'revoke',
          identifier: 'alice@tum-blockchain.com',
          externalId: 'mem_alice',
          reason: 'No longer in IT',
        },
      ],
      ctx,
    )

    assert.deepEqual(
      revokeResults.map((r) => r.outcome),
      ['skipped', 'applied'],
    )

    // NEVER calls DELETE on Vaultwarden member or any Vercel Team API endpoint
    assert.deepEqual(
      mock.requests.filter((r) => r.method === 'DELETE'),
      [],
    )
    assert.deepEqual(
      mock.requests.filter((r) => r.host === 'api.vercel.com'),
      [],
    )

    // Alice still has col_finance and col_mailgun, and lost ONLY VERCEL_COLLECTION_ID
    const alice = mock.state.vaultwardenMembers.find(
      (m) => m.id === 'mem_alice',
    )
    assert.ok(alice)
    assert.deepEqual(alice.collections, [
      {
        id: 'col_finance',
        readOnly: true,
        hidePasswords: true,
        manage: false,
      },
      {
        id: 'col_mailgun',
        readOnly: false,
        hidePasswords: false,
        manage: false,
      },
    ])
  })

  test('auditVercelSingleSeat passes when only it@tum-blockchain.com holds a seat and flags unauthorized extra seats (including pagination)', async () => {
    const ctx = createTestContext({ secrets: AUDIT_SECRETS })

    // Compliant 1-seat team
    const compliantFetch = async (url, init = {}) => {
      assert.equal(init.method, 'GET')
      assert.equal(
        init.headers?.Authorization,
        'Bearer vcp_readonly_audit_token',
      )
      assert.equal(
        url,
        'https://api.vercel.com/v3/teams/team_tbc_prod/members?limit=100',
      )
      return jsonResponse({
        members: [
          {
            uid: 'usr_it',
            email: 'it@tum-blockchain.com',
            role: 'OWNER',
            confirmed: true,
          },
        ],
        pagination: { count: 1, next: null },
      })
    }

    const okAudit = await auditVercelSingleSeat(ctx, compliantFetch)
    assert.equal(okAudit.ok, true)
    assert.equal(okAudit.totalSeats, 1)
    assert.equal(okAudit.ownerSeatPresent, true)
    assert.deepEqual(okAudit.unauthorizedMembers, [])
    assert.match(okAudit.details, /1-seat/i)

    // Non-compliant team with extra unauthorized seats across 2 pages
    const seenUrls = []
    const driftedFetch = async (url) => {
      seenUrls.push(url)
      const parsed = new URL(url)
      if (!parsed.searchParams.get('until')) {
        return jsonResponse({
          members: [
            {
              uid: 'usr_it',
              email: 'it@tum-blockchain.com',
              role: 'OWNER',
              confirmed: true,
            },
          ],
          pagination: { count: 1, next: 1700000000000 },
        })
      }
      return jsonResponse({
        members: [
          {
            uid: 'usr_extra_1',
            email: 'rogue-dev@tum-blockchain.com',
            role: 'DEVELOPER',
            confirmed: true,
          },
          {
            uid: 'usr_extra_2',
            email: 'extra-member@tum-blockchain.com',
            role: 'MEMBER',
            confirmed: true,
          },
        ],
        pagination: { count: 2, next: null },
      })
    }

    const driftedAudit = await auditVercelSingleSeat(ctx, driftedFetch)
    assert.equal(seenUrls.length, 2)
    assert.equal(driftedAudit.ok, false)
    assert.equal(driftedAudit.totalSeats, 3)
    assert.equal(driftedAudit.ownerSeatPresent, true)
    assert.deepEqual(
      driftedAudit.unauthorizedMembers.map((m) => m.email),
      ['rogue-dev@tum-blockchain.com', 'extra-member@tum-blockchain.com'],
    )
    assert.match(driftedAudit.details, /rogue-dev@tum-blockchain\.com/)
    assert.match(driftedAudit.details, /extra-member@tum-blockchain\.com/)
  })

  test('healthCheck verifies Vaultwarden collection and runs optional 1-seat Vercel drift audit when configured', async () => {
    // 1. Vaultwarden OK, optional Vercel secrets NOT configured -> passes and notes audit skipped
    const mockNoAudit = createCombinedMock()
    const adapterNoAudit = createVercelAdapter({ fetchFn: mockNoAudit.fetchFn })
    const resNoAudit = await adapterNoAudit.healthCheck(createTestContext())
    assert.equal(resNoAudit.ok, true)
    assert.match(resNoAudit.details ?? '', new RegExp(VERCEL_COLLECTION_ID))
    assert.match(resNoAudit.details ?? '', /audit skipped/i)
    assert.deepEqual(
      mockNoAudit.requests.filter((r) => r.host === 'api.vercel.com'),
      [],
    )

    // 2. Vaultwarden collection missing -> fails
    const mockMissingCol = createCombinedMock({
      vaultwardenCollections: [{ id: 'col_other', name: 'Other' }],
    })
    const adapterMissingCol = createVercelAdapter({
      fetchFn: mockMissingCol.fetchFn,
    })
    const resMissingCol = await adapterMissingCol.healthCheck(
      createTestContext(),
    )
    assert.equal(resMissingCol.ok, false)
    assert.match(resMissingCol.details ?? '', /not found/i)

    // 3. Vaultwarden OK + Vercel audit secrets configured + 1-seat compliant -> passes with audit summary
    const mockCompliant = createCombinedMock()
    const adapterCompliant = createVercelAdapter({
      fetchFn: mockCompliant.fetchFn,
    })
    const resCompliant = await adapterCompliant.healthCheck(
      createTestContext({ secrets: AUDIT_SECRETS }),
    )
    assert.equal(resCompliant.ok, true)
    assert.match(resCompliant.details ?? '', /1-seat/i)

    // 4. Vaultwarden OK + Vercel audit detects unauthorized extra seat -> ok: false with drift details
    const mockDrifted = createCombinedMock({
      vercelTeamMembers: [
        {
          uid: 'usr_it',
          email: 'it@tum-blockchain.com',
          role: 'OWNER',
          confirmed: true,
        },
        {
          uid: 'usr_extra',
          email: 'unauthorized@tum-blockchain.com',
          role: 'DEVELOPER',
          confirmed: true,
        },
      ],
    })
    const adapterDrifted = createVercelAdapter({ fetchFn: mockDrifted.fetchFn })
    const resDrifted = await adapterDrifted.healthCheck(
      createTestContext({ secrets: AUDIT_SECRETS }),
    )
    assert.equal(resDrifted.ok, false)
    assert.match(resDrifted.details ?? '', /unauthorized@tum-blockchain\.com/)

    // 5. Vaultwarden OK + Vercel audit token fails with 401 -> ok: false with error details
    const mockAuthFail = createCombinedMock({ vercelAuthFail: true })
    const adapterAuthFail = createVercelAdapter({
      fetchFn: mockAuthFail.fetchFn,
    })
    const resAuthFail = await adapterAuthFail.healthCheck(
      createTestContext({ secrets: AUDIT_SECRETS }),
    )
    assert.equal(resAuthFail.ok, false)
    assert.match(resAuthFail.details ?? '', /401/)
  })

  test('works natively with dani-garcia/vaultwarden Personal API Key and normalizes vaultwarden_collection_member policy role', async () => {
    const nativeOrgId = 'org-tbc-native-uuid'
    const nativeVercelColId = 'col-it-and-dev-uuid'
    const nativeMembers = [
      {
        id: 'mem_owner',
        email: 'it@tum-blockchain.com',
        type: 0,
        status: 2,
        groups: [],
        collections: [],
      },
      {
        id: 'mem_head_of_it',
        email: 'head-of-it@tum-blockchain.com',
        type: 1,
        status: 2,
        groups: [],
        collections: [],
      },
      {
        id: 'mem_dev',
        email: 'dev@tum-blockchain.com',
        type: 2,
        status: 2,
        groups: ['grp_it'],
        collections: [
          {
            id: nativeVercelColId,
            readOnly: false,
            hidePasswords: false,
            manage: false,
          },
          {
            id: 'col_other',
            readOnly: true,
            hidePasswords: false,
            manage: false,
          },
        ],
      },
    ]

    const requests = []
    const nativeFetch = async (url, init = {}) => {
      const method = (init.method ?? 'GET').toUpperCase()
      const parsed = new URL(url)
      const bodyText = typeof init.body === 'string' ? init.body : undefined
      requests.push({ method, pathname: parsed.pathname, search: parsed.search })

      if (method === 'POST' && parsed.pathname === '/identity/connect/token') {
        const params = new URLSearchParams(bodyText ?? '')
        assert.equal(params.get('scope'), 'api')
        return jsonResponse({ access_token: 'native_tok', expires_in: 3600 })
      }
      if (init.headers?.Authorization !== 'Bearer native_tok') {
        return jsonResponse({ message: 'Unauthorized' }, { status: 401 })
      }
      if (
        method === 'GET' &&
        parsed.pathname === `/api/organizations/${nativeOrgId}/collections`
      ) {
        return jsonResponse({
          data: [
            { id: nativeVercelColId, organizationId: nativeOrgId, name: '2.enc' },
          ],
        })
      }
      if (
        method === 'GET' &&
        parsed.pathname === `/api/organizations/${nativeOrgId}/users`
      ) {
        return jsonResponse({ data: nativeMembers })
      }
      if (
        method === 'PUT' &&
        parsed.pathname === `/api/organizations/${nativeOrgId}/users/mem_dev`
      ) {
        const body = JSON.parse(bodyText ?? '{}')
        nativeMembers[2].collections = body.collections
        nativeMembers[2].groups = body.groups
        return new Response(null, { status: 200 })
      }
      return jsonResponse({ message: `Unhandled ${method} ${parsed.pathname}` }, { status: 404 })
    }

    const adapter = createVercelAdapter({ fetchFn: nativeFetch })
    const ctx = {
      secrets: createInMemorySecretProvider({
        'vaultwarden.base_url': 'https://password.tum-blockchain.com',
        'vaultwarden.client_id': 'user.it-owner-uuid',
        'vaultwarden.client_secret': 'vw_personal_secret',
        'vaultwarden.organization_id': nativeOrgId,
        'vaultwarden.vercel_collection_id': nativeVercelColId,
      }),
      dryRun: false,
    }

    const health = await adapter.healthCheck(ctx)
    assert.equal(health.ok, true)
    assert.match(health.details ?? '', new RegExp(nativeVercelColId))

    // Real DB policy rule uses targetRole: 'vaultwarden_collection_member'
    const diff = await adapter.dryRunDiff(
      [
        {
          memberId: 10,
          email: 'head-of-it@tum-blockchain.com',
          targetRole: 'vaultwarden_collection_member',
        },
        {
          memberId: 11,
          email: 'dev@tum-blockchain.com',
          targetRole: 'vaultwarden_collection_member',
        },
        {
          memberId: 12,
          email: 'new-vp@tum-blockchain.com',
          targetRole: 'vaultwarden_collection_member',
        },
      ],
      ctx,
    )

    // Both existing members match without false wrongRole updates, and it@ owner is protected
    assert.equal(diff.unchangedCount, 2)
    assert.deepEqual(diff.toUpdate, [])
    assert.deepEqual(
      diff.toGrant.map((g) => g.identifier),
      ['new-vp@tum-blockchain.com'],
    )
    assert.deepEqual(diff.toRevoke, [])
    assert.deepEqual(diff.protectedSkipped, ['it@tum-blockchain.com'])

    // Revoking dev removes ONLY the Vercel collection and preserves col_other + grp_it
    const revokeRes = await adapter.revokeAccess(
      [
        {
          action: 'revoke',
          identifier: 'dev@tum-blockchain.com',
          externalId: 'mem_dev',
          reason: 'Revoked Vercel collection',
        },
      ],
      ctx,
    )
    assert.equal(revokeRes[0].outcome, 'applied')
    assert.deepEqual(
      nativeMembers[2].collections.map((c) => c.id),
      ['col_other'],
    )
    assert.deepEqual(nativeMembers[2].groups, ['grp_it'])
    assert.equal(
      requests.some((r) => r.method === 'DELETE'),
      false,
    )
  })
})

describe('Vercel and Vaultwarden share one organization (regression)', () => {
  const rule = (platform_id, subject_type, subject_value, target_role) => ({
    id: `rule-${platform_id}-${subject_type}-${subject_value}`,
    platform_id,
    subject_type,
    subject_value,
    target_role,
    metadata: {},
    enabled: true,
    version: 1,
  })
  const grant = (member_id, platform_id) => ({
    id: `grant-${member_id}-${platform_id}`,
    member_id,
    platform_id,
    role: null,
    metadata: {},
    active: true,
    expires_at: null,
  })
  const members = [
    { id: 1, 'TBC Email': 'carol@tum-blockchain.com', Status: 'Active', Role: 'Core Member', Department: 'IT & Development' },
    { id: 2, 'TBC Email': 'dave@tum-blockchain.com', Status: 'Active', Role: 'Core Member', Department: 'Marketing' },
  ]
  // Carol has Vercel only; Dave has Vaultwarden only.
  const state = {
    rules: [
      rule('vercel', 'default', '*', null),
      rule('vercel', 'explicit_grant', '*', 'vaultwarden_collection_member'),
      rule('vaultwarden', 'default', '*', null),
      rule('vaultwarden', 'explicit_grant', '*', 'user'),
    ],
    grants: [grant(1, 'vercel'), grant(2, 'vaultwarden')],
  }
  const plain = (value) => JSON.parse(JSON.stringify(value))

  test('the dependency is declared both ways', () => {
    assert.deepEqual(plain(platformsDecidingDesired('vaultwarden')), ['vaultwarden', 'vercel'])
    assert.deepEqual(plain(platformsAffectedByRules('vercel')), ['vercel', 'vaultwarden'])
    assert.deepEqual(plain(platformsDecidingDesired('github')), ['github'])
  })

  test('granting Vercel and then syncing Vaultwarden keeps the Vercel member in the organization', async () => {
    const mock = createCombinedMock({
      vaultwardenMembers: [
        { id: 'mem_owner', email: 'it@tum-blockchain.com', type: 0, status: 2, accessAll: true, collections: [] },
      ],
    })
    const ctx = createTestContext()
    const vercel = createVercelAdapter({ fetchFn: mock.fetchFn })
    const vaultwarden = createVaultwardenAdapter({ fetchFn: mock.fetchFn })

    // 1. Vercel: Carol is invited into the organization with the Vercel collection.
    const vercelDesired = resolveDesiredEntitlements(members, state, vercel)
    const vercelDiff = await vercel.dryRunDiff(vercelDesired, { ...ctx, dryRun: true })
    assert.deepEqual(vercelDiff.toGrant.map((i) => i.identifier), ['carol@tum-blockchain.com'])
    const granted = await vercel.grantAccess(vercelDiff.toGrant, ctx)
    assert.deepEqual(granted.map((r) => r.outcome), ['applied'])

    // Without the dependency, Vaultwarden would remove Carol again: this was the bug.
    const ownOnly = evaluateEntitlementsFromStoredRules(members, state.rules, state.grants, 'vaultwarden', { identityKey: 'email' })
    const buggyDiff = await vaultwarden.dryRunDiff(ownOnly, { ...ctx, dryRun: true })
    assert.deepEqual(buggyDiff.toRevoke.map((i) => i.identifier), ['carol@tum-blockchain.com'])

    // 2. Vaultwarden: Carol is wanted as a plain user, so nothing of hers is revoked or changed.
    const vaultDesired = resolveDesiredEntitlements(members, state, vaultwarden)
    const carol = vaultDesired.find((e) => e.memberId === 1)
    assert.equal(carol.targetRole, 'user')
    assert.deepEqual(plain(carol.metadata), { requiredBy: 'vercel' })
    const vaultDiff = await vaultwarden.dryRunDiff(vaultDesired, { ...ctx, dryRun: true })
    assert.deepEqual(vaultDiff.toRevoke, [])
    assert.deepEqual(vaultDiff.toUpdate, [])
    assert.deepEqual(vaultDiff.toGrant.map((i) => i.identifier), ['dave@tum-blockchain.com'])
    await vaultwarden.grantAccess(vaultDiff.toGrant, ctx)
    await vaultwarden.revokeAccess(vaultDiff.toRevoke, ctx)

    // 3. Vercel again: Carol still holds the collection, so there is nothing to do.
    const after = await vercel.dryRunDiff(vercelDesired, { ...ctx, dryRun: true })
    assert.deepEqual([...after.toGrant, ...after.toRevoke, ...after.toUpdate], [])
    assert.ok(mock.requests.every((r) => r.method !== 'DELETE'), 'no organization member was deleted')
  })

  test('a member wanted on both platforms keeps the Vaultwarden rule role', () => {
    const both = { ...state, grants: [...state.grants, grant(1, 'vaultwarden')] }
    const desired = resolveDesiredEntitlements(members, {
      ...both,
      rules: both.rules.map((r) => (r.platform_id === 'vaultwarden' && r.subject_type === 'explicit_grant' ? { ...r, target_role: 'manager' } : r)),
    }, { id: 'vaultwarden', identityKey: 'email' })
    assert.deepEqual(plain(desired.map((e) => [e.memberId, e.targetRole]).sort()), [[1, 'manager'], [2, 'manager']])
  })
})
