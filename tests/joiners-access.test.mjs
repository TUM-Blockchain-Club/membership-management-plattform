import assert from 'node:assert/strict'
import test from 'node:test'

import { loadProvisioningModule } from './access-provisioning/contract.helper.mjs'
import { load } from './helpers/load-ts-module.mjs'

const policyMod = load('lib/server/access-provisioning/policy.ts')
const rulesStoreMod = load('lib/server/access-provisioning/rulesStore.ts', {
  './policy': policyMod,
})
const googleWorkspaceMod = loadProvisioningModule(
  'adapters/google-workspace/index.ts',
)
const tallyMod = loadProvisioningModule('adapters/tally/index.ts')
const secretsMod = loadProvisioningModule('secrets.ts')

const { createInMemorySecretProvider } = secretsMod
const { createTallyAdapter } = tallyMod

const accessMod = loadProvisioningModule('lib/server/joiners/access.ts')

const { planJoinerAccess, grantJoinerAccess } = accessMod

const accessViaLoadHelper = load('lib/server/joiners/access.ts', {
  '../access-provisioning/policy': policyMod,
  '../access-provisioning/rulesStore': rulesStoreMod,
  '../access-provisioning/adapters/google-workspace': googleWorkspaceMod,
})

function makeRule(
  platform_id,
  subject_type,
  subject_value,
  target_role,
  metadata = {},
  overrides = {},
) {
  return {
    id: `rule-${platform_id}-${subject_type}-${subject_value}`,
    platform_id,
    subject_type,
    subject_value,
    target_role,
    metadata,
    enabled: true,
    version: 1,
    ...overrides,
  }
}

function buildSeededState(extraRules = [], extraGrants = []) {
  return {
    rules: [
      makeRule('github', 'default', '*', null, { basePermission: 'none' }),
      makeRule('vercel', 'default', '*', null, {
        backedBy: 'vaultwarden',
        collection: 'vercel',
      }),
      makeRule('vaultwarden', 'default', '*', null, {}),
      makeRule('supabase', 'default', '*', null, {}),
      makeRule('strapi', 'default', '*', null, { accessScope: 'all_content' }),
      makeRule('mailgun', 'default', '*', null, {}),
      makeRule('plausible', 'default', '*', null, {}),
      makeRule('google-workspace', 'default', '*', 'MEMBER', {
        groups: ['members@tum-blockchain.com'],
        preserveUserAccounts: true,
      }),
      makeRule('google-workspace', 'department', 'Research', 'MEMBER', {
        groups: ['research@tum-blockchain.com'],
        allowAdvisors: true,
        preserveUserAccounts: true,
      }),
      makeRule('google-workspace', 'department', 'IT & Development', 'MEMBER', {
        groups: ['it@tum-blockchain.com'],
        allowAdvisors: true,
        preserveUserAccounts: true,
      }),
      makeRule('notion', 'default', '*', 'teamspace_member', {
        allowAdvisors: true,
      }),
      makeRule('tally', 'default', '*', 'member', { allowAdvisors: true }),
      makeRule('whatsapp', 'default', '*', null, {}),
      makeRule('ghost', 'default', '*', null, {}),
      ...extraRules,
    ],
    grants: [...extraGrants],
  }
}

function makeResearchMember(overrides = {}) {
  return {
    id: 101,
    'TBC Email': 'ada.example@tum-blockchain.com',
    'University Email': 'ada.example@tum.de',
    Status: 'Active',
    Role: 'Core Member',
    Department: 'Research',
    ...overrides,
  }
}

function jsonResponse(body, { status = 200 } = {}) {
  return new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function createNoopAdapter(id) {
  return {
    id,
    displayName: id,
    mode: 'automated',
    identityKey: 'email',
    requiredSecrets: [],
    capabilities: {
      canList: true,
      canGrant: true,
      canRevoke: true,
      canUpdateRole: true,
      supportsDryRun: true,
    },
    async listAccess() {
      return []
    },
    async dryRunDiff(desired) {
      return {
        adapterId: id,
        generatedAt: new Date().toISOString(),
        toGrant: desired.map((d) => ({
          action: 'grant',
          memberId: d.memberId,
          identifier: d.email,
          desiredRole: d.targetRole,
          reason: `Grant ${d.targetRole} access`,
        })),
        toRevoke: [],
        toUpdate: [],
        manualTasks: [],
        unchangedCount: 0,
        unmappedIdentities: [],
        protectedSkipped: [],
      }
    },
    async grantAccess(items) {
      return items.map((item) => ({
        adapterId: id,
        action: item.action,
        identifier: item.identifier,
        outcome: 'applied',
      }))
    },
    async revokeAccess() {
      throw new Error(`revokeAccess must NEVER be called on ${id}`)
    },
  }
}

test('planJoinerAccess plans Research Core Member groups, Tally, and Notion with University Email', () => {
  const member = makeResearchMember()
  const state = buildSeededState()

  const connectedPlan = planJoinerAccess(member, state, { tallyConnected: true })
  assert.deepEqual(connectedPlan.googleGroups, [
    'members@tum-blockchain.com',
    'research@tum-blockchain.com',
  ])
  assert.equal(connectedPlan.tally, true)
  assert.deepEqual(
    connectedPlan.manualTasks.map((t) => ({
      platform: t.platform,
      target: t.target,
    })),
    [{ platform: 'notion', target: 'ada.example@tum.de' }],
  )

  const disconnectedPlan = planJoinerAccess(member, state, {
    tallyConnected: false,
  })
  assert.deepEqual(disconnectedPlan.googleGroups, [
    'members@tum-blockchain.com',
    'research@tum-blockchain.com',
  ])
  assert.equal(disconnectedPlan.tally, false)
  assert.deepEqual(
    disconnectedPlan.manualTasks.map((t) => ({
      platform: t.platform,
      target: t.target,
    })),
    [
      { platform: 'tally', target: 'ada.example@tum-blockchain.com' },
      { platform: 'notion', target: 'ada.example@tum.de' },
    ],
  )

  const missingGroupPlan = planJoinerAccess(member, state, {
    tallyConnected: true,
    missingGoogleGroups: new Set(['research@tum-blockchain.com']),
  })
  assert.deepEqual(missingGroupPlan.googleGroups, [
    'members@tum-blockchain.com',
  ])
  assert.equal(missingGroupPlan.tally, true)
  assert.deepEqual(
    missingGroupPlan.manualTasks.map((t) => ({
      platform: t.platform,
      target: t.target,
    })),
    [
      { platform: 'google-workspace', target: 'research@tum-blockchain.com' },
      { platform: 'notion', target: 'ada.example@tum.de' },
    ],
  )
})

test('planJoinerAccess routes other entitled platforms to manualTasks and returns empty for inactive members', () => {
  const state = buildSeededState([], [
    {
      id: 'grant-gh-1',
      member_id: 101,
      platform_id: 'github',
      role: 'member',
      metadata: { teams: ['members'] },
      active: true,
      expires_at: null,
    },
  ])

  const activePlan = planJoinerAccess(makeResearchMember(), state)
  assert.ok(
    activePlan.manualTasks.some(
      (t) =>
        t.platform === 'github' &&
        t.target === 'ada.example@tum-blockchain.com',
    ),
  )

  const inactivePlan = planJoinerAccess(
    makeResearchMember({ Status: 'Left' }),
    state,
  )
  assert.deepEqual(inactivePlan, {
    googleGroups: [],
    tally: false,
    manualTasks: [],
  })
})

test('grantJoinerAccess checks each group including research@, queues missing groups manually, and still adds members@', async () => {
  const member = makeResearchMember()
  const state = buildSeededState()
  const secrets = createInMemorySecretProvider({})
  const checkedGroups = []
  const grantedGoogleItems = []
  let googleRevokeCalls = 0
  let tallyRevokeCalls = 0

  const googleAdapter = {
    ...createNoopAdapter('google-workspace'),
    async grantAccess(items) {
      grantedGoogleItems.push(...items)
      return items.map((item) => ({
        adapterId: 'google-workspace',
        action: item.action,
        identifier: item.identifier,
        outcome: 'applied',
      }))
    },
    async revokeAccess() {
      googleRevokeCalls += 1
      return []
    },
  }

  const tallyAdapter = {
    ...createNoopAdapter('tally'),
    async revokeAccess() {
      tallyRevokeCalls += 1
      return []
    },
  }

  const result = await grantJoinerAccess({
    member,
    state,
    secrets,
    googleAdapter,
    tallyAdapter,
    groupExists: async (groupEmail) => {
      checkedGroups.push(groupEmail)
      return groupEmail !== 'research@tum-blockchain.com'
    },
  })

  assert.deepEqual(checkedGroups, [
    'members@tum-blockchain.com',
    'research@tum-blockchain.com',
  ])
  assert.deepEqual(
    grantedGoogleItems.map((i) => i.identifier),
    ['ada.example@tum-blockchain.com|members@tum-blockchain.com'],
  )
  assert.equal(result.status, 'done')
  assert.deepEqual(result.googleGroupsAdded, ['members@tum-blockchain.com'])
  assert.equal(result.tallyInvited, false)
  assert.deepEqual(result.errors, [])
  assert.ok(
    result.manualTasks.some(
      (t) =>
        t.platform === 'google-workspace' &&
        t.target === 'research@tum-blockchain.com',
    ),
  )
  assert.ok(
    result.manualTasks.some(
      (t) => t.platform === 'tally' && t.target === 'ada.example@tum-blockchain.com',
    ),
  )
  assert.ok(
    result.manualTasks.some(
      (t) => t.platform === 'notion' && t.target === 'ada.example@tum.de',
    ),
  )
  assert.equal(googleRevokeCalls, 0)
  assert.equal(tallyRevokeCalls, 0)
})

test('grantJoinerAccess retries transient 404/400 user-not-found errors on Google group add and succeeds on attempt 2', async () => {
  const member = makeResearchMember()
  const state = buildSeededState()
  const secrets = createInMemorySecretProvider({})
  const sleepCalls = []
  let googleAttempt = 0
  let googleRevokeCalls = 0

  const googleAdapter = {
    ...createNoopAdapter('google-workspace'),
    async grantAccess(items) {
      googleAttempt += 1
      if (googleAttempt === 1) {
        return items.map((item, idx) =>
          idx === 0
            ? {
                adapterId: 'google-workspace',
                action: item.action,
                identifier: item.identifier,
                outcome: 'applied',
              }
            : {
                adapterId: 'google-workspace',
                action: item.action,
                identifier: item.identifier,
                outcome: 'failed',
                details: 'Google Workspace API POST failed with HTTP 404: Resource Not Found: userKey',
              },
        )
      }
      return items.map((item) => ({
        adapterId: 'google-workspace',
        action: item.action,
        identifier: item.identifier,
        outcome: 'applied',
      }))
    },
    async revokeAccess() {
      googleRevokeCalls += 1
      return []
    },
  }

  const result = await grantJoinerAccess({
    member,
    state,
    secrets,
    googleAdapter,
    tallyAdapter: createNoopAdapter('tally'),
    groupExists: async () => true,
    sleep: async (ms) => {
      sleepCalls.push(ms)
    },
    retryDelaysMs: [0, 0],
  })

  assert.equal(googleAttempt, 2)
  assert.deepEqual(sleepCalls, [0])
  assert.equal(result.status, 'done')
  assert.deepEqual(result.googleGroupsAdded, [
    'members@tum-blockchain.com',
    'research@tum-blockchain.com',
  ])
  assert.deepEqual(result.errors, [])
  assert.equal(googleRevokeCalls, 0)
})

test('grantJoinerAccess retries thrown 400 invalid user errors and records partial status when retries are exhausted or non-transient', async () => {
  const member = makeResearchMember()
  const state = buildSeededState()
  const secrets = createInMemorySecretProvider({})

  let thrownAttempts = 0
  const retryableThrowAdapter = {
    ...createNoopAdapter('google-workspace'),
    async grantAccess(items) {
      thrownAttempts += 1
      if (thrownAttempts === 1) {
        const err = new Error('HTTP 400: Invalid Input: memberKey not found')
        err.status = 400
        throw err
      }
      return items.map((item) => ({
        adapterId: 'google-workspace',
        action: item.action,
        identifier: item.identifier,
        outcome: 'applied',
      }))
    },
  }

  const recovered = await grantJoinerAccess({
    member,
    state,
    secrets,
    googleAdapter: retryableThrowAdapter,
    tallyAdapter: createNoopAdapter('tally'),
    groupExists: async () => true,
    retryDelaysMs: [0, 0],
  })
  assert.equal(thrownAttempts, 2)
  assert.equal(recovered.status, 'done')
  assert.deepEqual(recovered.googleGroupsAdded, [
    'members@tum-blockchain.com',
    'research@tum-blockchain.com',
  ])

  let nonTransientAttempts = 0
  const sleepCalls = []
  const permissionDeniedAdapter = {
    ...createNoopAdapter('google-workspace'),
    async grantAccess(items) {
      nonTransientAttempts += 1
      return items.map((item) => ({
        adapterId: 'google-workspace',
        action: item.action,
        identifier: item.identifier,
        outcome: 'failed',
        details: 'HTTP 403: Insufficient permissions',
      }))
    },
  }

  const failed = await grantJoinerAccess({
    member,
    state,
    secrets,
    googleAdapter: permissionDeniedAdapter,
    tallyAdapter: createNoopAdapter('tally'),
    groupExists: async () => true,
    sleep: async (ms) => {
      sleepCalls.push(ms)
    },
    retryDelaysMs: [0, 0],
  })
  assert.equal(nonTransientAttempts, 1)
  assert.deepEqual(sleepCalls, [])
  assert.equal(failed.status, 'partial')
  assert.equal(failed.googleGroupsAdded.length, 0)
  assert.equal(failed.errors.length, 2)
})

test('grantJoinerAccess invites joiner to all Tally workspaces when tally.api_key is set and never calls revokeAccess', async () => {
  const member = makeResearchMember()
  const state = buildSeededState()
  const secrets = createInMemorySecretProvider({
    'tally.api_key': 'tly-test-key',
  })

  const tallyRequests = []
  const realTallyAdapter = createTallyAdapter({
    fetchFn: async (url, init = {}) => {
      tallyRequests.push({
        method: init.method ?? 'GET',
        url,
        body: init.body ? JSON.parse(init.body) : undefined,
      })

      if (url.endsWith('/users/me')) {
        return jsonResponse({ id: 'u-admin', organizationId: 'org-1' })
      }
      if (url.endsWith('/organizations/org-1/users')) {
        return jsonResponse([
          { id: 'u-1', email: 'other.member@tum-blockchain.com', isDeleted: false },
          { id: 'u-admin', email: 'it@tum-blockchain.com', isDeleted: false },
        ])
      }
      if (url.endsWith('/organizations/org-1/invites')) {
        if ((init.method ?? 'GET') === 'GET') {
          return jsonResponse([
            { id: 'inv-1', email: 'pending.other@tum-blockchain.com' },
          ])
        }
        return jsonResponse({ ok: true }, { status: 201 })
      }
      if (url.includes('/workspaces?page=1')) {
        return jsonResponse({
          items: [
            { id: 'ws-alpha', name: 'Alpha' },
            { id: 'ws-beta', name: 'Beta' },
          ],
          hasMore: false,
        })
      }
      throw new Error(`Unexpected Tally request: ${init.method ?? 'GET'} ${url}`)
    },
  })

  let tallyRevokeCalls = 0
  const spiedTallyAdapter = {
    ...realTallyAdapter,
    async revokeAccess(items, ctx) {
      tallyRevokeCalls += 1
      return realTallyAdapter.revokeAccess(items, ctx)
    },
  }

  const result = await grantJoinerAccess({
    member,
    state,
    secrets,
    googleAdapter: createNoopAdapter('google-workspace'),
    tallyAdapter: spiedTallyAdapter,
    groupExists: async () => true,
  })

  assert.equal(result.status, 'done')
  assert.equal(result.tallyInvited, true)
  assert.deepEqual(result.errors, [])
  assert.equal(tallyRevokeCalls, 0)

  const invitePost = tallyRequests.find(
    (r) => r.method === 'POST' && r.url.endsWith('/organizations/org-1/invites'),
  )
  assert.ok(invitePost, 'Expected POST invite to Tally')
  assert.deepEqual(invitePost.body, {
    workspaceIds: ['ws-alpha', 'ws-beta'],
    emails: 'ada.example@tum-blockchain.com',
  })
  const deleteCalls = tallyRequests.filter((r) => r.method === 'DELETE')
  assert.equal(deleteCalls.length, 0)
})

test('grantJoinerAccess skips Tally invite when already in listAccess or on HTTP 409', async () => {
  const member = makeResearchMember()
  const state = buildSeededState()
  const secrets = createInMemorySecretProvider({
    'tally.api_key': 'tly-test-key',
  })

  // Case 1: already present in listAccess
  let postCalled = false
  const alreadyPresentAdapter = createTallyAdapter({
    fetchFn: async (url, init = {}) => {
      if (url.endsWith('/users/me')) {
        return jsonResponse({ id: 'u-admin', organizationId: 'org-1' })
      }
      if (url.endsWith('/organizations/org-1/users')) {
        return jsonResponse([
          { id: 'u-101', email: 'ada.example@tum-blockchain.com', isDeleted: false },
        ])
      }
      if (url.endsWith('/organizations/org-1/invites')) {
        if ((init.method ?? 'GET') === 'POST') postCalled = true
        return jsonResponse([])
      }
      throw new Error(`Unexpected Tally request: ${url}`)
    },
  })

  const alreadyResult = await grantJoinerAccess({
    member,
    state,
    secrets,
    googleAdapter: createNoopAdapter('google-workspace'),
    tallyAdapter: alreadyPresentAdapter,
    groupExists: async () => true,
  })
  assert.equal(postCalled, false)
  assert.equal(alreadyResult.status, 'done')
  assert.equal(alreadyResult.tallyInvited, false)
  assert.deepEqual(alreadyResult.errors, [])

  // Case 2: HTTP 409 on POST /invites
  const conflictAdapter = createTallyAdapter({
    fetchFn: async (url, init = {}) => {
      if (url.endsWith('/users/me')) {
        return jsonResponse({ id: 'u-admin', organizationId: 'org-1' })
      }
      if (url.endsWith('/organizations/org-1/users')) {
        return jsonResponse([])
      }
      if (url.endsWith('/organizations/org-1/invites')) {
        if ((init.method ?? 'GET') === 'POST') {
          return jsonResponse({ message: 'Already invited' }, { status: 409 })
        }
        return jsonResponse([])
      }
      if (url.includes('/workspaces?page=1')) {
        return jsonResponse({ items: [{ id: 'ws-1' }], hasMore: false })
      }
      throw new Error(`Unexpected Tally request: ${url}`)
    },
  })

  const conflictResult = await grantJoinerAccess({
    member,
    state,
    secrets,
    googleAdapter: createNoopAdapter('google-workspace'),
    tallyAdapter: conflictAdapter,
    groupExists: async () => true,
  })
  assert.equal(conflictResult.status, 'done')
  assert.equal(conflictResult.tallyInvited, false)
  assert.deepEqual(conflictResult.errors, [])
})

test('grantJoinerAccess sends items marked requiresApproval: true to manualTasks without calling grantAccess', async () => {
  const member = makeResearchMember()
  const state = buildSeededState([
    makeRule('google-workspace', 'department', 'Research', 'MEMBER', {
      groups: ['research@tum-blockchain.com'],
      requiresApproval: true,
    }),
  ])
  const secrets = createInMemorySecretProvider({
    'tally.api_key': 'tly-test-key',
  })

  let googleGrantCalls = 0
  let tallyGrantCalls = 0
  let googleRevokeCalls = 0
  let tallyRevokeCalls = 0

  const googleAdapter = {
    ...createNoopAdapter('google-workspace'),
    async grantAccess() {
      googleGrantCalls += 1
      return []
    },
    async revokeAccess() {
      googleRevokeCalls += 1
      return []
    },
  }

  const tallyAdapter = {
    ...createNoopAdapter('tally'),
    async dryRunDiff(desired) {
      return {
        adapterId: 'tally',
        generatedAt: new Date().toISOString(),
        toGrant: desired.map((d) => ({
          action: 'grant',
          memberId: d.memberId,
          identifier: d.email,
          desiredRole: d.targetRole,
          reason: 'Admin approval required for Tally',
          requiresApproval: true,
        })),
        toRevoke: [
          {
            action: 'revoke',
            identifier: 'someone.else@tum-blockchain.com',
            currentRole: 'member',
            reason: 'Other member in Tally',
          },
        ],
        toUpdate: [],
        manualTasks: [],
        unchangedCount: 0,
        unmappedIdentities: [],
        protectedSkipped: [],
      }
    },
    async grantAccess() {
      tallyGrantCalls += 1
      return []
    },
    async revokeAccess() {
      tallyRevokeCalls += 1
      return []
    },
  }

  const result = await grantJoinerAccess({
    member,
    state,
    secrets,
    googleAdapter,
    tallyAdapter,
    groupExists: async () => true,
  })

  assert.equal(googleGrantCalls, 0)
  assert.equal(tallyGrantCalls, 0)
  assert.equal(googleRevokeCalls, 0)
  assert.equal(tallyRevokeCalls, 0)
  assert.equal(result.status, 'done')
  assert.deepEqual(result.googleGroupsAdded, [])
  assert.equal(result.tallyInvited, false)
  assert.ok(
    result.manualTasks.some(
      (t) =>
        t.platform === 'google-workspace' &&
        t.target === 'members@tum-blockchain.com',
    ),
  )
  assert.ok(
    result.manualTasks.some(
      (t) =>
        t.platform === 'google-workspace' &&
        t.target === 'research@tum-blockchain.com',
    ),
  )
  assert.ok(
    result.manualTasks.some(
      (t) =>
        t.platform === 'tally' && t.target === 'ada.example@tum-blockchain.com',
    ),
  )
})

test('lib/server/joiners/access.ts loads cleanly via tests/helpers/load-ts-module.mjs without server-only', async () => {
  const member = makeResearchMember()
  const state = buildSeededState()
  const plan = accessViaLoadHelper.planJoinerAccess(member, state)
  assert.deepEqual([...plan.googleGroups], [
    'members@tum-blockchain.com',
    'research@tum-blockchain.com',
  ])
  assert.equal(plan.tally, true)
  assert.equal(plan.manualTasks.length, 1)
  assert.equal(plan.manualTasks[0].platform, 'notion')

  const result = await accessViaLoadHelper.grantJoinerAccess({
    member,
    state,
    secrets: createInMemorySecretProvider({}),
    googleAdapter: createNoopAdapter('google-workspace'),
    tallyAdapter: createNoopAdapter('tally'),
    groupExists: async () => true,
    retryDelaysMs: [0, 0],
  })
  assert.equal(result.status, 'done')
  assert.deepEqual([...result.googleGroupsAdded], [
    'members@tum-blockchain.com',
    'research@tum-blockchain.com',
  ])
})

