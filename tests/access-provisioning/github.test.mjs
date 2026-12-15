import assert from 'node:assert/strict'
import { createVerify, generateKeyPairSync } from 'node:crypto'
import test, { describe } from 'node:test'

import {
  loadProvisioningModule,
  runAdapterContractTests,
} from './contract.helper.mjs'

const secretsMod = loadProvisioningModule('secrets.ts')
const githubMod = loadProvisioningModule('adapters/github/index.ts')

const { createInMemorySecretProvider } = secretsMod
const {
  createGitHubAdapter,
  createGitHubClient,
  githubAdapter,
  GITHUB_BRAIN_REPOS,
  GITHUB_MEMBERS_TEAM_SLUG,
  signGitHubAppJwt,
  parseNextLink,
} = githubMod

const { privateKey: TEST_PRIVATE_KEY, publicKey: TEST_PUBLIC_KEY } =
  generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  })

const DEFAULT_SECRETS = {
  'github.app_id': '123456',
  'github.app_installation_id': '987654321',
  'github.app_private_key': TEST_PRIVATE_KEY,
  'github.org': 'tum-blockchain',
  'github.protected_logins': 'tbc-break-glass, tbc-owner',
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

function createContractMockFetch(state) {
  const requests = []
  const fetchFn = async (url, init = {}) => {
    const method = (init.method ?? 'GET').toUpperCase()
    requests.push({ method, url, init })
    const parsed = new URL(url)

    if (
      method === 'POST' &&
      parsed.pathname === '/app/installations/987654321/access_tokens'
    ) {
      return jsonResponse(
        {
          token: 'ghs_contract_install_token',
          expires_at: new Date(Date.now() + 3600_000).toISOString(),
        },
        { status: 201 },
      )
    }

    if (method === 'GET' && parsed.pathname === '/orgs/tum-blockchain/members') {
      const role = parsed.searchParams.get('role')
      const activeMembers = state.members.filter(
        (m) => m.status === 'active' && (role !== 'admin' || m.role === 'admin'),
      )
      return jsonResponse(
        activeMembers.map((m) => ({
          id: Number(m.externalId),
          login: m.externalHandle,
        })),
      )
    }

    if (
      method === 'GET' &&
      parsed.pathname === '/orgs/tum-blockchain/invitations'
    ) {
      const pending = state.members.filter((m) => m.status === 'pending_invite')
      return jsonResponse(
        pending.map((m) => ({
          id: Number(m.externalId),
          login: m.externalHandle,
          role: m.role === 'admin' ? 'admin' : 'direct_member',
        })),
      )
    }

    return jsonResponse({ message: `Unhandled ${method} ${url}` }, { status: 404 })
  }

  return { fetchFn, requests }
}

const contractSampleActual = [
  {
    externalId: '1001',
    externalHandle: 'it-lead',
    role: 'admin',
    status: 'active',
  },
  {
    externalId: '1002',
    externalHandle: 'alice-dev',
    role: 'member',
    status: 'active',
  },
  {
    externalId: '2001',
    externalHandle: 'bob-pending',
    role: 'member',
    status: 'pending_invite',
  },
]

const contractSampleDesired = [
  {
    memberId: 1,
    email: 'it-lead@tum-blockchain.com',
    externalHandle: 'it-lead',
    targetRole: 'admin',
  },
  {
    memberId: 2,
    email: 'carol@tum-blockchain.com',
    externalHandle: 'carol-new',
    targetRole: 'member',
  },
]

let latestContractRequests = []

runAdapterContractTests({
  name: 'GitHub Organization Adapter',
  createAdapter: () => {
    const mock = createContractMockFetch({ members: contractSampleActual })
    latestContractRequests = mock.requests
    return createGitHubAdapter({ fetchFn: mock.fetchFn })
  },
  createContext: ({ dryRun }) => createTestContext({ dryRun }),
  sampleActual: contractSampleActual,
  sampleDesired: contractSampleDesired,
  assertNoMutations: () => {
    const mutations = latestContractRequests.filter(
      (req) =>
        req.method === 'PUT' ||
        req.method === 'DELETE' ||
        req.method === 'PATCH' ||
        (req.method === 'POST' && !req.url.endsWith('/access_tokens')),
    )
    assert.deepEqual(
      mutations,
      [],
      'dryRunDiff must not perform mutating GitHub API calls',
    )
  },
})

describe('GitHub Organization Adapter — unit tests', () => {
  test('default export githubAdapter exposes expected metadata and required secrets', () => {
    assert.equal(githubAdapter.id, 'github')
    assert.equal(githubAdapter.displayName, 'GitHub Organization')
    assert.equal(githubAdapter.mode, 'automated')
    assert.equal(githubAdapter.identityKey, 'externalHandle')
    assert.deepEqual(
      githubAdapter.requiredSecrets.map((s) => s.name),
      [
        'github.app_id',
        'github.app_installation_id',
        'github.app_private_key',
        'github.org',
        'github.protected_logins',
      ],
    )
    const protectedSecret = githubAdapter.requiredSecrets.find((s) => s.name === 'github.protected_logins')
    assert.equal(protectedSecret.required, false)
  })

  test('signs a verifiable RS256 App JWT (9 min validity, iss=appId) and exchanges it once for an installation token', async () => {
    const fixedNowMs = Date.UTC(2026, 5, 1, 12, 0, 0)
    const escapedPem = TEST_PRIVATE_KEY.replace(/\n/g, '\\n')

    const standaloneJwt = signGitHubAppJwt('123456', escapedPem, fixedNowMs)
    const { header, payload } = verifyRs256Jwt(standaloneJwt, TEST_PUBLIC_KEY)
    assert.equal(header.alg, 'RS256')
    assert.equal(header.typ, 'JWT')
    assert.equal(payload.iss, '123456')
    assert.equal(payload.exp - payload.iat, 540)
    assert.equal(payload.iat, Math.floor(fixedNowMs / 1000) - 60)

    let tokenExchangeCount = 0
    const seenAuthHeaders = []

    const fetchFn = async (url, init = {}) => {
      const parsed = new URL(url)
      const auth = init.headers?.Authorization ?? ''
      seenAuthHeaders.push({ pathname: parsed.pathname, auth })

      if (parsed.pathname === '/app/installations/987654321/access_tokens') {
        tokenExchangeCount += 1
        assert.equal(init.method, 'POST')
        assert.ok(auth.startsWith('Bearer '))
        const jwt = auth.slice('Bearer '.length)
        const verified = verifyRs256Jwt(jwt, TEST_PUBLIC_KEY)
        assert.equal(verified.payload.iss, '123456')
        assert.equal(verified.payload.exp - verified.payload.iat, 540)

        return jsonResponse(
          {
            token: 'ghs_live_installation_token',
            expires_at: new Date(fixedNowMs + 3600_000).toISOString(),
          },
          { status: 201 },
        )
      }

      assert.equal(auth, 'Bearer ghs_live_installation_token')
      assert.equal(init.headers?.['X-GitHub-Api-Version'], '2022-11-28')
      assert.equal(init.headers?.Accept, 'application/vnd.github+json')

      if (parsed.pathname === '/orgs/tum-blockchain/members') {
        return jsonResponse([])
      }
      if (parsed.pathname === '/orgs/tum-blockchain/invitations') {
        return jsonResponse([])
      }
      if (parsed.pathname === '/orgs/tum-blockchain/teams/members/members') {
        return jsonResponse([])
      }
      return jsonResponse({}, { status: 404 })
    }

    const adapter = createGitHubAdapter({
      fetchFn,
      now: () => new Date(fixedNowMs),
    })

    const records = await adapter.listAccess(
      createTestContext({ secrets: { 'github.app_private_key': escapedPem } }),
    )
    assert.deepEqual(records, [])
    assert.equal(
      tokenExchangeCount,
      1,
      'parallel listAccess endpoints must share a single installation token exchange',
    )
    assert.equal(seenAuthHeaders.length, 5)
  })

  test('parseNextLink extracts next page URL from GitHub Link headers', () => {
    assert.equal(
      parseNextLink(
        '<https://api.github.com/orgs/tum-blockchain/members?per_page=100&page=2>; rel="next", <https://api.github.com/orgs/tum-blockchain/members?per_page=100&page=4>; rel="last"',
      ),
      'https://api.github.com/orgs/tum-blockchain/members?per_page=100&page=2',
    )
    assert.equal(
      parseNextLink(
        '<https://api.github.com/orgs/tum-blockchain/members?per_page=100&page=1>; rel="prev"',
      ),
      null,
    )
    assert.equal(parseNextLink(null), null)
  })

  test('listAccess paginates Link headers, distinguishes admins vs members, and maps pending invites', async () => {
    const fetchFn = async (url) => {
      const parsed = new URL(url)
      if (parsed.pathname === '/app/installations/987654321/access_tokens') {
        return jsonResponse(
          {
            token: 'ghs_paginated_token',
            expires_at: new Date(Date.now() + 3600_000).toISOString(),
          },
          { status: 201 },
        )
      }

      if (parsed.pathname === '/orgs/tum-blockchain/members') {
        const role = parsed.searchParams.get('role')
        const page = parsed.searchParams.get('page') ?? '1'

        if (role === 'admin') {
          return jsonResponse([{ id: 10, login: 'OrgAdmin' }])
        }

        if (page === '1') {
          return jsonResponse(
            [
              { id: 10, login: 'OrgAdmin' },
              { id: 11, login: 'alice-dev' },
            ],
            {
              headers: {
                Link: '<https://api.github.com/orgs/tum-blockchain/members?per_page=100&page=2>; rel="next", <https://api.github.com/orgs/tum-blockchain/members?per_page=100&page=2>; rel="last"',
              },
            },
          )
        }

        return jsonResponse([{ id: 12, login: 'bob-dev' }])
      }

      if (parsed.pathname === '/orgs/tum-blockchain/invitations') {
        const page = parsed.searchParams.get('page') ?? '1'
        if (page === '1') {
          return jsonResponse(
            [
              {
                id: 9001,
                login: 'pending-user',
                email: null,
                role: 'direct_member',
              },
            ],
            {
              headers: {
                Link: '<https://api.github.com/orgs/tum-blockchain/invitations?per_page=100&page=2>; rel="next"',
              },
            },
          )
        }
        return jsonResponse([
          {
            id: 9002,
            login: 'pending-admin',
            email: 'admin@tum-blockchain.com',
            role: 'admin',
          },
        ])
      }

      return jsonResponse({}, { status: 404 })
    }

    const adapter = createGitHubAdapter({ fetchFn })
    const records = await adapter.listAccess(createTestContext())

    assert.equal(records.length, 5)
    assert.deepEqual(
      records.map((r) => ({
        externalId: r.externalId,
        externalHandle: r.externalHandle,
        role: r.role,
        status: r.status,
      })),
      [
        { externalId: '10', externalHandle: 'OrgAdmin', role: 'admin', status: 'active' },
        { externalId: '11', externalHandle: 'alice-dev', role: 'member', status: 'active' },
        { externalId: '12', externalHandle: 'bob-dev', role: 'member', status: 'active' },
        { externalId: '9001', externalHandle: 'pending-user', role: 'member', status: 'pending_invite' },
        { externalId: '9002', externalHandle: 'pending-admin', role: 'admin', status: 'pending_invite' },
      ],
    )
  })

  test('dryRunDiff protects admins by default and flags admin grants/updates/revokes with requiresApproval', async () => {
    const fetchFn = async (url) => {
      const parsed = new URL(url)
      if (parsed.pathname.endsWith('/access_tokens')) {
        return jsonResponse(
          { token: 'ghs_diff', expires_at: new Date(Date.now() + 3600_000).toISOString() },
          { status: 201 },
        )
      }
      if (parsed.pathname === '/orgs/tum-blockchain/members') {
        if (parsed.searchParams.get('role') === 'admin') {
          return jsonResponse([{ id: 1, login: 'head-of-it' }])
        }
        return jsonResponse([
          { id: 1, login: 'head-of-it' },
          { id: 2, login: 'existing-member' },
          { id: 3, login: 'departed-member' },
        ])
      }
      return jsonResponse([])
    }

    const desired = [
      {
        memberId: 10,
        email: 'new-member@tum-blockchain.com',
        externalHandle: 'new-member',
        targetRole: 'member',
      },
      {
        memberId: 11,
        email: 'new-admin@tum-blockchain.com',
        externalHandle: 'new-admin',
        targetRole: 'admin',
      },
      {
        memberId: 12,
        email: 'existing@tum-blockchain.com',
        externalHandle: 'existing-member',
        targetRole: 'admin',
      },
      {
        memberId: 13,
        email: 'no-handle@tum-blockchain.com',
        targetRole: 'member',
      },
    ]

    const defaultAdapter = createGitHubAdapter({ fetchFn })
    const diff = await defaultAdapter.dryRunDiff(desired, createTestContext())

    assert.deepEqual(diff.protectedSkipped, ['head-of-it'])
    assert.equal(diff.unmappedIdentities.length, 1)
    assert.equal(diff.unmappedIdentities[0].missingField, 'externalHandle')

    const memberGrant = diff.toGrant.find((i) => i.identifier === 'new-member')
    const adminGrant = diff.toGrant.find((i) => i.identifier === 'new-admin')
    assert.equal(memberGrant?.requiresApproval, undefined)
    assert.equal(adminGrant?.requiresApproval, true)

    assert.equal(diff.toUpdate.length, 1)
    assert.equal(diff.toUpdate[0].identifier, 'existing-member')
    assert.equal(diff.toUpdate[0].requiresApproval, true)

    assert.deepEqual(
      diff.toRevoke.map((i) => i.identifier),
      ['departed-member'],
    )
    assert.equal(diff.toRevoke[0].requiresApproval, undefined)

    // When protectedRoles is overridden to [], revoking an admin is flagged with requiresApproval: true
    const unprotectedAdapter = createGitHubAdapter({
      fetchFn,
      protectedRoles: [],
    })
    const diffWithAdminRevoke = await unprotectedAdapter.dryRunDiff(
      desired,
      createTestContext(),
    )
    const adminRevoke = diffWithAdminRevoke.toRevoke.find(
      (i) => i.identifier === 'head-of-it',
    )
    assert.ok(adminRevoke, 'admin revoke item should exist when unprotected')
    assert.equal(adminRevoke.requiresApproval, true)
  })

  test('grantAccess calls org membership PUT and team membership PUTs when metadata.teams is provided', async () => {
    const calls = []
    const fetchFn = async (url, init = {}) => {
      const parsed = new URL(url)
      if (parsed.pathname.endsWith('/access_tokens')) {
        return jsonResponse(
          { token: 'ghs_grant', expires_at: new Date(Date.now() + 3600_000).toISOString() },
          { status: 201 },
        )
      }
      calls.push({
        method: init.method,
        pathname: parsed.pathname,
        body: init.body ? JSON.parse(init.body) : undefined,
      })
      return jsonResponse({ state: 'pending', role: 'member' })
    }

    const adapter = createGitHubAdapter({ fetchFn })
    const results = await adapter.grantAccess(
      [
        {
          action: 'grant',
          identifier: 'alice-dev',
          desiredRole: 'member',
          reason: 'Active IT member',
          metadata: { teams: ['it-core', 'platform-web'] },
        },
        {
          action: 'update',
          identifier: 'bob-lead',
          currentRole: 'member',
          desiredRole: 'admin',
          reason: 'Promoted to Head of IT',
          metadata: { teams: ['it-core'], teamRole: 'maintainer' },
        },
      ],
      createTestContext(),
    )

    assert.equal(results.length, 2)
    assert.equal(results[0].outcome, 'applied')
    assert.equal(results[1].outcome, 'applied')

    // The role change re-reads the live membership first; a new grant does not.
    assert.deepEqual(
      calls.filter((call) => call.method === 'GET').map((call) => call.pathname),
      ['/orgs/tum-blockchain/memberships/bob-lead'],
    )
    assert.deepEqual(calls.filter((call) => call.method !== 'GET'), [
      {
        method: 'PUT',
        pathname: '/orgs/tum-blockchain/memberships/alice-dev',
        body: { role: 'member' },
      },
      {
        method: 'PUT',
        pathname: '/orgs/tum-blockchain/teams/members/memberships/alice-dev',
        body: { role: 'member' },
      },
      {
        method: 'PUT',
        pathname: '/orgs/tum-blockchain/teams/it-core/memberships/alice-dev',
        body: { role: 'member' },
      },
      {
        method: 'PUT',
        pathname: '/orgs/tum-blockchain/teams/platform-web/memberships/alice-dev',
        body: { role: 'member' },
      },
      {
        method: 'PUT',
        pathname: '/orgs/tum-blockchain/memberships/bob-lead',
        body: { role: 'admin' },
      },
      {
        method: 'PUT',
        pathname: '/orgs/tum-blockchain/teams/it-core/memberships/bob-lead',
        body: { role: 'maintainer' },
      },
    ])
  })

  test('revokeAccess calls DELETE /orgs/{org}/memberships/{username} and handles dryRun without HTTP calls', async () => {
    const calls = []
    const fetchFn = async (url, init = {}) => {
      const parsed = new URL(url)
      if (parsed.pathname.endsWith('/access_tokens')) {
        return jsonResponse(
          { token: 'ghs_revoke', expires_at: new Date(Date.now() + 3600_000).toISOString() },
          { status: 201 },
        )
      }
      if (init.method === 'GET') return jsonResponse({ state: 'active', role: 'member' })
      calls.push({ method: init.method, pathname: parsed.pathname })
      return new Response(null, { status: 204 })
    }

    const adapter = createGitHubAdapter({ fetchFn })

    const dryResults = await adapter.revokeAccess(
      [{ action: 'revoke', identifier: 'former-member', reason: 'Left club' }],
      createTestContext({ dryRun: true }),
    )
    assert.equal(dryResults[0].outcome, 'skipped')
    assert.equal(calls.length, 0)

    const liveResults = await adapter.revokeAccess(
      [
        { action: 'revoke', identifier: 'former-member', reason: 'Left club' },
        {
          action: 'revoke',
          identifier: 'pending@tum-blockchain.com',
          externalId: '777',
          reason: 'Cancel email-only invite',
        },
      ],
      createTestContext(),
    )

    assert.equal(liveResults.length, 2)
    assert.equal(liveResults[0].outcome, 'applied')
    assert.equal(liveResults[1].outcome, 'applied')
    assert.deepEqual(calls, [
      { method: 'DELETE', pathname: '/orgs/tum-blockchain/memberships/former-member' },
      { method: 'DELETE', pathname: '/orgs/tum-blockchain/invitations/777' },
    ])
  })

  test('handles 429 rate limits and API errors per item without crashing the batch', async () => {
    const fetchFn = async (url) => {
      const parsed = new URL(url)
      if (parsed.pathname.endsWith('/access_tokens')) {
        return jsonResponse(
          { token: 'ghs_rl', expires_at: new Date(Date.now() + 3600_000).toISOString() },
          { status: 201 },
        )
      }
      if (parsed.pathname.endsWith('/memberships/rate-limited-user')) {
        return jsonResponse(
          { message: 'API rate limit exceeded' },
          {
            status: 429,
            headers: { 'retry-after': '60', 'x-ratelimit-remaining': '0' },
          },
        )
      }
      if (parsed.pathname.endsWith('/memberships/missing-user')) {
        return jsonResponse({ message: 'Not Found' }, { status: 404 })
      }
      return jsonResponse({ state: 'pending', role: 'member' })
    }

    const adapter = createGitHubAdapter({ fetchFn })
    const grantResults = await adapter.grantAccess(
      [
        {
          action: 'grant',
          identifier: 'rate-limited-user',
          desiredRole: 'member',
          reason: 'Grant',
        },
        {
          action: 'grant',
          identifier: 'healthy-user',
          desiredRole: 'member',
          reason: 'Grant',
        },
      ],
      createTestContext(),
    )

    assert.equal(grantResults.length, 2)
    assert.equal(grantResults[0].outcome, 'failed')
    assert.match(grantResults[0].details ?? '', /429/)
    assert.match(grantResults[0].details ?? '', /retry after 60s/i)
    assert.equal(grantResults[1].outcome, 'applied')

    const revokeResults = await adapter.revokeAccess(
      [
        { action: 'revoke', identifier: 'missing-user', reason: 'Offboard' },
        { action: 'revoke', identifier: 'healthy-user', reason: 'Offboard' },
      ],
      createTestContext(),
    )
    assert.equal(revokeResults.length, 2)
    // Already gone is done, not failed: a re-run must not report an error.
    assert.equal(revokeResults[0].outcome, 'skipped')
    assert.equal(revokeResults[0].code, 'absent')
    assert.equal(revokeResults[1].outcome, 'applied')
  })

  test('healthCheck verifies installation token + GET /orgs/{org} and reports errors cleanly', async () => {
    let failOrg = false
    const fetchFn = async (url) => {
      const parsed = new URL(url)
      if (parsed.pathname.endsWith('/access_tokens')) {
        return jsonResponse(
          { token: 'ghs_health', expires_at: new Date(Date.now() + 3600_000).toISOString() },
          { status: 201 },
        )
      }
      if (parsed.pathname === '/orgs/tum-blockchain') {
        if (failOrg) {
          return jsonResponse({ message: 'Forbidden' }, { status: 403 })
        }
        return jsonResponse({ id: 42, login: 'tum-blockchain' })
      }
      return jsonResponse({}, { status: 404 })
    }

    const adapter = createGitHubAdapter({ fetchFn })
    const okResult = await adapter.healthCheck(createTestContext())
    assert.equal(okResult.ok, true)
    assert.match(okResult.details ?? '', /tum-blockchain/)

    failOrg = true
    const errResult = await adapter.healthCheck(createTestContext())
    assert.equal(errResult.ok, false)
    assert.match(errResult.details ?? '', /403/)

    const missingSecretResult = await adapter.healthCheck({
      secrets: createInMemorySecretProvider({}),
    })
    assert.equal(missingSecretResult.ok, false)
    assert.match(missingSecretResult.details ?? '', /github\.app_id/)
  })

  test('exports TBC GitHub constants (GITHUB_BRAIN_REPOS and GITHUB_MEMBERS_TEAM_SLUG)', () => {
    assert.deepEqual(GITHUB_BRAIN_REPOS, ['plugin', 'board', 'brain'])
    assert.equal(GITHUB_MEMBERS_TEAM_SLUG, 'members')
  })

  test('standard member grant adds user to org AND automatically adds to members team without brain repo access', async () => {
    const calls = []
    const fetchFn = async (url, init = {}) => {
      const parsed = new URL(url)
      if (parsed.pathname.endsWith('/access_tokens')) {
        return jsonResponse(
          {
            token: 'ghs_std_member',
            expires_at: new Date(Date.now() + 3600_000).toISOString(),
          },
          { status: 201 },
        )
      }
      calls.push({
        method: init.method,
        pathname: parsed.pathname,
        body: init.body ? JSON.parse(init.body) : undefined,
      })
      return jsonResponse({ state: 'pending', role: 'member' })
    }

    const adapter = createGitHubAdapter({ fetchFn })
    const results = await adapter.grantAccess(
      [
        {
          action: 'grant',
          identifier: 'standard-member',
          desiredRole: 'member',
          reason: 'Explicitly granted standard TBC GitHub access',
        },
        {
          action: 'grant',
          identifier: 'dedup-member',
          desiredRole: 'member',
          reason: 'Explicitly lists members team in metadata',
          metadata: { teams: ['members'] },
        },
        {
          action: 'grant',
          identifier: 'skip-team-member',
          desiredRole: 'member',
          reason: 'Opted out of members team',
          metadata: { skipMembersTeam: true },
        },
      ],
      createTestContext(),
    )

    assert.deepEqual(
      results.map((r) => r.outcome),
      ['applied', 'applied', 'applied'],
    )

    assert.deepEqual(calls, [
      {
        method: 'PUT',
        pathname: '/orgs/tum-blockchain/memberships/standard-member',
        body: { role: 'member' },
      },
      {
        method: 'PUT',
        pathname: '/orgs/tum-blockchain/teams/members/memberships/standard-member',
        body: { role: 'member' },
      },
      {
        method: 'PUT',
        pathname: '/orgs/tum-blockchain/memberships/dedup-member',
        body: { role: 'member' },
      },
      {
        method: 'PUT',
        pathname: '/orgs/tum-blockchain/teams/members/memberships/dedup-member',
        body: { role: 'member' },
      },
      {
        method: 'PUT',
        pathname: '/orgs/tum-blockchain/memberships/skip-team-member',
        body: { role: 'member' },
      },
    ])

    // Must never grant any brain repo collaborator access for standard members
    const brainRepoCalls = calls.filter((c) =>
      GITHUB_BRAIN_REPOS.some((repo) =>
        c.pathname.includes(`/repos/tum-blockchain/${repo}/collaborators/`),
      ),
    )
    assert.deepEqual(brainRepoCalls, [])
  })

  test('outside_collaborator grant (Brain user) invites per-repo only and NEVER calls org membership or team endpoints', async () => {
    const calls = []
    const fetchFn = async (url, init = {}) => {
      const parsed = new URL(url)
      if (parsed.pathname.endsWith('/access_tokens')) {
        return jsonResponse(
          {
            token: 'ghs_brain_collab',
            expires_at: new Date(Date.now() + 3600_000).toISOString(),
          },
          { status: 201 },
        )
      }
      calls.push({
        method: init.method,
        pathname: parsed.pathname,
        body: init.body ? JSON.parse(init.body) : undefined,
      })
      return new Response(null, { status: 201 })
    }

    const adapter = createGitHubAdapter({ fetchFn })
    const results = await adapter.grantAccess(
      [
        {
          action: 'grant',
          identifier: 'brain-user-1',
          desiredRole: 'outside_collaborator',
          reason: 'Central Brain user',
          metadata: {
            repoGrants: [{ repo: 'brain', permission: 'push' }],
          },
        },
        {
          action: 'grant',
          identifier: 'brain-reader',
          desiredRole: 'outside_collaborator',
          reason: 'Read-only Brain collaborator',
          metadata: {
            repos: ['brain'],
            repoPermission: 'pull',
          },
        },
        {
          action: 'grant',
          identifier: 'brain-missing-repos',
          desiredRole: 'outside_collaborator',
          reason: 'Missing repos should fail cleanly without org invite',
        },
      ],
      createTestContext(),
    )

    assert.equal(results.length, 3)
    assert.equal(results[0].outcome, 'applied')
    assert.equal(results[1].outcome, 'applied')
    assert.equal(results[2].outcome, 'failed')
    assert.match(results[2].details ?? '', /requires at least one repository/i)

    assert.deepEqual(calls, [
      {
        method: 'PUT',
        pathname: '/repos/tum-blockchain/brain/collaborators/brain-user-1',
        body: { permission: 'push' },
      },
      {
        method: 'PUT',
        pathname: '/repos/tum-blockchain/brain/collaborators/brain-reader',
        body: { permission: 'pull' },
      },
    ])

    const orgOrTeamCalls = calls.filter(
      (c) =>
        c.pathname.includes('/memberships/') || c.pathname.includes('/teams/'),
    )
    assert.deepEqual(
      orgOrTeamCalls,
      [],
      'outside_collaborator grant must never call org membership or team endpoints',
    )
  })

  test('Board member with metadata.repoGrants gets org membership, members team, and board repo collaborator invite', async () => {
    const calls = []
    const fetchFn = async (url, init = {}) => {
      const parsed = new URL(url)
      if (parsed.pathname.endsWith('/access_tokens')) {
        return jsonResponse(
          {
            token: 'ghs_board',
            expires_at: new Date(Date.now() + 3600_000).toISOString(),
          },
          { status: 201 },
        )
      }
      calls.push({
        method: init.method,
        pathname: parsed.pathname,
        body: init.body ? JSON.parse(init.body) : undefined,
      })
      if (parsed.pathname.includes('/collaborators/')) {
        return new Response(null, { status: 204 })
      }
      return jsonResponse({ state: 'pending', role: 'member' })
    }

    const adapter = createGitHubAdapter({ fetchFn })
    const results = await adapter.grantAccess(
      [
        {
          action: 'grant',
          identifier: 'board-member-1',
          desiredRole: 'member',
          reason: 'Board member with board brain repo access',
          metadata: {
            repoGrants: [{ repo: 'board', permission: 'push' }],
          },
        },
      ],
      createTestContext(),
    )

    assert.equal(results.length, 1)
    assert.equal(results[0].outcome, 'applied')
    assert.deepEqual(calls, [
      {
        method: 'PUT',
        pathname: '/orgs/tum-blockchain/memberships/board-member-1',
        body: { role: 'member' },
      },
      {
        method: 'PUT',
        pathname: '/orgs/tum-blockchain/teams/members/memberships/board-member-1',
        body: { role: 'member' },
      },
      {
        method: 'PUT',
        pathname: '/repos/tum-blockchain/board/collaborators/board-member-1',
        body: { permission: 'push' },
      },
    ])
  })

  test('revokeAccess removes only repo access for outside collaborators and repo-only revokes, and supports full org + repo cleanup', async () => {
    const calls = []
    const fetchFn = async (url, init = {}) => {
      const parsed = new URL(url)
      if (parsed.pathname.endsWith('/access_tokens')) {
        return jsonResponse(
          {
            token: 'ghs_revoke_repo',
            expires_at: new Date(Date.now() + 3600_000).toISOString(),
          },
          { status: 201 },
        )
      }
      if (init.method === 'GET') {
        return parsed.pathname.endsWith('/brain-outside-user')
          ? jsonResponse({ message: 'Not Found' }, { status: 404 })
          : jsonResponse({ state: 'active', role: 'member' })
      }
      calls.push({ method: init.method, pathname: parsed.pathname })
      return new Response(null, { status: 204 })
    }

    const adapter = createGitHubAdapter({ fetchFn })
    const results = await adapter.revokeAccess(
      [
        {
          action: 'revoke',
          identifier: 'brain-outside-user',
          currentRole: 'outside_collaborator',
          reason: 'Removed from Brain repo',
          metadata: { repoRevokes: ['brain'] },
        },
        {
          action: 'revoke',
          identifier: 'former-board-still-member',
          currentRole: 'member',
          reason: 'Stepped down from Board (keep org membership)',
          metadata: { repoRevokes: ['board'] },
        },
        {
          action: 'revoke',
          identifier: 'departed-board-member',
          currentRole: 'member',
          reason: 'Left club completely',
          metadata: { repoRevokes: ['board'], removeOrgMembership: true },
        },
      ],
      createTestContext(),
    )

    assert.deepEqual(
      results.map((r) => r.outcome),
      ['applied', 'applied', 'applied'],
    )

    assert.deepEqual(calls, [
      {
        method: 'DELETE',
        pathname: '/repos/tum-blockchain/brain/collaborators/brain-outside-user',
      },
      {
        method: 'DELETE',
        pathname:
          '/repos/tum-blockchain/board/collaborators/former-board-still-member',
      },
      {
        method: 'DELETE',
        pathname: '/orgs/tum-blockchain/memberships/departed-board-member',
      },
      {
        method: 'DELETE',
        pathname:
          '/repos/tum-blockchain/board/collaborators/departed-board-member',
      },
    ])
  })

  test('listAccess enriches raw.inMembersTeam via paginated listTeamMembers, fails softly on missing team, and keeps outside collaborators out of org revokes by default', async () => {
    let teamMissing = false
    const requestedPaths = []
    const fetchFn = async (url) => {
      const parsed = new URL(url)
      requestedPaths.push(`${parsed.pathname}${parsed.search}`)

      if (parsed.pathname.endsWith('/access_tokens')) {
        return jsonResponse(
          {
            token: 'ghs_list_team',
            expires_at: new Date(Date.now() + 3600_000).toISOString(),
          },
          { status: 201 },
        )
      }
      if (parsed.pathname === '/orgs/tum-blockchain/members') {
        if (parsed.searchParams.get('role') === 'admin') {
          return jsonResponse([{ id: 1, login: 'head-of-it' }])
        }
        return jsonResponse([
          { id: 1, login: 'head-of-it' },
          { id: 2, login: 'alice-dev' },
          { id: 3, login: 'bob-no-team' },
        ])
      }
      if (parsed.pathname === '/orgs/tum-blockchain/invitations') {
        return jsonResponse([])
      }
      if (parsed.pathname === '/orgs/tum-blockchain/teams/members/members') {
        if (teamMissing) {
          return jsonResponse({ message: 'Not Found' }, { status: 404 })
        }
        const page = parsed.searchParams.get('page') ?? '1'
        if (page === '1') {
          return jsonResponse([{ id: 2, login: 'alice-dev' }], {
            headers: {
              Link: '<https://api.github.com/orgs/tum-blockchain/teams/members/members?per_page=100&page=2>; rel="next"',
            },
          })
        }
        return jsonResponse([{ id: 99, login: 'someone-else' }])
      }
      if (parsed.pathname === '/orgs/tum-blockchain/outside_collaborators') {
        return jsonResponse([{ id: 500, login: 'brain-outside-user' }])
      }
      return jsonResponse({}, { status: 404 })
    }

    const adapter = createGitHubAdapter({ fetchFn })
    const records = await adapter.listAccess(createTestContext())

    assert.equal(records.length, 3)
    const alice = records.find((r) => r.externalHandle === 'alice-dev')
    const bob = records.find((r) => r.externalHandle === 'bob-no-team')
    assert.equal(alice?.raw?.inMembersTeam, true)
    assert.equal(bob?.raw?.inMembersTeam, false)
    assert.equal(
      records.some((r) => r.externalHandle === 'brain-outside-user'),
      false,
      'outside collaborators must not be mixed into default listAccess',
    )
    assert.equal(
      requestedPaths.some((p) => p.includes('/outside_collaborators')),
      false,
    )

    // Verify dryRunDiff never revokes outside collaborators by default
    const diff = await adapter.dryRunDiff(
      [
        {
          memberId: 1,
          email: 'it@tum-blockchain.com',
          externalHandle: 'head-of-it',
          targetRole: 'admin',
        },
        {
          memberId: 2,
          email: 'alice@tum-blockchain.com',
          externalHandle: 'alice-dev',
          targetRole: 'member',
        },
        {
          memberId: 3,
          email: 'bob@tum-blockchain.com',
          externalHandle: 'bob-no-team',
          targetRole: 'member',
        },
      ],
      createTestContext(),
    )
    assert.deepEqual(diff.toRevoke, [])

    // Verify soft failure when members team does not exist yet (404)
    teamMissing = true
    const warnMessages = []
    const recordsWhenMissingTeam = await adapter.listAccess({
      ...createTestContext(),
      logger: {
        info: () => {},
        warn: (msg) => warnMessages.push(msg),
        error: () => {},
      },
    })
    assert.equal(recordsWhenMissingTeam.length, 3)
    assert.equal(warnMessages.length, 1)
    assert.equal(
      recordsWhenMissingTeam.find((r) => r.externalHandle === 'alice-dev')?.raw
        ?.inMembersTeam,
      undefined,
    )

    // Verify client.listOutsideCollaborators() works with pagination directly and when opted in
    const client = createGitHubClient(
      {
        appId: '123456',
        installationId: '987654321',
        privateKey: TEST_PRIVATE_KEY,
        org: 'tum-blockchain',
      },
      { fetchFn },
    )
    const outsideCollabs = await client.listOutsideCollaborators()
    assert.deepEqual(outsideCollabs, [{ id: 500, login: 'brain-outside-user' }])

    const optedInAdapter = createGitHubAdapter({
      fetchFn,
      includeOutsideCollaborators: true,
    })
    const optedInRecords = await optedInAdapter.listAccess(createTestContext())
    assert.equal(optedInRecords.length, 4)
    const outsideRecord = optedInRecords.find(
      (r) => r.externalHandle === 'brain-outside-user',
    )
    assert.equal(outsideRecord?.role, 'outside_collaborator')
    assert.equal(outsideRecord?.raw?.outsideCollaborator, true)
  })
})

describe('GitHub revoke safety (Step 4)', () => {
  const tokenResponse = () =>
    jsonResponse(
      { token: 'ghs_safety', expires_at: new Date(Date.now() + 3600_000).toISOString() },
      { status: 201 },
    )

  function recordingFetch(memberships = {}) {
    const writes = []
    const fetchFn = async (url, init = {}) => {
      const parsed = new URL(url)
      if (parsed.pathname.endsWith('/access_tokens')) return tokenResponse()
      if (init.method === 'GET') {
        const login = decodeURIComponent(parsed.pathname.split('/').pop())
        const membership = memberships[login]
        return membership
          ? jsonResponse(membership)
          : jsonResponse({ message: 'Not Found' }, { status: 404 })
      }
      writes.push({ method: init.method, pathname: parsed.pathname })
      return new Response(null, { status: 204 })
    }
    return { fetchFn, writes }
  }

  const revoke = (identifier, extra = {}) => ({ action: 'revoke', identifier, reason: 'Offboard', ...extra })

  test('refuses every revoke when github.protected_logins is missing or blank', async () => {
    for (const value of [undefined, '', ' ,\n ']) {
      const { fetchFn, writes } = recordingFetch({ 'former-member': { state: 'active', role: 'member' } })
      const adapter = createGitHubAdapter({ fetchFn })
      const secrets = { ...DEFAULT_SECRETS }
      if (value === undefined) delete secrets['github.protected_logins']
      else secrets['github.protected_logins'] = value
      const results = await adapter.revokeAccess(
        [revoke('former-member'), revoke('pending@tum-blockchain.com', { externalId: '9' })],
        { secrets: createInMemorySecretProvider(secrets) },
      )
      assert.deepEqual(results.map((r) => r.outcome), ['failed', 'failed'])
      assert.deepEqual(results.map((r) => r.code), ['protected_list_missing', 'protected_list_missing'])
      assert.equal(writes.length, 0, 'no request may be sent without the protected list')
    }
  })

  test('re-checks protected logins at revoke time, case-insensitively, even if the plan missed them', async () => {
    const { fetchFn, writes } = recordingFetch({ 'TBC-Owner': { state: 'active', role: 'member' } })
    const adapter = createGitHubAdapter({ fetchFn })
    const results = await adapter.revokeAccess([revoke('TBC-Owner')], createTestContext())
    assert.equal(results[0].outcome, 'skipped')
    assert.equal(results[0].code, 'protected')
    assert.equal(writes.length, 0)
  })

  test('re-checks the live org role: an admin is never removed, even when the plan said member', async () => {
    const { fetchFn, writes } = recordingFetch({ 'promoted-later': { state: 'active', role: 'admin' } })
    const adapter = createGitHubAdapter({ fetchFn })
    const results = await adapter.revokeAccess(
      [revoke('promoted-later', { currentRole: 'member' })],
      createTestContext(),
    )
    assert.equal(results[0].outcome, 'skipped')
    assert.equal(results[0].code, 'protected')
    assert.equal(writes.length, 0)
  })

  test('the diff also protects logins from the vault list', async () => {
    const fetchFn = async (url) => {
      const parsed = new URL(url)
      if (parsed.pathname.endsWith('/access_tokens')) return tokenResponse()
      if (parsed.pathname.endsWith('/members')) {
        const role = parsed.searchParams.get('role')
        return jsonResponse(role === 'admin' ? [] : [{ id: 1, login: 'tbc-break-glass' }])
      }
      return jsonResponse([])
    }
    const adapter = createGitHubAdapter({ fetchFn })
    const diff = await adapter.dryRunDiff([], createTestContext({ dryRun: true }))
    assert.equal(diff.toRevoke.length, 0)
    assert.ok(diff.protectedSkipped.includes('tbc-break-glass'))
  })

  test('an aborted signal cancels the request on the wire', async () => {
    const seenSignals = []
    const fetchFn = async (url, init = {}) => {
      seenSignals.push(init.signal)
      if (init.signal?.aborted) throw init.signal.reason
      const parsed = new URL(url)
      if (parsed.pathname.endsWith('/access_tokens')) return tokenResponse()
      return new Promise((_, reject) => {
        init.signal?.addEventListener('abort', () => reject(init.signal.reason))
      })
    }
    const adapter = createGitHubAdapter({ fetchFn })
    const controller = new AbortController()
    const pending = adapter.revokeAccess([revoke('slow-user')], {
      ...createTestContext(),
      signal: controller.signal,
    })
    setTimeout(() => controller.abort(new DOMException('timed out', 'TimeoutError')), 10)
    const results = await pending
    assert.equal(results[0].outcome, 'failed')
    assert.ok(seenSignals.length >= 2)
    assert.ok(seenSignals.every((signal) => signal !== undefined), 'every request carries the signal')
  })
})

describe('GitHub owner protection on role changes', () => {
  function recordingFetch(memberships = {}) {
    const writes = []
    const fetchFn = async (url, init = {}) => {
      const parsed = new URL(url)
      if (parsed.pathname.endsWith('/access_tokens')) {
        return jsonResponse(
          { token: 'ghs_update', expires_at: new Date(Date.now() + 3600_000).toISOString() },
          { status: 201 },
        )
      }
      if (init.method === 'GET') {
        const login = decodeURIComponent(parsed.pathname.split('/').pop())
        const membership = memberships[login]
        return membership ? jsonResponse(membership) : jsonResponse({ message: 'Not Found' }, { status: 404 })
      }
      writes.push({ method: init.method, pathname: parsed.pathname })
      return jsonResponse({ state: 'active', role: 'member' })
    }
    return { fetchFn, writes }
  }

  const update = (identifier, currentRole, desiredRole) => ({ action: 'update', identifier, currentRole, desiredRole, reason: 'Role change' })

  test('refuses to demote a live org admin, even when the plan said member', async () => {
    const { fetchFn, writes } = recordingFetch({ 'promoted-later': { state: 'active', role: 'admin' } })
    const adapter = createGitHubAdapter({ fetchFn })
    const [result] = await adapter.grantAccess([update('promoted-later', 'member', 'member')], createTestContext())
    assert.equal(result.outcome, 'skipped')
    assert.equal(result.code, 'protected')
    assert.deepEqual(writes, [])
  })

  test('refuses a role change for a protected login, case-insensitively, without asking GitHub', async () => {
    const { fetchFn, writes } = recordingFetch({ 'TBC-Owner': { state: 'active', role: 'member' } })
    const adapter = createGitHubAdapter({ fetchFn })
    const [result] = await adapter.grantAccess([update('TBC-Owner', 'member', 'admin')], createTestContext())
    assert.equal(result.outcome, 'skipped')
    assert.equal(result.code, 'protected')
    assert.deepEqual(writes, [])
  })

  test('refuses every role change when github.protected_logins is missing, but still sends new invitations', async () => {
    const { fetchFn, writes } = recordingFetch({ 'regular-dev': { state: 'active', role: 'member' } })
    const adapter = createGitHubAdapter({ fetchFn })
    const secrets = { ...DEFAULT_SECRETS }
    delete secrets['github.protected_logins']
    const results = await adapter.grantAccess(
      [update('regular-dev', 'member', 'admin'), { action: 'grant', identifier: 'new-dev', desiredRole: 'member', reason: 'Join' }],
      { secrets: createInMemorySecretProvider(secrets) },
    )
    assert.deepEqual(results.map((r) => [r.outcome, r.code]), [['failed', 'protected_list_missing'], ['applied', undefined]])
    assert.ok(writes.every((write) => !write.pathname.endsWith('/regular-dev')))
  })
})
