import assert from 'node:assert/strict'
import { createVerify, generateKeyPairSync } from 'node:crypto'
import test, { describe } from 'node:test'

import {
  loadProvisioningModule,
  runAdapterContractTests,
} from './contract.helper.mjs'

const secretsMod = loadProvisioningModule('secrets.ts')
const googleMod = loadProvisioningModule(
  'adapters/google-workspace/index.ts',
)

const { createInMemorySecretProvider } = secretsMod
const {
  createGoogleWorkspaceAdapter,
  createGoogleWorkspaceClient,
  googleWorkspaceAdapter,
  GOOGLE_WORKSPACE_ADAPTER_ID,
  GOOGLE_WORKSPACE_ALL_MEMBERS_GROUP,
  GOOGLE_WORKSPACE_DEFAULT_MANAGED_GROUPS,
  DEFAULT_GOOGLE_WORKSPACE_SCOPES,
  DEFAULT_GOOGLE_OAUTH_TOKEN_URL,
  GOOGLE_JWT_BEARER_GRANT_TYPE,
  formatGroupMembershipId,
  parseGroupMembershipId,
  parseManagedGroupsConfig,
  signGoogleServiceAccountJwt,
} = googleMod

const { privateKey: TEST_PRIVATE_KEY, publicKey: TEST_PUBLIC_KEY } =
  generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  })

const DEFAULT_MANAGED_TEST_GROUPS = [
  'members@tum-blockchain.com',
  'it@tum-blockchain.com',
  'marketing@tum-blockchain.com',
]

const DEFAULT_SECRETS = {
  'google.service_account_email':
    'access-provisioner@tbc-prod.iam.gserviceaccount.com',
  'google.service_account_private_key': TEST_PRIVATE_KEY,
  'google.delegated_admin_email': 'it@tum-blockchain.com',
  'google.domain': 'tum-blockchain.com',
  'google.managed_groups': JSON.stringify(DEFAULT_MANAGED_TEST_GROUPS),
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

function verifyRs256Jwt(jwt, publicKeyPem) {
  const parts = jwt.split('.')
  assert.equal(parts.length, 3, 'JWT must have 3 dot-separated segments')
  const [encodedHeader, encodedPayload, signature] = parts
  const header = JSON.parse(
    Buffer.from(encodedHeader, 'base64url').toString('utf8'),
  )
  const payload = JSON.parse(
    Buffer.from(encodedPayload, 'base64url').toString('utf8'),
  )

  const verifier = createVerify('RSA-SHA256')
  verifier.update(`${encodedHeader}.${encodedPayload}`)
  verifier.end()
  const isValid = verifier.verify(publicKeyPem, signature, 'base64url')
  assert.equal(isValid, true, 'JWT RS256 signature must verify with public key')

  return { header, payload }
}

function createContractMockFetch(records) {
  const requests = []
  const byGroup = new Map()
  for (const record of records) {
    const parsed = parseGroupMembershipId(record.email)
    assert.ok(parsed, `Expected composite record.email, got ${record.email}`)
    const list = byGroup.get(parsed.groupEmail) ?? []
    list.push({
      id: record.externalId.split(':').slice(1).join(':') || parsed.memberEmail,
      email: parsed.memberEmail,
      role: record.role,
      type: 'USER',
      status: record.status === 'inactive' ? 'SUSPENDED' : 'ACTIVE',
    })
    byGroup.set(parsed.groupEmail, list)
  }

  const fetchFn = async (url, init = {}) => {
    const method = (init.method ?? 'GET').toUpperCase()
    requests.push({ method, url, init })
    const parsedUrl = new URL(url)

    if (
      method === 'POST' &&
      url === DEFAULT_GOOGLE_OAUTH_TOKEN_URL
    ) {
      return jsonResponse({
        access_token: 'ya29.contract-test-token',
        expires_in: 3600,
        token_type: 'Bearer',
      })
    }

    const membersMatch = parsedUrl.pathname.match(
      /^\/admin\/directory\/v1\/groups\/([^/]+)\/members$/,
    )
    if (method === 'GET' && membersMatch) {
      const groupEmail = decodeURIComponent(membersMatch[1]).toLowerCase()
      return jsonResponse({
        members: byGroup.get(groupEmail) ?? [],
      })
    }

    return jsonResponse(
      { error: { message: `Unhandled ${method} ${url}` } },
      { status: 404 },
    )
  }

  return { fetchFn, requests }
}

const contractSampleActual = [
  {
    externalId: 'members@tum-blockchain.com:101',
    email: 'it@tum-blockchain.com|members@tum-blockchain.com',
    role: 'OWNER',
    status: 'active',
  },
  {
    externalId: 'members@tum-blockchain.com:102',
    email: 'alice@tum-blockchain.com|members@tum-blockchain.com',
    role: 'MEMBER',
    status: 'active',
  },
  {
    externalId: 'it@tum-blockchain.com:102',
    email: 'alice@tum-blockchain.com|it@tum-blockchain.com',
    role: 'MEMBER',
    status: 'active',
  },
  {
    externalId: 'marketing@tum-blockchain.com:103',
    email: 'former@tum-blockchain.com|marketing@tum-blockchain.com',
    role: 'MEMBER',
    status: 'active',
  },
]

const contractSampleDesired = [
  {
    memberId: 1,
    email: 'alice@tum-blockchain.com',
    targetRole: 'MEMBER',
    metadata: {
      groups: ['members@tum-blockchain.com', 'it@tum-blockchain.com'],
    },
  },
  {
    memberId: 2,
    email: 'bob@tum-blockchain.com',
    targetRole: 'MEMBER',
    metadata: {
      groups: ['members@tum-blockchain.com', 'marketing@tum-blockchain.com'],
    },
  },
]

let lastContractRequests = []

runAdapterContractTests({
  name: 'google-workspace',
  createAdapter: () => {
    const mock = createContractMockFetch(contractSampleActual)
    lastContractRequests = mock.requests
    return createGoogleWorkspaceAdapter({
      fetchFn: mock.fetchFn,
      managedGroups: DEFAULT_MANAGED_TEST_GROUPS,
    })
  },
  createContext: ({ dryRun }) => createTestContext({ dryRun }),
  sampleDesired: contractSampleDesired,
  sampleActual: contractSampleActual,
  assertNoMutations: () => {
    const nonReadCalls = lastContractRequests.filter(
      (req) =>
        req.method !== 'GET' && req.url !== DEFAULT_GOOGLE_OAUTH_TOKEN_URL,
    )
    assert.deepEqual(nonReadCalls, [])
  },
})

describe('google-workspace adapter — unit tests', () => {
  test('default singleton exposes expected metadata and secret requirements', () => {
    assert.equal(googleWorkspaceAdapter.id, GOOGLE_WORKSPACE_ADAPTER_ID)
    assert.equal(
      googleWorkspaceAdapter.displayName,
      'Google Workspace (Groups, Shared Drives & Calendars)',
    )
    assert.equal(googleWorkspaceAdapter.mode, 'automated')
    assert.equal(googleWorkspaceAdapter.identityKey, 'email')
    assert.deepEqual(googleWorkspaceAdapter.capabilities, {
      canList: true,
      canGrant: true,
      canRevoke: true,
      canUpdateRole: true,
      supportsDryRun: true,
    })

    const secretNames = googleWorkspaceAdapter.requiredSecrets.map(
      (s) => s.name,
    )
    assert.deepEqual(secretNames, [
      'google.service_account_email',
      'google.service_account_private_key',
      'google.delegated_admin_email',
      'google.domain',
      'google.managed_groups',
    ])
    assert.ok(
      GOOGLE_WORKSPACE_DEFAULT_MANAGED_GROUPS.includes(
        GOOGLE_WORKSPACE_ALL_MEMBERS_GROUP,
      ),
    )
    assert.ok(
      GOOGLE_WORKSPACE_DEFAULT_MANAGED_GROUPS.includes(
        'it@tum-blockchain.com',
      ),
    )
    assert.ok(
      GOOGLE_WORKSPACE_DEFAULT_MANAGED_GROUPS.includes(
        'board@tum-blockchain.com',
      ),
    )
  })

  test('formatGroupMembershipId, parseGroupMembershipId, and parseManagedGroupsConfig helpers', () => {
    const id = formatGroupMembershipId(
      ' Alice@TUM-Blockchain.com ',
      ' IT@TUM-Blockchain.com ',
    )
    assert.equal(id, 'alice@tum-blockchain.com|it@tum-blockchain.com')
    assert.deepEqual(parseGroupMembershipId(id), {
      memberEmail: 'alice@tum-blockchain.com',
      groupEmail: 'it@tum-blockchain.com',
    })
    assert.equal(parseGroupMembershipId('plain@tum-blockchain.com'), null)
    assert.equal(parseGroupMembershipId('a|b|c'), null)

    assert.deepEqual(
      parseManagedGroupsConfig(
        '["Members@tum-blockchain.com", "it@tum-blockchain.com", "IT@tum-blockchain.com"]',
      ),
      ['members@tum-blockchain.com', 'it@tum-blockchain.com'],
    )
    assert.deepEqual(
      parseManagedGroupsConfig(
        'members@tum-blockchain.com, board@tum-blockchain.com',
      ),
      ['members@tum-blockchain.com', 'board@tum-blockchain.com'],
    )
  })

  test('signs a verifiable RS256 Domain-Wide Delegation JWT and exchanges/caches OAuth access token', async () => {
    const escapedKey = TEST_PRIVATE_KEY.replace(/\n/g, '\\n')
    let currentMs = 1_700_000_000_000

    const jwt = signGoogleServiceAccountJwt({
      serviceAccountEmail: 'provisioner@tbc.iam.gserviceaccount.com',
      privateKey: escapedKey,
      delegatedAdminEmail: 'it@tum-blockchain.com',
      nowMs: currentMs,
      ttlSeconds: 3600,
    })

    const { header, payload } = verifyRs256Jwt(jwt, TEST_PUBLIC_KEY)
    assert.deepEqual(header, { alg: 'RS256', typ: 'JWT' })
    assert.equal(payload.iss, 'provisioner@tbc.iam.gserviceaccount.com')
    assert.equal(payload.sub, 'it@tum-blockchain.com')
    assert.equal(payload.aud, DEFAULT_GOOGLE_OAUTH_TOKEN_URL)
    assert.equal(payload.scope, DEFAULT_GOOGLE_WORKSPACE_SCOPES.join(' '))
    assert.equal(payload.iat, Math.floor(currentMs / 1000))
    assert.equal(payload.exp, Math.floor(currentMs / 1000) + 3600)

    let tokenCalls = 0
    const client = createGoogleWorkspaceClient(
      {
        serviceAccountEmail: 'provisioner@tbc.iam.gserviceaccount.com',
        privateKey: escapedKey,
        delegatedAdminEmail: 'it@tum-blockchain.com',
      },
      {
        now: () => currentMs,
        fetchFn: async (url, init) => {
          assert.equal(url, DEFAULT_GOOGLE_OAUTH_TOKEN_URL)
          assert.equal(init.method, 'POST')
          assert.equal(
            init.headers['Content-Type'],
            'application/x-www-form-urlencoded',
          )
          const params = new URLSearchParams(init.body)
          assert.equal(params.get('grant_type'), GOOGLE_JWT_BEARER_GRANT_TYPE)
          const assertion = params.get('assertion')
          assert.ok(assertion)
          verifyRs256Jwt(assertion, TEST_PUBLIC_KEY)

          tokenCalls += 1
          return jsonResponse({
            access_token: `ya29.token-${tokenCalls}`,
            expires_in: 3600,
          })
        },
      },
    )

    const first = await client.getAccessToken()
    const second = await client.getAccessToken()
    assert.equal(first.accessToken, 'ya29.token-1')
    assert.equal(second.accessToken, 'ya29.token-1')
    assert.equal(tokenCalls, 1, 'token should be cached while valid')

    // Advance past refresh buffer (3600s - 60s)
    currentMs += 3550 * 1000
    const refreshed = await client.getAccessToken()
    assert.equal(refreshed.accessToken, 'ya29.token-2')
    assert.equal(tokenCalls, 2)
  })

  test('listAccess paginates across multiple groups via nextPageToken and skips nested GROUP entries', async () => {
    const requestedUrls = []
    const fetchFn = async (url, init = {}) => {
      requestedUrls.push(`${init.method ?? 'GET'} ${url}`)
      if (url === DEFAULT_GOOGLE_OAUTH_TOKEN_URL) {
        return jsonResponse({ access_token: 'ya29.page-token', expires_in: 3600 })
      }

      const parsed = new URL(url)
      const pageToken = parsed.searchParams.get('pageToken')

      if (
        parsed.pathname ===
        '/admin/directory/v1/groups/members%40tum-blockchain.com/members'
      ) {
        if (!pageToken) {
          return jsonResponse({
            members: [
              {
                id: 'u-1',
                email: 'alice@tum-blockchain.com',
                role: 'MEMBER',
                type: 'USER',
                status: 'ACTIVE',
              },
              {
                id: 'g-nested',
                email: 'it@tum-blockchain.com',
                role: 'MEMBER',
                type: 'GROUP',
                status: 'ACTIVE',
              },
            ],
            nextPageToken: 'page-2',
          })
        }
        if (pageToken === 'page-2') {
          return jsonResponse({
            members: [
              {
                id: 'u-2',
                email: 'bob@tum-blockchain.com',
                role: 'MANAGER',
                type: 'USER',
                status: 'ACTIVE',
              },
            ],
          })
        }
      }

      if (
        parsed.pathname ===
        '/admin/directory/v1/groups/it%40tum-blockchain.com/members'
      ) {
        return jsonResponse({
          members: [
            {
              id: 'u-1',
              email: 'alice@tum-blockchain.com',
              role: 'MEMBER',
              type: 'USER',
              status: 'ACTIVE',
            },
          ],
        })
      }

      return jsonResponse({ members: [] })
    }

    const adapter = createGoogleWorkspaceAdapter({
      fetchFn,
      managedGroups: ['members@tum-blockchain.com', 'it@tum-blockchain.com'],
    })
    const records = await adapter.listAccess(createTestContext())

    assert.equal(records.length, 3)
    assert.deepEqual(
      records.map((r) => ({
        externalId: r.externalId,
        email: r.email,
        role: r.role,
        status: r.status,
      })),
      [
        {
          externalId: 'members@tum-blockchain.com:u-1',
          email: 'alice@tum-blockchain.com|members@tum-blockchain.com',
          role: 'MEMBER',
          status: 'active',
        },
        {
          externalId: 'members@tum-blockchain.com:u-2',
          email: 'bob@tum-blockchain.com|members@tum-blockchain.com',
          role: 'MANAGER',
          status: 'active',
        },
        {
          externalId: 'it@tum-blockchain.com:u-1',
          email: 'alice@tum-blockchain.com|it@tum-blockchain.com',
          role: 'MEMBER',
          status: 'active',
        },
      ],
    )
    assert.ok(
      requestedUrls.some((entry) => entry.includes('pageToken=page-2')),
      'must follow nextPageToken pagination',
    )
  })

  test('dryRunDiff enforces TBC group rules: active member + advisor kept, inactive/non-dept removed, OWNER & it@ protected', async () => {
    const groupMembers = {
      'members@tum-blockchain.com': [
        {
          id: '1',
          email: 'it@tum-blockchain.com',
          role: 'MEMBER',
          status: 'ACTIVE',
        },
        {
          id: '2',
          email: 'owner-admin@tum-blockchain.com',
          role: 'OWNER',
          status: 'ACTIVE',
        },
        {
          id: '3',
          email: 'active-it@tum-blockchain.com',
          role: 'MEMBER',
          status: 'ACTIVE',
        },
        {
          id: '4',
          email: 'former-member@tum-blockchain.com',
          role: 'MEMBER',
          status: 'ACTIVE',
        },
      ],
      'it@tum-blockchain.com': [
        {
          id: '1',
          email: 'it@tum-blockchain.com',
          role: 'OWNER',
          status: 'ACTIVE',
        },
        {
          id: '3',
          email: 'active-it@tum-blockchain.com',
          role: 'MEMBER',
          status: 'ACTIVE',
        },
        {
          id: '5',
          email: 'it-advisor@tum-blockchain.com',
          role: 'MEMBER',
          status: 'ACTIVE',
        },
        {
          id: '6',
          email: 'marketing-only@tum-blockchain.com',
          role: 'MEMBER',
          status: 'ACTIVE',
        },
        {
          id: '4',
          email: 'former-member@tum-blockchain.com',
          role: 'MEMBER',
          status: 'ACTIVE',
        },
      ],
    }

    const fetchFn = async (url) => {
      if (url === DEFAULT_GOOGLE_OAUTH_TOKEN_URL) {
        return jsonResponse({ access_token: 'ya29.diff-token', expires_in: 3600 })
      }
      const parsed = new URL(url)
      const match = parsed.pathname.match(
        /^\/admin\/directory\/v1\/groups\/([^/]+)\/members$/,
      )
      if (match) {
        const group = decodeURIComponent(match[1]).toLowerCase()
        return jsonResponse({ members: groupMembers[group] ?? [] })
      }
      return jsonResponse({ error: { message: 'Not found' } }, { status: 404 })
    }

    const adapter = createGoogleWorkspaceAdapter({
      fetchFn,
      managedGroups: ['members@tum-blockchain.com', 'it@tum-blockchain.com'],
    })

    const desired = [
      // Active IT member -> members@ + it@
      {
        memberId: 10,
        email: 'active-it@tum-blockchain.com',
        targetRole: 'MEMBER',
        metadata: {
          groups: ['members@tum-blockchain.com', 'it@tum-blockchain.com'],
        },
      },
      // Department advisor (not active member, only advisor for IT) -> keeps it@ ONLY
      {
        memberId: 11,
        email: 'it-advisor@tum-blockchain.com',
        targetRole: 'MEMBER',
        metadata: {
          groups: ['it@tum-blockchain.com'],
        },
      },
      // New active member without explicit groups -> defaults to members@
      {
        memberId: 12,
        email: 'new-member@tum-blockchain.com',
        targetRole: 'MEMBER',
      },
    ]

    const diff = await adapter.dryRunDiff(desired, createTestContext())

    assert.equal(diff.unchangedCount, 3)
    assert.deepEqual(
      diff.toGrant.map((item) => item.identifier),
      ['new-member@tum-blockchain.com|members@tum-blockchain.com'],
    )

    // former-member removed from both groups; marketing-only removed from it@
    assert.deepEqual(
      diff.toRevoke.map((item) => item.identifier).sort(),
      [
        'former-member@tum-blockchain.com|it@tum-blockchain.com',
        'former-member@tum-blockchain.com|members@tum-blockchain.com',
        'marketing-only@tum-blockchain.com|it@tum-blockchain.com',
      ],
    )

    // it@tum-blockchain.com (in both groups) and OWNER role are protected from revocation
    assert.deepEqual(
      [...diff.protectedSkipped].sort(),
      [
        'it@tum-blockchain.com|it@tum-blockchain.com',
        'it@tum-blockchain.com|members@tum-blockchain.com',
        'owner-admin@tum-blockchain.com|members@tum-blockchain.com',
      ],
    )
  })

  test('grantAccess & revokeAccess enforce preserveUserAccounts: true (never call /users), handle 409/404 idempotently, and support role update', async () => {
    const calls = []

    const fetchFn = async (url, init = {}) => {
      const method = (init.method ?? 'GET').toUpperCase()
      const parsedBody =
        typeof init.body === 'string' &&
        init.headers?.['Content-Type'] === 'application/json'
          ? JSON.parse(init.body)
          : init.body
      calls.push({ method, url, body: parsedBody })

      if (url === DEFAULT_GOOGLE_OAUTH_TOKEN_URL) {
        return jsonResponse({ access_token: 'ya29.mut-token', expires_in: 3600 })
      }

      if (
        method === 'POST' &&
        url.endsWith('/groups/members%40tum-blockchain.com/members')
      ) {
        if (parsedBody.email === 'already@tum-blockchain.com') {
          return jsonResponse(
            {
              error: {
                code: 409,
                message: 'Member already exists.',
                errors: [{ reason: 'duplicate', message: 'Member already exists.' }],
              },
            },
            { status: 409 },
          )
        }
        return jsonResponse({ id: 'new-1', ...parsedBody }, { status: 200 })
      }

      if (
        method === 'PUT' &&
        url.endsWith(
          '/groups/it%40tum-blockchain.com/members/lead%40tum-blockchain.com',
        )
      ) {
        return jsonResponse({ email: 'lead@tum-blockchain.com', role: parsedBody.role })
      }

      if (method === 'GET' && url.includes('/groups/') && url.includes('/members/')) {
        // The revoke re-reads the live membership first.
        if (url.includes('missing%40tum-blockchain.com')) {
          return jsonResponse({ error: { code: 404, errors: [{ reason: 'notFound' }] } }, { status: 404 })
        }
        return jsonResponse({ email: decodeURIComponent(url.split('/members/')[1]), role: 'MEMBER' })
      }

      if (
        method === 'DELETE' &&
        url.includes('/groups/') &&
        url.includes('/members/')
      ) {
        if (url.includes('missing%40tum-blockchain.com')) {
          return jsonResponse(
            {
              error: {
                code: 404,
                message: 'Resource Not Found: memberKey',
                errors: [{ reason: 'notFound' }],
              },
            },
            { status: 404 },
          )
        }
        return new Response(null, { status: 204 })
      }

      return jsonResponse({ error: { message: 'Unexpected call' } }, { status: 500 })
    }

    const adapter = createGoogleWorkspaceAdapter({
      fetchFn,
      preserveUserAccounts: true,
    })

    const grantResults = await adapter.grantAccess(
      [
        {
          action: 'grant',
          identifier: 'newbie@tum-blockchain.com|members@tum-blockchain.com',
          desiredRole: 'MEMBER',
          reason: 'Grant all-members shared drive & calendar access',
        },
        {
          action: 'grant',
          identifier: 'already@tum-blockchain.com|members@tum-blockchain.com',
          desiredRole: 'MEMBER',
          reason: 'Idempotent grant',
        },
        {
          action: 'update',
          identifier: 'lead@tum-blockchain.com|it@tum-blockchain.com',
          currentRole: 'MEMBER',
          desiredRole: 'MANAGER',
          reason: 'Promote to group manager',
        },
      ],
      createTestContext(),
    )

    assert.deepEqual(
      grantResults.map((r) => r.outcome),
      ['applied', 'skipped', 'applied'],
    )

    const revokeResults = await adapter.revokeAccess(
      [
        {
          action: 'revoke',
          identifier: 'former@tum-blockchain.com|it@tum-blockchain.com',
          currentRole: 'MEMBER',
          reason: 'No longer in IT department',
        },
        {
          action: 'revoke',
          identifier: 'missing@tum-blockchain.com|members@tum-blockchain.com',
          currentRole: 'MEMBER',
          reason: 'Already removed',
        },
      ],
      createTestContext(),
    )

    assert.deepEqual(
      revokeResults.map((r) => r.outcome),
      ['applied', 'skipped'],
    )
    assert.match(revokeResults[0].details, /account preserved/i)

    // Verify NO /users endpoint (DELETE or PUT suspension) was EVER called!
    const userLifecycleCalls = calls.filter((c) =>
      c.url.includes('/admin/directory/v1/users'),
    )
    assert.deepEqual(
      userLifecycleCalls,
      [],
      'preserveUserAccounts=true must never call /admin/directory/v1/users',
    )
  })

  test('healthCheck verifies allMembersGroupEmail and handles failures cleanly', async () => {
    const okAdapter = createGoogleWorkspaceAdapter({
      fetchFn: async (url) => {
        if (url === DEFAULT_GOOGLE_OAUTH_TOKEN_URL) {
          return jsonResponse({ access_token: 'ya29.hc-token', expires_in: 3600 })
        }
        assert.equal(
          url,
          'https://admin.googleapis.com/admin/directory/v1/groups/members%40tum-blockchain.com',
        )
        return jsonResponse({
          id: 'grp-members',
          email: 'members@tum-blockchain.com',
          name: 'TBC Active Members',
        })
      },
    })

    const okResult = await okAdapter.healthCheck(createTestContext())
    assert.equal(okResult.ok, true)
    assert.match(okResult.details, /members@tum-blockchain\.com/)

    const failAdapter = createGoogleWorkspaceAdapter({
      fetchFn: async (url) => {
        if (url === DEFAULT_GOOGLE_OAUTH_TOKEN_URL) {
          return jsonResponse(
            {
              error: 'unauthorized_client',
              error_description: 'Client is unauthorized to retrieve access tokens',
            },
            { status: 401 },
          )
        }
        return jsonResponse({}, { status: 500 })
      },
    })

    const failResult = await failAdapter.healthCheck(createTestContext())
    assert.equal(failResult.ok, false)
    assert.match(failResult.details, /unauthorized_client/)
  })
})

describe('google-workspace revoke safety (Step 4)', () => {
  function recordingFetch(liveRoles) {
    const deletes = []
    const fetchFn = async (url, init = {}) => {
      const method = (init.method ?? 'GET').toUpperCase()
      if (url === DEFAULT_GOOGLE_OAUTH_TOKEN_URL) {
        return jsonResponse({ access_token: 'ya29.safety', expires_in: 3600 })
      }
      if (method === 'GET' && url.includes('/members/')) {
        const email = decodeURIComponent(url.split('/members/')[1])
        const role = liveRoles[email]
        return role
          ? jsonResponse({ email, role })
          : jsonResponse({ error: { code: 404, errors: [{ reason: 'notFound' }] } }, { status: 404 })
      }
      if (method === 'DELETE') {
        deletes.push(url)
        return new Response(null, { status: 204 })
      }
      return jsonResponse({ error: { message: 'Unexpected call' } }, { status: 500 })
    }
    return { fetchFn, deletes }
  }

  const revoke = (identifier, currentRole = 'MEMBER') => ({ action: 'revoke', identifier, currentRole, reason: 'Offboard' })

  test('re-checks protected identifiers at revoke time, even when the item reached the adapter', async () => {
    const { fetchFn, deletes } = recordingFetch({ 'it@tum-blockchain.com': 'MEMBER' })
    const adapter = createGoogleWorkspaceAdapter({ fetchFn })
    const [result] = await adapter.revokeAccess(
      [revoke('IT@tum-blockchain.com|members@tum-blockchain.com')],
      createTestContext(),
    )
    assert.equal(result.outcome, 'skipped')
    assert.equal(result.code, 'protected')
    assert.equal(deletes.length, 0)
  })

  test('re-checks the live group role: an OWNER is never removed, even when the plan said MEMBER', async () => {
    const { fetchFn, deletes } = recordingFetch({ 'promoted@tum-blockchain.com': 'OWNER' })
    const adapter = createGoogleWorkspaceAdapter({ fetchFn })
    const [result] = await adapter.revokeAccess(
      [revoke('promoted@tum-blockchain.com|members@tum-blockchain.com')],
      createTestContext(),
    )
    assert.equal(result.outcome, 'skipped')
    assert.equal(result.code, 'protected')
    assert.equal(deletes.length, 0)
  })

  test('an address already out of the group is skipped as absent without a DELETE', async () => {
    const { fetchFn, deletes } = recordingFetch({})
    const adapter = createGoogleWorkspaceAdapter({ fetchFn })
    const [result] = await adapter.revokeAccess(
      [revoke('gone@tum-blockchain.com|members@tum-blockchain.com')],
      createTestContext(),
    )
    assert.equal(result.outcome, 'skipped')
    assert.equal(result.code, 'absent')
    assert.equal(deletes.length, 0)
  })

  test('passes the abort signal to every request', async () => {
    const signals = []
    const { fetchFn: inner } = recordingFetch({ 'former@tum-blockchain.com': 'MEMBER' })
    const fetchFn = (url, init = {}) => {
      signals.push(init.signal)
      return inner(url, init)
    }
    const adapter = createGoogleWorkspaceAdapter({ fetchFn })
    const controller = new AbortController()
    const [result] = await adapter.revokeAccess(
      [revoke('former@tum-blockchain.com|members@tum-blockchain.com')],
      { ...createTestContext(), signal: controller.signal },
    )
    assert.equal(result.outcome, 'applied')
    assert.ok(signals.length >= 3)
    assert.ok(signals.every((signal) => signal === controller.signal))
  })
})

describe('google-workspace owner protection on role changes', () => {
  test('dryRunDiff: a head who owns or manages the group the rules give them has the access they should have', async () => {
    const { fetchFn, requests } = createContractMockFetch([
      {
        externalId: 'marketing@tum-blockchain.com:201',
        email: 'lead@tum-blockchain.com|marketing@tum-blockchain.com',
        role: 'OWNER',
        status: 'active',
      },
      {
        externalId: 'marketing@tum-blockchain.com:202',
        email: 'helper@tum-blockchain.com|marketing@tum-blockchain.com',
        role: 'MANAGER',
        status: 'active',
      },
      {
        externalId: 'marketing@tum-blockchain.com:203',
        email: 'former@tum-blockchain.com|marketing@tum-blockchain.com',
        role: 'OWNER',
        status: 'active',
      },
    ])
    const adapter = createGoogleWorkspaceAdapter({ fetchFn, managedGroups: DEFAULT_MANAGED_TEST_GROUPS })
    const diff = await adapter.dryRunDiff(
      [
        { memberId: 1, email: 'lead@tum-blockchain.com', targetRole: 'MEMBER', metadata: { groups: ['marketing@tum-blockchain.com'] } },
        { memberId: 2, email: 'helper@tum-blockchain.com', targetRole: 'MEMBER', metadata: { groups: ['marketing@tum-blockchain.com'] } },
      ],
      createTestContext({ dryRun: true }),
    )

    // Not demoted, not protected: their higher group role is kept and counts as correct.
    assert.deepEqual(diff.toUpdate, [])
    assert.equal(diff.protectedSkipped.some((id) => id.startsWith('lead@') || id.startsWith('helper@')), false)
    assert.equal(diff.unchangedCount, 2)
    // An owner the rules do not give the group is still never removed automatically.
    assert.deepEqual(diff.protectedSkipped, ['former@tum-blockchain.com|marketing@tum-blockchain.com'])
    assert.equal(diff.toRevoke.some((item) => item.identifier.startsWith('former@')), false)
    assert.deepEqual(requests.filter((req) => req.method !== 'GET' && req.url !== DEFAULT_GOOGLE_OAUTH_TOKEN_URL), [])
  })

  function updateFetch(liveRoles) {
    const puts = []
    const fetchFn = async (url, init = {}) => {
      const method = (init.method ?? 'GET').toUpperCase()
      if (url === DEFAULT_GOOGLE_OAUTH_TOKEN_URL) {
        return jsonResponse({ access_token: 'ya29.update', expires_in: 3600 })
      }
      if (method === 'GET' && url.includes('/members/')) {
        const email = decodeURIComponent(url.split('/members/')[1])
        const role = liveRoles[email]
        return role
          ? jsonResponse({ email, role })
          : jsonResponse({ error: { code: 404, errors: [{ reason: 'notFound' }] } }, { status: 404 })
      }
      if (method === 'PUT') {
        puts.push(url)
        return jsonResponse({ role: JSON.parse(init.body).role })
      }
      return jsonResponse({ error: { message: 'Unexpected call' } }, { status: 500 })
    }
    return { fetchFn, puts }
  }

  const update = (identifier, currentRole, desiredRole) => ({
    action: 'update',
    identifier,
    currentRole,
    desiredRole,
    reason: 'Role change',
  })

  test('grantAccess refuses to change the role of a live OWNER, even when the plan said MANAGER', async () => {
    const { fetchFn, puts } = updateFetch({ 'promoted@tum-blockchain.com': 'OWNER' })
    const adapter = createGoogleWorkspaceAdapter({ fetchFn })
    const [result] = await adapter.grantAccess(
      [update('promoted@tum-blockchain.com|marketing@tum-blockchain.com', 'MANAGER', 'MEMBER')],
      createTestContext(),
    )
    assert.equal(result.outcome, 'skipped')
    assert.equal(result.code, 'protected')
    assert.deepEqual(puts, [])
  })

  test('grantAccess refuses a role change for a protected account without calling Google', async () => {
    const { fetchFn, puts } = updateFetch({ 'it@tum-blockchain.com': 'MEMBER' })
    const adapter = createGoogleWorkspaceAdapter({ fetchFn })
    const [result] = await adapter.grantAccess(
      [update('IT@tum-blockchain.com|members@tum-blockchain.com', 'MEMBER', 'MANAGER')],
      createTestContext(),
    )
    assert.equal(result.outcome, 'skipped')
    assert.equal(result.code, 'protected')
    assert.deepEqual(puts, [])
  })

  test('a role change for an address no longer in the group is skipped as absent', async () => {
    const { fetchFn, puts } = updateFetch({})
    const adapter = createGoogleWorkspaceAdapter({ fetchFn })
    const [result] = await adapter.grantAccess(
      [update('gone@tum-blockchain.com|marketing@tum-blockchain.com', 'MANAGER', 'MEMBER')],
      createTestContext(),
    )
    assert.equal(result.outcome, 'skipped')
    assert.equal(result.code, 'absent')
    assert.deepEqual(puts, [])
  })

  test('an unprotected role change still goes through', async () => {
    const { fetchFn, puts } = updateFetch({ 'helper@tum-blockchain.com': 'MANAGER' })
    const adapter = createGoogleWorkspaceAdapter({ fetchFn })
    const [result] = await adapter.grantAccess(
      [update('helper@tum-blockchain.com|marketing@tum-blockchain.com', 'MANAGER', 'MEMBER')],
      createTestContext(),
    )
    assert.equal(result.outcome, 'applied')
    assert.equal(puts.length, 1)
  })
})

describe('google-workspace account suspension (Left and Kicked out)', () => {
  // Groups from `groups`, users from `users` (email → { suspended, isAdmin }); records PATCHes and token scopes.
  function directoryFetch({ groups = {}, users = {}, listUsers = false }) {
    const patches = []
    const scopes = []
    const fetchFn = async (url, init = {}) => {
      const method = (init.method ?? 'GET').toUpperCase()
      if (url === DEFAULT_GOOGLE_OAUTH_TOKEN_URL) {
        const assertion = new URLSearchParams(init.body).get('assertion')
        scopes.push(JSON.parse(Buffer.from(assertion.split('.')[1], 'base64url').toString()).scope)
        return jsonResponse({ access_token: 'ya29.suspend', expires_in: 3600 })
      }
      const path = new URL(url).pathname
      const members = path.match(/\/groups\/([^/]+)\/members$/)
      if (method === 'GET' && members) {
        return jsonResponse({ members: groups[decodeURIComponent(members[1])] ?? [] })
      }
      // The domain's user list, only when a test passes `listUsers` (otherwise it fails, as without the scope).
      if (method === 'GET' && path === '/admin/directory/v1/users') {
        return listUsers
          ? jsonResponse({ users: Object.entries(users).map(([email, fields]) => ({ primaryEmail: email, ...fields })) })
          : jsonResponse({ error: { message: 'users list not offered' } }, { status: 403 })
      }
      const user = path.match(/\/users\/([^/]+)$/)
      if (user) {
        const email = decodeURIComponent(user[1])
        if (method === 'PATCH') {
          patches.push({ email, body: JSON.parse(init.body) })
          return jsonResponse({ primaryEmail: email, suspended: true })
        }
        return users[email]
          ? jsonResponse({ primaryEmail: email, ...users[email] })
          : jsonResponse({ error: { code: 404, errors: [{ reason: 'notFound' }] } }, { status: 404 })
      }
      return jsonResponse({ error: { message: `Unexpected ${method} ${url}` } }, { status: 500 })
    }
    return { fetchFn, patches, scopes }
  }
  const member = (email, role = 'MEMBER', status = 'ACTIVE') => ({ id: email, email, role, type: 'USER', status })

  test('dryRunDiff plans an approval-gated suspension and removes the groups, for active accounts only', async () => {
    const { fetchFn, patches } = directoryFetch({
      groups: { 'members@tum-blockchain.com': [member('gone@tum-blockchain.com'), member('admin@tum-blockchain.com')] },
      users: {
        'gone@tum-blockchain.com': { suspended: false },
        'done@tum-blockchain.com': { suspended: true },
        'admin@tum-blockchain.com': { suspended: false, isAdmin: true },
      },
    })
    const adapter = createGoogleWorkspaceAdapter({ fetchFn, managedGroups: DEFAULT_MANAGED_TEST_GROUPS })
    const diff = await adapter.dryRunDiff(
      [
        { memberId: 1, email: 'gone@tum-blockchain.com', targetRole: 'SUSPENDED', metadata: { groups: ['members@tum-blockchain.com'] } },
        { memberId: 2, email: 'done@tum-blockchain.com', targetRole: 'SUSPENDED' },
        { memberId: 3, email: 'nobody@tum-blockchain.com', targetRole: 'SUSPENDED' },
        { memberId: 4, email: 'admin@tum-blockchain.com', targetRole: 'SUSPENDED' },
        { memberId: 5, email: 'it@tum-blockchain.com', targetRole: 'SUSPENDED' },
      ],
      createTestContext({ dryRun: true }),
    )
    assert.deepEqual(diff.toUpdate.map((item) => [item.identifier, item.currentRole, item.desiredRole, item.requiresApproval]), [
      ['gone@tum-blockchain.com', 'MEMBER', 'SUSPENDED', true],
    ])
    // No group is granted to a suspended account; the memberships it has are removed.
    assert.deepEqual(diff.toGrant, [])
    assert.deepEqual(diff.toRevoke.map((item) => item.identifier).sort(), [
      'admin@tum-blockchain.com|members@tum-blockchain.com',
      'gone@tum-blockchain.com|members@tum-blockchain.com',
    ])
    assert.equal(diff.unchangedCount, 1, 'an account that is already suspended needs nothing')
    // Admins, the account the automation acts as and protected accounts are never suspended.
    assert.deepEqual([...diff.protectedSkipped].sort(), ['admin@tum-blockchain.com', 'it@tum-blockchain.com'])
    assert.deepEqual(patches, [])
  })

  test('a suspended account the rules want active again becomes a manual task, not a grant', async () => {
    const { fetchFn } = directoryFetch({
      groups: { 'members@tum-blockchain.com': [member('back@tum-blockchain.com', 'MEMBER', 'SUSPENDED')] },
    })
    const adapter = createGoogleWorkspaceAdapter({ fetchFn, managedGroups: DEFAULT_MANAGED_TEST_GROUPS })
    const diff = await adapter.dryRunDiff(
      [{ memberId: 7, email: 'back@tum-blockchain.com', targetRole: 'MEMBER', metadata: { groups: ['members@tum-blockchain.com', 'it@tum-blockchain.com'] } }],
      createTestContext({ dryRun: true }),
    )
    assert.deepEqual(diff.toGrant, [])
    assert.deepEqual(diff.manualTasks.map((task) => [task.identifier, task.currentRole, task.desiredRole, task.metadata.originalAction]), [
      ['back@tum-blockchain.com', 'SUSPENDED', 'MEMBER', 'update'],
    ])
  })

  test('an account the rules want is a task of its own: Create when it does not exist, Reactivate when suspended', async () => {
    const { fetchFn, patches } = directoryFetch({
      listUsers: true,
      groups: { 'members@tum-blockchain.com': [member('here@tum-blockchain.com')] },
      users: {
        'here@tum-blockchain.com': { suspended: false },
        'paused@tum-blockchain.com': { suspended: true },
      },
    })
    const adapter = createGoogleWorkspaceAdapter({ fetchFn, managedGroups: DEFAULT_MANAGED_TEST_GROUPS })
    const groups = { groups: ['members@tum-blockchain.com'] }
    const diff = await adapter.dryRunDiff(
      [
        { memberId: 1, email: 'here@tum-blockchain.com', targetRole: 'MEMBER', metadata: groups },
        { memberId: 2, email: 'paused@tum-blockchain.com', targetRole: 'MEMBER', metadata: groups },
        { memberId: 3, email: 'new@tum-blockchain.com', targetRole: 'MEMBER', metadata: groups },
      ],
      createTestContext({ dryRun: true }),
    )
    // Neither is a missing group membership: nothing is granted to them.
    assert.deepEqual(diff.toGrant, [])
    assert.deepEqual(
      diff.manualTasks.map((task) => [task.identifier, task.currentRole, task.desiredRole, task.metadata.accountAction]).sort(),
      [
        ['new@tum-blockchain.com', 'NO_ACCOUNT', 'MEMBER', 'create'],
        ['paused@tum-blockchain.com', 'SUSPENDED', 'MEMBER', 'reactivate'],
      ],
    )
    assert.match(diff.manualTasks.find((task) => task.identifier === 'new@tum-blockchain.com').reason, /^Create /)
    assert.ok(diff.manualTasks.every((task) => task.requiresApproval === true))
    assert.deepEqual(patches, [])
  })

  test('grantAccess suspends with the user write scope after re-reading the live account', async () => {
    const { fetchFn, patches, scopes } = directoryFetch({ users: { 'gone@tum-blockchain.com': { suspended: false } } })
    const adapter = createGoogleWorkspaceAdapter({ fetchFn })
    const [result] = await adapter.grantAccess(
      [{ action: 'update', identifier: 'gone@tum-blockchain.com', currentRole: 'MEMBER', desiredRole: 'SUSPENDED', metadata: { accountAction: 'suspend', memberEmail: 'gone@tum-blockchain.com' } }],
      createTestContext(),
    )
    assert.equal(result.outcome, 'applied')
    assert.deepEqual(patches, [{ email: 'gone@tum-blockchain.com', body: { suspended: true } }])
    assert.ok(scopes.some((scope) => scope.split(' ').includes('https://www.googleapis.com/auth/admin.directory.user')))
  })

  test('grantAccess refuses to suspend an admin, a protected account or one already suspended', async () => {
    const { fetchFn, patches } = directoryFetch({
      users: { 'boss@tum-blockchain.com': { isAdmin: true }, 'done@tum-blockchain.com': { suspended: true } },
    })
    const adapter = createGoogleWorkspaceAdapter({ fetchFn })
    const suspend = (email) => ({ action: 'update', identifier: email, desiredRole: 'SUSPENDED', metadata: { accountAction: 'suspend' } })
    const results = await adapter.grantAccess(
      ['boss@tum-blockchain.com', 'it@tum-blockchain.com', 'done@tum-blockchain.com', 'nobody@tum-blockchain.com'].map(suspend),
      createTestContext(),
    )
    assert.deepEqual(results.map((r) => [r.outcome, r.code ?? null]), [
      ['skipped', 'protected'],
      ['skipped', 'protected'],
      ['skipped', null],
      ['skipped', 'absent'],
    ])
    assert.deepEqual(patches, [])
  })

  test('dry-run grantAccess never suspends', async () => {
    const { fetchFn, patches } = directoryFetch({ users: { 'gone@tum-blockchain.com': {} } })
    const adapter = createGoogleWorkspaceAdapter({ fetchFn })
    const [result] = await adapter.grantAccess(
      [{ action: 'update', identifier: 'gone@tum-blockchain.com', desiredRole: 'SUSPENDED', metadata: { accountAction: 'suspend' } }],
      createTestContext({ dryRun: true }),
    )
    assert.equal(result.outcome, 'skipped')
    assert.deepEqual(patches, [])
  })
})
