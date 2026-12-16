import assert from 'node:assert/strict'
import test, { describe } from 'node:test'
import {
  loadProvisioningModule,
  runAdapterContractTests,
} from './contract.helper.mjs'

const { createInMemorySecretProvider } = loadProvisioningModule('secrets.ts')
const {
  SUPABASE_ADAPTER_ID,
  SUPABASE_DEFAULT_BASE_URL,
  SUPABASE_SECRET_NAMES,
  createSupabaseAdapter,
  supabaseAdapter,
} = loadProvisioningModule('adapters/supabase/index.ts')

function jsonResponse(body, status = 200) {
  return new Response(body === null ? null : JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function createMockSupabaseServer({
  members = [],
  orgSlug = 'tum-blockchain',
  expectedPat = 'sbp_role_account_token',
  baseUrl = SUPABASE_DEFAULT_BASE_URL,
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

    if (headers.authorization !== `Bearer ${expectedPat}`) {
      return jsonResponse({ message: 'Invalid management PAT' }, 401)
    }

    if (typeof onRequest === 'function') {
      const override = await onRequest(record)
      if (override !== undefined) {
        return override
      }
    }

    const prefix = `${baseUrl}/v1/organizations/${encodeURIComponent(orgSlug)}`
    const v2Prefix = `${baseUrl}/v2/organizations/${encodeURIComponent(orgSlug)}`

    if (method === 'GET' && url === `${prefix}/members`) {
      return jsonResponse(members, 200)
    }
    if (method === 'POST' && url === `${v2Prefix}/members/invitations`) {
      return jsonResponse({ data: body.data }, 201)
    }
    if (method === 'PATCH' && url.startsWith(`${v2Prefix}/members/`) && url.endsWith('/roles')) {
      return jsonResponse({ data: body.data }, 200)
    }
    if (method === 'DELETE' && url.startsWith(`${v2Prefix}/members/`)) {
      return new Response(null, { status: 204 })
    }

    return jsonResponse({ message: `Unhandled mock route: ${method} ${url}` }, 404)
  }

  return { fetchFn, calls }
}

function createSupabaseContext({
  pat = 'sbp_role_account_token',
  orgSlug = 'tum-blockchain',
  dryRun = false,
} = {}) {
  const initial = {}
  if (pat !== null) {
    initial[SUPABASE_SECRET_NAMES.managementPat] = pat
  }
  if (orgSlug !== null) {
    initial[SUPABASE_SECRET_NAMES.orgSlug] = orgSlug
  }
  return {
    secrets: createInMemorySecretProvider(initial),
    dryRun,
  }
}

const contractSampleActual = [
  {
    user_id: 'uid-owner',
    email: 'it@tum-blockchain.com',
    role_name: 'Owner',
    mfa_enabled: true,
  },
  {
    user_id: 'uid-dev-1',
    email: 'alice@tum-blockchain.com',
    role_name: 'Developer',
    mfa_enabled: true,
  },
  {
    user_id: 'uid-stale',
    email: 'former@tum-blockchain.com',
    role_name: 'Developer',
    mfa_enabled: false,
  },
]

const contractSampleDesired = [
  {
    memberId: 1,
    email: 'alice@tum-blockchain.com',
    targetRole: 'Administrator',
  },
  {
    memberId: 2,
    email: 'bob@tum-blockchain.com',
    targetRole: 'Developer',
  },
]

let contractServer = null

runAdapterContractTests({
  name: 'Supabase Organization adapter',
  createAdapter: () => {
    contractServer = createMockSupabaseServer({
      members: contractSampleActual,
    })
    return createSupabaseAdapter({ fetchFn: contractServer.fetchFn })
  },
  createContext: ({ dryRun }) => createSupabaseContext({ dryRun }),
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

describe('Supabase Organization adapter — unit tests', () => {
  test('default export has expected id, displayName, mode, identityKey, and requiredSecrets', () => {
    assert.equal(supabaseAdapter.id, SUPABASE_ADAPTER_ID)
    assert.equal(supabaseAdapter.id, 'supabase')
    assert.equal(supabaseAdapter.displayName, 'Supabase Organization')
    assert.equal(supabaseAdapter.mode, 'hybrid')
    assert.equal(supabaseAdapter.identityKey, 'email')
    assert.deepEqual(
      supabaseAdapter.requiredSecrets.map((s) => s.name),
      ['supabase.management_pat', 'supabase.org_slug'],
    )
    assert.equal(supabaseAdapter.requiredSecrets.every((s) => s.required === true), true)
  })

  test('listAccess fetches GET /v1/organizations/{slug}/members and maps records', async () => {
    const customBaseUrl = 'https://api.supabase.example'
    const server = createMockSupabaseServer({
      baseUrl: customBaseUrl,
      orgSlug: 'tbc-org',
      expectedPat: 'sbp_secret_123',
      members: [
        {
          user_id: 'u-owner-1',
          email: 'it@tum-blockchain.com',
          role_name: 'Owner',
          mfa_enabled: true,
        },
        {
          user_id: 'u-dev-2',
          email: 'dev@tum-blockchain.com',
          role_name: 'Developer',
          mfa_enabled: false,
        },
      ],
    })

    const adapter = createSupabaseAdapter({
      fetchFn: server.fetchFn,
      baseUrl: `${customBaseUrl}/`,
    })
    const ctx = createSupabaseContext({
      pat: 'sbp_secret_123',
      orgSlug: 'tbc-org',
    })

    const records = await adapter.listAccess(ctx)

    assert.equal(records.length, 2)
    assert.deepEqual(records[0], {
      externalId: 'u-owner-1',
      email: 'it@tum-blockchain.com',
      role: 'Owner',
      status: 'active',
      raw: {
        user_id: 'u-owner-1',
        email: 'it@tum-blockchain.com',
        role_name: 'Owner',
        mfa_enabled: true,
      },
    })
    assert.equal(records[1].externalId, 'u-dev-2')
    assert.equal(records[1].email, 'dev@tum-blockchain.com')
    assert.equal(records[1].role, 'Developer')
    assert.equal(records[1].status, 'active')

    assert.equal(server.calls.length, 1)
    assert.equal(server.calls[0].method, 'GET')
    assert.equal(
      server.calls[0].url,
      `${customBaseUrl}/v1/organizations/tbc-org/members`,
    )
    assert.equal(server.calls[0].headers.authorization, 'Bearer sbp_secret_123')
  })

  test('dryRunDiff protects Owner role & protectedIdentifiers and gates Owner/Administrator with requiresApproval', async () => {
    const server = createMockSupabaseServer({
      members: [
        {
          user_id: 'u-owner-it',
          email: 'it@tum-blockchain.com',
          role_name: 'Owner',
        },
        {
          user_id: 'u-owner-extra',
          email: 'founder@tum-blockchain.com',
          role_name: 'Owner',
        },
        {
          user_id: 'u-protected-svc',
          email: 'ci-bot@tum-blockchain.com',
          role_name: 'Developer',
        },
        {
          user_id: 'u-dev-upgrade',
          email: 'lead@tum-blockchain.com',
          role_name: 'Developer',
        },
        {
          user_id: 'u-dev-unchanged',
          email: 'same@tum-blockchain.com',
          role_name: 'Developer',
        },
        {
          user_id: 'u-dev-stale',
          email: 'exmember@tum-blockchain.com',
          role_name: 'Developer',
        },
      ],
    })

    const adapter = createSupabaseAdapter({
      fetchFn: server.fetchFn,
      protectedIdentifiers: ['it@tum-blockchain.com', 'ci-bot@tum-blockchain.com'],
    })

    const diff = await adapter.dryRunDiff(
      [
        { memberId: 1, email: 'same@tum-blockchain.com', targetRole: 'Developer' },
        { memberId: 2, email: 'lead@tum-blockchain.com', targetRole: 'Administrator' },
        { memberId: 3, email: 'newdev@tum-blockchain.com', targetRole: 'Developer' },
        { memberId: 4, email: 'newadmin@tum-blockchain.com', targetRole: 'Administrator' },
        { memberId: 5, email: 'newowner@tum-blockchain.com', targetRole: 'Owner' },
      ],
      createSupabaseContext({ dryRun: true }),
    )

    assert.equal(diff.unchangedCount, 1)
    assert.deepEqual(
      diff.protectedSkipped.sort(),
      [
        'ci-bot@tum-blockchain.com',
        'founder@tum-blockchain.com',
        'it@tum-blockchain.com',
      ],
    )

    assert.equal(diff.toRevoke.length, 1)
    assert.equal(diff.toRevoke[0].identifier, 'exmember@tum-blockchain.com')
    assert.equal(diff.toRevoke[0].externalId, 'u-dev-stale')

    const grantByEmail = new Map(diff.toGrant.map((item) => [item.identifier, item]))
    assert.equal(grantByEmail.get('newdev@tum-blockchain.com')?.requiresApproval, undefined)
    assert.equal(grantByEmail.get('newadmin@tum-blockchain.com')?.requiresApproval, true)
    assert.equal(grantByEmail.get('newowner@tum-blockchain.com')?.requiresApproval, true)

    assert.equal(diff.toUpdate.length, 1)
    assert.equal(diff.toUpdate[0].identifier, 'lead@tum-blockchain.com')
    assert.equal(diff.toUpdate[0].externalId, 'u-dev-upgrade')
    assert.equal(diff.toUpdate[0].requiresApproval, true)
  })

  test('grantAccess sends v2 invitations and v2 role updates', async () => {
    const server = createMockSupabaseServer({
      members: [
        {
          user_id: 'u-resolved-from-list',
          email: 'fallback@tum-blockchain.com',
          role_name: 'Developer',
        },
      ],
    })
    const adapter = createSupabaseAdapter({ fetchFn: server.fetchFn })
    const ctx = createSupabaseContext()

    const results = await adapter.grantAccess(
      [
        {
          action: 'grant',
          identifier: 'newdev@tum-blockchain.com',
          desiredRole: 'Developer',
          reason: 'New IT developer',
        },
        {
          action: 'update',
          identifier: 'lead@tum-blockchain.com',
          externalId: 'u-lead-42',
          currentRole: 'Developer',
          desiredRole: 'Administrator',
          reason: 'Promoted to Head of IT',
        },
        {
          action: 'update',
          identifier: 'fallback@tum-blockchain.com',
          currentRole: 'Developer',
          desiredRole: 'Administrator',
          reason: 'Update without externalId triggers listAccess fallback',
        },
      ],
      ctx,
    )

    assert.equal(results.length, 3)
    assert.equal(results.every((r) => r.outcome === 'applied'), true)

    const mutations = server.calls
      .filter((c) => c.method !== 'GET')
      .map(({ method, url, body }) => ({ method, url, body }))
    const orgUrl = `${SUPABASE_DEFAULT_BASE_URL}/v2/organizations/tum-blockchain`
    const roleBody = {
      data: {
        type: 'organization_member_role',
        attributes: { role: 'administrator' },
      },
    }
    assert.deepEqual(mutations, [
      {
        method: 'POST',
        url: `${orgUrl}/members/invitations`,
        body: {
          data: [
            {
              type: 'organization_invitation',
              attributes: {
                email: 'newdev@tum-blockchain.com',
                role: 'developer',
              },
            },
          ],
        },
      },
      { method: 'PATCH', url: `${orgUrl}/members/u-lead-42/roles`, body: roleBody },
      {
        method: 'PATCH',
        url: `${orgUrl}/members/u-resolved-from-list/roles`,
        body: roleBody,
      },
    ])
  })

  test('plan-gated invites and role changes (HTTP 402) become manual tasks for Head of IT', async () => {
    const server = createMockSupabaseServer({
      onRequest: ({ method }) =>
        method === 'GET'
          ? undefined
          : jsonResponse(
              { error: { code: 'payment_required', message: 'Requires the Team plan' } },
              402,
            ),
    })
    const adapter = createSupabaseAdapter({ fetchFn: server.fetchFn })

    const [invite, update] = await adapter.grantAccess(
      [
        {
          action: 'grant',
          identifier: 'newdev@tum-blockchain.com',
          desiredRole: 'Developer',
          reason: 'New IT developer',
        },
        {
          action: 'update',
          identifier: 'lead@tum-blockchain.com',
          externalId: 'u-lead-42',
          currentRole: 'Developer',
          desiredRole: 'Administrator',
          reason: 'Promoted',
        },
      ],
      createSupabaseContext(),
    )

    for (const result of [invite, update]) {
      assert.equal(result.outcome, 'queued_manual')
      assert.match(result.details, /Head of IT/)
      assert.ok(
        result.details.includes(
          'https://supabase.com/dashboard/org/tum-blockchain/team',
        ),
      )
    }
    assert.match(invite.details, /Invite newdev@tum-blockchain\.com.*"Developer"/)
    assert.match(
      update.details,
      /Change lead@tum-blockchain\.com from "Developer" to "Administrator"/,
    )
  })

  test('a removal rejected with HTTP 402 becomes a manual task, other errors stay failed', async () => {
    const server = createMockSupabaseServer({
      onRequest: ({ method, url }) => {
        if (method !== 'DELETE') return undefined
        return url.endsWith('/u-gated')
          ? jsonResponse({ error: { message: 'Requires the Team plan' } }, 402)
          : jsonResponse({ error: { message: 'Forbidden action' } }, 403)
      },
    })
    const adapter = createSupabaseAdapter({ fetchFn: server.fetchFn })

    const [gated, forbidden] = await adapter.revokeAccess(
      [
        {
          action: 'revoke',
          identifier: 'gated@tum-blockchain.com',
          externalId: 'u-gated',
          currentRole: 'Developer',
          reason: 'Offboarded',
        },
        {
          action: 'revoke',
          identifier: 'forbidden@tum-blockchain.com',
          externalId: 'u-forbidden',
          currentRole: 'Developer',
          reason: 'PAT lacks write scope',
        },
      ],
      createSupabaseContext(),
    )

    assert.equal(gated.outcome, 'queued_manual')
    assert.match(gated.details, /Remove gated@tum-blockchain\.com/)
    assert.equal(forbidden.outcome, 'failed')
    assert.match(forbidden.details, /403: Forbidden action/)
  })

  test('grantAccess handles per-item errors cleanly without aborting remaining items', async () => {
    const server = createMockSupabaseServer({
      onRequest: ({ method, url, body }) => {
        if (
          method === 'POST' &&
          url.endsWith('/invitations') &&
          body?.data?.[0]?.attributes?.email === 'fail@tum-blockchain.com'
        ) {
          return jsonResponse({ message: 'Invitation already pending' }, 409)
        }
        return undefined
      },
    })
    const adapter = createSupabaseAdapter({ fetchFn: server.fetchFn })

    const results = await adapter.grantAccess(
      [
        {
          action: 'grant',
          identifier: 'unknownrole@tum-blockchain.com',
          desiredRole: 'NonExistentRole',
          reason: 'Bad role',
        },
        {
          action: 'grant',
          identifier: 'fail@tum-blockchain.com',
          desiredRole: 'Developer',
          reason: 'API 409 conflict',
        },
        {
          action: 'grant',
          identifier: 'ok@tum-blockchain.com',
          desiredRole: 'Developer',
          reason: 'Should still succeed',
        },
      ],
      createSupabaseContext(),
    )

    assert.equal(results.length, 3)
    assert.equal(results[0].outcome, 'failed')
    assert.match(results[0].details ?? '', /Unknown Supabase organization role/i)

    assert.equal(results[1].outcome, 'failed')
    assert.match(results[1].details ?? '', /409/)
    assert.match(results[1].details ?? '', /Invitation already pending/)

    assert.equal(results[2].outcome, 'applied')
  })

  test('revokeAccess deletes via /v2/organizations/{slug}/members/{userId}, resolves fallback IDs, and guards Owners', async () => {
    const server = createMockSupabaseServer({
      members: [
        {
          user_id: 'u-fallback-99',
          email: 'fallback-remove@tum-blockchain.com',
          role_name: 'Developer',
        },
        {
          user_id: 'u-hidden-owner',
          email: 'secret-owner@tum-blockchain.com',
          role_name: 'Owner',
        },
      ],
      onRequest: ({ method, url }) => {
        if (method === 'DELETE' && url.endsWith('/members/u-boom')) {
          return jsonResponse({ message: 'Rate limited' }, 429)
        }
        return undefined
      },
    })
    const adapter = createSupabaseAdapter({ fetchFn: server.fetchFn })

    const results = await adapter.revokeAccess(
      [
        {
          action: 'revoke',
          identifier: 'direct@tum-blockchain.com',
          externalId: 'u-direct-1',
          currentRole: 'Developer',
          reason: 'Offboarded',
        },
        {
          action: 'revoke',
          identifier: 'fallback-remove@tum-blockchain.com',
          currentRole: 'Developer',
          reason: 'No externalId supplied',
        },
        {
          action: 'revoke',
          identifier: 'it@tum-blockchain.com',
          externalId: 'u-it-owner',
          currentRole: 'Owner',
          reason: 'Must never delete Owner',
        },
        {
          action: 'revoke',
          identifier: 'secret-owner@tum-blockchain.com',
          reason: 'Resolved as Owner via listAccess',
        },
        {
          action: 'revoke',
          identifier: 'rate-limited@tum-blockchain.com',
          externalId: 'u-boom',
          currentRole: 'Developer',
          reason: 'API 429 error',
        },
      ],
      createSupabaseContext(),
    )

    assert.equal(results.length, 5)
    assert.equal(results[0].outcome, 'applied')
    assert.equal(results[1].outcome, 'applied')
    assert.equal(results[2].outcome, 'skipped')
    assert.equal(results[3].outcome, 'skipped')
    assert.equal(results[4].outcome, 'failed')
    assert.match(results[4].details ?? '', /429/)

    const deleteUrls = server.calls
      .filter((c) => c.method === 'DELETE')
      .map((c) => c.url)
    assert.deepEqual(deleteUrls, [
      `${SUPABASE_DEFAULT_BASE_URL}/v2/organizations/tum-blockchain/members/u-direct-1`,
      `${SUPABASE_DEFAULT_BASE_URL}/v2/organizations/tum-blockchain/members/u-fallback-99`,
      `${SUPABASE_DEFAULT_BASE_URL}/v2/organizations/tum-blockchain/members/u-boom`,
    ])
  })

  test('grantAccess and revokeAccess honor ctx.dryRun without making external mutations', async () => {
    const server = createMockSupabaseServer()
    const adapter = createSupabaseAdapter({ fetchFn: server.fetchFn })
    const dryCtx = createSupabaseContext({ dryRun: true })

    const grantResults = await adapter.grantAccess(
      [
        {
          action: 'grant',
          identifier: 'a@tum-blockchain.com',
          desiredRole: 'Developer',
          reason: 'Dry run test',
        },
      ],
      dryCtx,
    )
    const revokeResults = await adapter.revokeAccess(
      [
        {
          action: 'revoke',
          identifier: 'b@tum-blockchain.com',
          externalId: 'u-b',
          currentRole: 'Developer',
          reason: 'Dry run test',
        },
      ],
      dryCtx,
    )

    assert.equal(grantResults[0].outcome, 'skipped')
    assert.equal(revokeResults[0].outcome, 'skipped')
    assert.equal(server.calls.length, 0)
  })

  test('healthCheck reports ok on valid credentials and ok:false on error without leaking PAT', async () => {
    const okServer = createMockSupabaseServer({
      members: contractSampleActual,
    })
    const okAdapter = createSupabaseAdapter({ fetchFn: okServer.fetchFn })
    const okRes = await okAdapter.healthCheck(createSupabaseContext())
    assert.equal(okRes.ok, true)
    assert.match(okRes.details ?? '', /3 members/)

    const failServer = createMockSupabaseServer({
      expectedPat: 'different_pat',
    })
    const failAdapter = createSupabaseAdapter({ fetchFn: failServer.fetchFn })
    const failRes = await failAdapter.healthCheck(
      createSupabaseContext({ pat: 'sbp_super_secret_pat' }),
    )
    assert.equal(failRes.ok, false)
    assert.match(failRes.details ?? '', /401/)
    assert.equal((failRes.details ?? '').includes('sbp_super_secret_pat'), false)

    const missingSecretRes = await okAdapter.healthCheck(
      createSupabaseContext({ pat: null }),
    )
    assert.equal(missingSecretRes.ok, false)
    assert.match(missingSecretRes.details ?? '', /supabase\.management_pat/)
  })
})

describe('Supabase revoke idempotency and cancellation (Step 4)', () => {
  test('a member missing from the org, or already deleted (404), is skipped as absent', async () => {
    const server = createMockSupabaseServer({
      members: [{ user_id: 'u-gone', email: 'gone@tum-blockchain.com', role_name: 'Developer' }],
      onRequest: ({ method, url }) =>
        method === 'DELETE' && url.endsWith('/members/u-gone')
          ? jsonResponse({ message: 'Member not found' }, 404)
          : undefined,
    })
    const adapter = createSupabaseAdapter({ fetchFn: server.fetchFn })
    const results = await adapter.revokeAccess(
      [
        { action: 'revoke', identifier: 'never-joined@tum-blockchain.com', currentRole: 'Developer', reason: 'Offboard' },
        { action: 'revoke', identifier: 'gone@tum-blockchain.com', currentRole: 'Developer', reason: 'Offboard' },
      ],
      createSupabaseContext(),
    )
    assert.deepEqual(results.map((r) => r.outcome), ['skipped', 'skipped'])
    assert.deepEqual(results.map((r) => r.code), ['absent', 'absent'])
  })

  test('passes the abort signal to the member lookup and the DELETE', async () => {
    const server = createMockSupabaseServer({
      members: [{ user_id: 'u-1', email: 'leaver@tum-blockchain.com', role_name: 'Developer' }],
    })
    const signals = []
    const fetchFn = (url, init = {}) => {
      signals.push(init.signal)
      return server.fetchFn(url, init)
    }
    const adapter = createSupabaseAdapter({ fetchFn })
    const controller = new AbortController()
    const [result] = await adapter.revokeAccess(
      [{ action: 'revoke', identifier: 'leaver@tum-blockchain.com', currentRole: 'Developer', reason: 'Offboard' }],
      { ...createSupabaseContext(), signal: controller.signal },
    )
    assert.equal(result.outcome, 'applied')
    assert.equal(signals.length, 2)
    assert.ok(signals.every((signal) => signal === controller.signal))
  })
})

describe('Supabase owner protection on role changes', () => {
  const update = (identifier, extra = {}) => ({
    action: 'update',
    identifier,
    currentRole: 'Developer',
    desiredRole: 'Administrator',
    reason: 'Role change',
    ...extra,
  })
  const patches = (server) => server.calls.filter((call) => call.method === 'PATCH')

  test('refuses to change the role of a live Owner, even when the plan said Developer', async () => {
    const server = createMockSupabaseServer({
      members: [{ user_id: 'u-owner', email: 'owner@tum-blockchain.com', role_name: 'Owner' }],
    })
    const adapter = createSupabaseAdapter({ fetchFn: server.fetchFn })
    const [result] = await adapter.grantAccess([update('owner@tum-blockchain.com', { externalId: 'u-owner' })], createSupabaseContext())
    assert.equal(result.outcome, 'skipped')
    assert.equal(result.code, 'protected')
    assert.deepEqual(patches(server), [])
  })

  test('refuses a role change for a protected address or a planned Owner role', async () => {
    const server = createMockSupabaseServer({ members: [] })
    const adapter = createSupabaseAdapter({ fetchFn: server.fetchFn })
    const results = await adapter.grantAccess(
      [
        update('IT@tum-blockchain.com', { externalId: 'u-it' }),
        update('stale@tum-blockchain.com', { externalId: 'u-stale', currentRole: 'Owner', desiredRole: 'Developer' }),
      ],
      createSupabaseContext(),
    )
    assert.deepEqual(results.map((r) => [r.outcome, r.code]), [['skipped', 'protected'], ['skipped', 'protected']])
    assert.deepEqual(patches(server), [])
  })
})
