// Step 4 write path, with mock adapters only. No test here reaches a real platform.
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import test, { describe } from 'node:test'

import { REPO_ROOT, loadProvisioningModule } from './contract.helper.mjs'

const {
  MAX_ACTIONS_PER_RUN,
  STUCK_RUN_AFTER_MS,
  WRITES_ENABLED_ENV,
  WRITE_PLATFORMS_ENV,
  createProvisioningOrchestrator,
  writeBlockFor,
} = loadProvisioningModule('orchestrator.ts')
const { createMemoryRunStore } = loadProvisioningModule('runStore.ts')
const { computeAccessDiff } = loadProvisioningModule('diff.ts')
const { createInMemorySecretProvider } = loadProvisioningModule('secrets.ts')

const plain = (value) => JSON.parse(JSON.stringify(value))
const ON = (...platforms) => ({ [WRITES_ENABLED_ENV]: 'true', [WRITE_PLATFORMS_ENV]: platforms.join(',') })

const MANAGER = 900
const member = (id, extra = {}) => ({
  id,
  Name: `Member ${id}`,
  'TBC Email': `m${id}@tum-blockchain.com`,
  'University Email': `m${id}@tum.de`,
  GitHub: `m${id}-gh`,
  Status: 'Active',
  Role: 'Core Member',
  Department: 'Research',
  ...extra,
})
const rule = (platform_id, subject_type, subject_value, target_role) => ({
  id: `${platform_id}-${subject_type}-${subject_value}`,
  platform_id,
  subject_type,
  subject_value,
  target_role,
  metadata: {},
  enabled: true,
  version: 1,
})
const grant = (member_id, platform_id, role = null) => ({
  id: `g-${member_id}-${platform_id}`,
  member_id,
  platform_id,
  role,
  metadata: {},
  active: true,
  expires_at: null,
})

/** A platform held in memory. Its diff is the real computeAccessDiff. */
function mockPlatform({
  id = 'mock',
  mode = 'automated',
  identityKey = 'email',
  roles = [
    { id: 'member', label: 'Member', privileged: false },
    { id: 'admin', label: 'Admin', privileged: true },
  ],
  accounts = [],
  isPrivilegedItem,
  requiresApproval,
  onWrite,
} = {}) {
  const state = { accounts: accounts.map((a) => ({ ...a })), writes: [], diffs: 0 }
  const keyOf = (item) => item.identifier.toLowerCase()
  const adapter = {
    id,
    displayName: id,
    mode,
    identityKey,
    requiredSecrets: [],
    capabilities: {},
    roles,
    ...(isPrivilegedItem ? { isPrivilegedItem } : {}),
    async listAccess() {
      return state.accounts.map((a) => ({ externalId: a.account, [identityKey === 'email' ? 'email' : 'externalHandle']: a.account, role: a.role, status: 'active' }))
    },
    async dryRunDiff(desired, ctx) {
      assert.equal(ctx.dryRun, true, 'plans read only')
      state.diffs += 1
      return computeAccessDiff({ adapterId: id, identityKey, desired, actual: await adapter.listAccess(), requiresApproval })
    },
    async grantAccess(items, ctx) {
      assert.notEqual(ctx.dryRun, true)
      assert.ok(ctx.signal instanceof AbortSignal, 'every write carries a signal')
      const results = []
      for (const item of items) {
        state.writes.push({ kind: item.action, identifier: item.identifier, role: item.desiredRole })
        const forced = await onWrite?.(item, ctx)
        if (forced) { results.push({ adapterId: id, action: item.action, identifier: item.identifier, ...forced }); continue }
        const existing = state.accounts.find((a) => a.account.toLowerCase() === keyOf(item))
        if (existing) existing.role = item.desiredRole
        else state.accounts.push({ account: item.identifier, role: item.desiredRole })
        results.push({ adapterId: id, action: item.action, identifier: item.identifier, outcome: 'applied' })
      }
      return results
    },
    async revokeAccess(items, ctx) {
      assert.notEqual(ctx.dryRun, true)
      assert.ok(ctx.signal instanceof AbortSignal)
      const results = []
      for (const item of items) {
        state.writes.push({ kind: 'revoke', identifier: item.identifier })
        const forced = await onWrite?.(item, ctx)
        if (forced) { results.push({ adapterId: id, action: item.action, identifier: item.identifier, ...forced }); continue }
        const before = state.accounts.length
        state.accounts = state.accounts.filter((a) => a.account.toLowerCase() !== keyOf(item))
        results.push({ adapterId: id, action: item.action, identifier: item.identifier, outcome: before === state.accounts.length ? 'skipped' : 'applied', ...(before === state.accounts.length ? { code: 'absent' } : {}) })
      }
      return results
    },
  }
  return { adapter, state }
}

function setup({ platforms, members, rules, grants = [], env = {}, writeTimeoutMs, clock } = {}) {
  const store = createMemoryRunStore(clock ? () => clock.now : undefined)
  const byId = new Map(platforms.map((p) => [p.adapter.id, p.adapter]))
  const environment = { current: env }
  const orchestrator = createProvisioningOrchestrator({
    store,
    adapters: { require: (id) => { const a = byId.get(id); if (!a) throw new Error('unknown'); return a } },
    secrets: createInMemorySecretProvider({}),
    loadMembers: async () => members,
    loadState: async () => ({ rules, grants }),
    env: () => environment.current,
    ...(writeTimeoutMs ? { writeTimeoutMs } : {}),
    ...(clock ? { now: () => clock.now } : {}),
  })
  return { store, orchestrator, environment }
}

const decider = (memberId, identifiers = []) => ({ memberId, identifiers })
const byIdentifier = (actions) => Object.fromEntries(actions.map((a) => [a.identifier, a]))

describe('classification', () => {
  test('safe grants are auto; revokes, privileged roles and member-editable identifiers need approval', async () => {
    const mock = mockPlatform({ accounts: [{ account: 'former@tum-blockchain.com', role: 'member' }] })
    const members = [member(1), member(2, { Department: 'IT & Development' })]
    const { orchestrator, store } = setup({
      platforms: [mock],
      members,
      rules: [rule('mock', 'default', '*', 'member'), rule('mock', 'department', 'IT & Development', 'admin')],
    })
    const { run, actions } = await orchestrator.planRun({ platformIds: ['mock'], startedBy: MANAGER })
    const rows = byIdentifier(actions)
    assert.equal(rows['m1@tum-blockchain.com'].classification, 'auto')
    assert.equal(rows['m1@tum-blockchain.com'].status, 'approved')
    assert.equal(rows['m2@tum-blockchain.com'].classification, 'approval')
    assert.deepEqual(plain(rows['m2@tum-blockchain.com'].classification_reasons), ['privileged_role'])
    assert.equal(rows['former@tum-blockchain.com'].classification, 'approval')
    assert.ok(rows['former@tum-blockchain.com'].classification_reasons.includes('revoke'))
    assert.equal(rows['former@tum-blockchain.com'].member_id, null)
    assert.deepEqual([run.action_count, run.auto_count, run.approval_count, run.manual_count], [3, 1, 2, 0])
    assert.equal(mock.state.writes.length, 0, 'planning never writes')
    assert.equal(store.runs.length, 1)
  })

  test('GitHub usernames and university emails are member-editable; the club email is not', async () => {
    const members = [member(1)]
    const github = mockPlatform({ id: 'github', identityKey: 'externalHandle' })
    const notion = mockPlatform({ id: 'notion', roles: [{ id: 'teamspace_member', label: 'T', privileged: false }] })
    const club = mockPlatform({ id: 'mock' })
    const { orchestrator } = setup({
      platforms: [github, notion, club],
      members,
      rules: [rule('github', 'default', '*', 'member'), rule('notion', 'default', '*', 'teamspace_member'), rule('mock', 'default', '*', 'member')],
    })
    const { actions } = await orchestrator.planRun({ platformIds: ['github', 'notion', 'mock'], startedBy: MANAGER })
    const rows = byIdentifier(actions)
    assert.deepEqual(plain(rows['m1-gh'].classification_reasons), ['member_editable_identifier'])
    assert.deepEqual(plain(rows['m1@tum.de'].classification_reasons), ['member_editable_identifier'])
    assert.equal(rows['m1@tum-blockchain.com'].classification, 'auto')
  })

  test('privileged access beyond the role flag, adapter approval and unknown roles need approval', async () => {
    const privileged = mockPlatform({ id: 'mock', isPrivilegedItem: (item) => item.identifier.startsWith('m1@') })
    const asks = mockPlatform({ id: 'asks', requiresApproval: () => true })
    const odd = mockPlatform({ id: 'odd', accounts: [{ account: 'm1@tum-blockchain.com', role: 'custom' }] })
    const { orchestrator } = setup({
      platforms: [privileged, asks, odd],
      members: [member(1)],
      rules: ['mock', 'asks', 'odd'].map((p) => rule(p, 'default', '*', 'member')),
    })
    const { actions } = await orchestrator.planRun({ platformIds: ['mock', 'asks', 'odd'], startedBy: MANAGER })
    const reasons = Object.fromEntries(actions.map((a) => [a.platform_id, plain(a.classification_reasons)]))
    assert.deepEqual(reasons, {
      mock: ['privileged_access'],
      asks: ['adapter_requires_approval'],
      odd: ['unknown_role'],
    })
  })

  test('manual platforms become open manual tasks', async () => {
    const manual = mockPlatform({ id: 'manualp', mode: 'manual' })
    const { orchestrator } = setup({ platforms: [manual], members: [member(1)], rules: [rule('manualp', 'default', '*', 'member')] })
    const { actions, run } = await orchestrator.planRun({ platformIds: ['manualp'], startedBy: MANAGER })
    assert.deepEqual(plain(actions.map((a) => [a.classification, a.status, a.classification_reasons[0]])), [['manual', 'open', 'manual_platform']])
    assert.equal(run.manual_count, 1)
  })

  test('changes after the 20th in one run need approval', async () => {
    const members = Array.from({ length: MAX_ACTIONS_PER_RUN + 3 }, (_, i) => member(i + 1))
    const mock = mockPlatform()
    const { orchestrator } = setup({ platforms: [mock], members, rules: [rule('mock', 'default', '*', 'member')] })
    const { actions } = await orchestrator.planRun({ platformIds: ['mock'], startedBy: MANAGER })
    assert.equal(actions.length, MAX_ACTIONS_PER_RUN + 3)
    assert.equal(actions.filter((a) => a.classification === 'auto').length, MAX_ACTIONS_PER_RUN)
    assert.ok(actions.slice(MAX_ACTIONS_PER_RUN).every((a) => plain(a.classification_reasons).includes('over_run_limit')))
  })

  test('a member filter plans only those members', async () => {
    const mock = mockPlatform()
    const { orchestrator } = setup({ platforms: [mock], members: [member(1), member(2)], rules: [rule('mock', 'default', '*', 'member')] })
    const { actions } = await orchestrator.planRun({ platformIds: ['mock'], memberIds: [2], startedBy: MANAGER })
    assert.deepEqual(actions.map((a) => a.member_id), [2])
  })

  test('a platform without credentials is reported and creates no run', async () => {
    const mock = mockPlatform()
    mock.adapter.requiredSecrets = [{ name: 'mock.token', description: 'x', required: true }]
    const { orchestrator, store } = setup({ platforms: [mock], members: [member(1)], rules: [rule('mock', 'default', '*', 'member')] })
    const result = await orchestrator.planRun({ platformIds: ['mock'], startedBy: MANAGER })
    assert.equal(result.run, null)
    assert.equal(result.platforms[0].status, 'not_connected')
    assert.equal(store.runs.length, 0)
  })
})

describe('kill switches', () => {
  const plannedSetup = async (env) => {
    const mock = mockPlatform()
    const ctx = setup({ platforms: [mock], members: [member(1), member(2)], rules: [rule('mock', 'default', '*', 'member')], env })
    const { run } = await ctx.orchestrator.planRun({ platformIds: ['mock'], startedBy: MANAGER })
    return { ...ctx, mock, run }
  }

  test('both default to off', () => {
    assert.equal(writeBlockFor('mock', {}), 'writes_disabled')
    assert.equal(writeBlockFor('mock', { [WRITES_ENABLED_ENV]: '1' }), 'writes_disabled')
    assert.equal(writeBlockFor('mock', { [WRITES_ENABLED_ENV]: 'true' }), 'platform_not_allowed')
    assert.equal(writeBlockFor('mock', ON('github', 'mock')), null)
  })

  test('with writes off, execute refuses before touching anything', async () => {
    const { orchestrator, mock, run, store } = await plannedSetup({})
    await assert.rejects(orchestrator.executeRun(run.id, { executedBy: MANAGER }), (e) => e.status === 423 && e.code === 'writes_disabled')
    assert.equal(mock.state.writes.length, 0)
    assert.equal(mock.state.diffs, 1, 'not even a fresh diff')
    assert.equal(store.runs[0].status, 'planned')
  })

  test('a platform outside the allowlist is left untouched', async () => {
    const { orchestrator, mock, run, store } = await plannedSetup(ON('github'))
    const result = await orchestrator.executeRun(run.id, { executedBy: MANAGER })
    assert.deepEqual(plain(result.blocked), [{ platformId: 'mock', reason: 'platform_not_allowed' }])
    assert.equal(mock.state.writes.length, 0)
    assert.ok(store.actions.every((a) => a.status === 'approved'))
    assert.equal(store.runs[0].status, 'planned')
  })

  test('turning writes off during a run stops it before the next change', async () => {
    const { orchestrator, mock, run, store, environment } = await plannedSetup(ON('mock'))
    const write = mock.adapter.grantAccess
    mock.adapter.grantAccess = async (items, ctx) => {
      const results = await write(items, ctx)
      environment.current = {}
      return results
    }
    const result = await orchestrator.executeRun(run.id, { executedBy: MANAGER })
    assert.equal(result.succeeded, 1)
    assert.equal(result.stoppedBy, 'writes_disabled')
    assert.equal(mock.state.writes.length, 1)
    assert.deepEqual(plain(store.actions.map((a) => a.status).sort()), ['approved', 'succeeded'])
    assert.equal(store.runs[0].status, 'planned')
  })
})

describe('approval and execution', () => {
  const twoKinds = () => {
    const mock = mockPlatform({ accounts: [{ account: 'former@tum-blockchain.com', role: 'member' }] })
    return { mock, ...setup({ platforms: [mock], members: [member(1)], rules: [rule('mock', 'default', '*', 'member')], env: ON('mock') }) }
  }

  test('approve, then execute: only auto and approved changes run, one at a time', async () => {
    const { orchestrator, mock, store } = twoKinds()
    const { run, actions } = await orchestrator.planRun({ platformIds: ['mock'], startedBy: MANAGER })
    const revoke = actions.find((a) => a.action === 'revoke')
    assert.equal(revoke.status, 'pending_approval')

    let result = await orchestrator.executeRun(run.id, { executedBy: MANAGER })
    assert.equal(result.succeeded, 1)
    assert.deepEqual(plain(mock.state.writes.map((w) => w.kind)), ['grant'], 'the waiting revoke did not run')
    assert.equal(store.runs[0].status, 'planned')

    const approved = await orchestrator.decideAction(revoke.id, 'approve', decider(MANAGER))
    assert.equal(approved.status, 'approved')
    assert.equal(approved.decided_by, MANAGER)
    result = await orchestrator.executeRun(run.id, { executedBy: MANAGER })
    assert.equal(result.succeeded, 1)
    assert.deepEqual(plain(mock.state.writes.map((w) => w.kind)), ['grant', 'revoke'])
    const finished = store.runs[0]
    assert.equal(finished.status, 'finished')
    assert.ok(finished.finished_at)
    assert.equal(finished.succeeded_count, 2)
    assert.ok(store.actions.every((a) => a.executed_by === MANAGER && a.executed_at))
  })

  test('a rejected change never runs', async () => {
    const { orchestrator, mock } = twoKinds()
    const { run, actions } = await orchestrator.planRun({ platformIds: ['mock'], startedBy: MANAGER })
    await orchestrator.decideAction(actions.find((a) => a.action === 'revoke').id, 'reject', decider(MANAGER))
    await orchestrator.executeRun(run.id, { executedBy: MANAGER })
    assert.ok(mock.state.writes.every((w) => w.kind !== 'revoke'))
  })

  test('nobody approves privileged access for themselves; another manager can', async () => {
    const mock = mockPlatform()
    const self = member(7, { Department: 'IT & Development', Role: 'Board Member' })
    const { orchestrator } = setup({ platforms: [mock], members: [self], rules: [rule('mock', 'department', 'IT & Development', 'admin')], env: ON('mock') })
    const { actions } = await orchestrator.planRun({ platformIds: ['mock'], startedBy: 7 })
    const [own] = actions
    assert.equal(own.classification, 'approval')
    await assert.rejects(orchestrator.decideAction(own.id, 'approve', decider(7)), (e) => e.status === 403 && e.code === 'self_approval')
    // Matching by account too, in case the member id is missing.
    await assert.rejects(orchestrator.decideAction(own.id, 'approve', decider(99, ['M7@tum-blockchain.com'])), (e) => e.code === 'self_approval')
    const approved = await orchestrator.decideAction(own.id, 'approve', decider(8))
    assert.equal(approved.status, 'approved')
  })

  test('lowering your own access, or rejecting your own change, needs no second manager', async () => {
    const mock = mockPlatform({ accounts: [{ account: 'm7@tum-blockchain.com', role: 'admin' }] })
    const other = mockPlatform({ id: 'other' })
    const self = member(7, { Department: 'IT & Development' })
    const { orchestrator } = setup({
      platforms: [mock, other],
      members: [self],
      rules: [rule('mock', 'default', '*', 'member'), rule('other', 'department', 'IT & Development', 'admin')],
    })
    const { actions } = await orchestrator.planRun({ platformIds: ['mock', 'other'], startedBy: 7 })
    const downgrade = actions.find((a) => a.platform_id === 'mock')
    assert.deepEqual([downgrade.action, downgrade.role, downgrade.previous_role, downgrade.classification], ['update', 'member', 'admin', 'approval'])
    assert.equal(orchestrator.isOwnPrivilegedChange(downgrade, decider(7)), false)
    assert.equal((await orchestrator.decideAction(downgrade.id, 'approve', decider(7))).status, 'approved')
    const promotion = actions.find((a) => a.platform_id === 'other')
    assert.equal((await orchestrator.decideAction(promotion.id, 'reject', decider(7))).status, 'rejected')
  })

  test('batch decisions approve valid changes, refuse blocked or missing ones, and settle runs once', async () => {
    const mock = mockPlatform({ accounts: [{ account: 'gone@tum-blockchain.com', role: 'member' }] })
    const self = member(7, { Department: 'IT & Development' })
    const other = member(8, { Department: 'IT & Development' })
    const { orchestrator, store } = setup({
      platforms: [mock],
      members: [self, other],
      rules: [rule('mock', 'department', 'IT & Development', 'admin')],
    })
    const { run, actions } = await orchestrator.planRun({ platformIds: ['mock'], startedBy: 7 })
    const revoke = actions.find((a) => a.action === 'revoke')
    const ownGrant = actions.find((a) => a.member_id === 7)
    const otherGrant = actions.find((a) => a.member_id === 8)

    const result = await orchestrator.decideActions(
      [revoke.id, otherGrant.id, otherGrant.id, ownGrant.id, '00000000-0000-4000-8000-999999999999'],
      'approve',
      decider(7),
    )
    assert.deepEqual(plain(result.decided.map((a) => a.id)), [revoke.id, otherGrant.id])
    assert.deepEqual(plain(result.refused), [
      { id: ownGrant.id, code: 'self_approval' },
      { id: '00000000-0000-4000-8000-999999999999', code: 'not_found' },
    ])
    assert.equal(store.actions.find((a) => a.id === revoke.id).status, 'approved')
    assert.equal(store.actions.find((a) => a.id === otherGrant.id).status, 'approved')
    assert.equal(store.actions.find((a) => a.id === ownGrant.id).status, 'pending_approval')
    assert.equal(store.runs.find((r) => r.id === run.id).status, 'planned')

    // Rejecting the remaining pending action does not close the run while approved actions exist,
    // but rejecting every action in a fresh run settles it to finished.
    const second = setup({
      platforms: [mockPlatform({ accounts: [{ account: 'a@tum-blockchain.com', role: 'member' }, { account: 'b@tum-blockchain.com', role: 'member' }] })],
      members: [],
      rules: [],
    })
    const planned = await second.orchestrator.planRun({ platformIds: ['mock'], startedBy: MANAGER })
    const rejected = await second.orchestrator.decideActions(planned.actions.map((a) => a.id), 'reject', decider(MANAGER))
    assert.equal(rejected.decided.length, 2)
    assert.deepEqual(rejected.refused, [])
    assert.equal(second.store.runs[0].status, 'finished')
  })

  test('re-executing is idempotent: nothing runs twice, and a stale change is skipped without a write', async () => {
    const { orchestrator, mock, store } = twoKinds()
    const { run, actions } = await orchestrator.planRun({ platformIds: ['mock'], startedBy: MANAGER })
    await orchestrator.decideAction(actions.find((a) => a.action === 'revoke').id, 'approve', decider(MANAGER))
    // Someone already removed the account by hand before the run.
    mock.state.accounts = []
    const result = await orchestrator.executeRun(run.id, { executedBy: MANAGER })
    assert.equal(result.skipped, 1)
    assert.equal(store.actions.find((a) => a.action === 'revoke').error_code, 'no_longer_needed')
    assert.deepEqual(plain(mock.state.writes.map((w) => w.kind)), ['grant'])
    await assert.rejects(orchestrator.executeRun(run.id, { executedBy: MANAGER }), (e) => e.code === 'run_closed')
    assert.equal(mock.state.writes.length, 1)
    const again = await orchestrator.planRun({ platformIds: ['mock'], startedBy: MANAGER })
    assert.equal(again.run, null, 'the platform already matches')
  })

  test('two executions at once: the second is refused', async () => {
    const { orchestrator, mock } = twoKinds()
    const { run } = await orchestrator.planRun({ platformIds: ['mock'], startedBy: MANAGER })
    const [first, second] = await Promise.allSettled([
      orchestrator.executeRun(run.id, { executedBy: MANAGER }),
      orchestrator.executeRun(run.id, { executedBy: MANAGER }),
    ])
    assert.equal(first.status, 'fulfilled')
    assert.equal(second.status, 'rejected')
    assert.match(second.reason.code, /run_executing|run_changed/)
    assert.equal(mock.state.writes.length, 1)
  })

  test('planning again does not queue a change that is already waiting', async () => {
    const { orchestrator, store } = twoKinds()
    await orchestrator.planRun({ platformIds: ['mock'], startedBy: MANAGER })
    const second = await orchestrator.planRun({ platformIds: ['mock'], startedBy: MANAGER })
    assert.equal(second.run, null)
    assert.equal(second.platforms[0].alreadyQueued, 2)
    assert.equal(store.actions.length, 2)
  })

  test('a failed write is recorded with a code and never retried', async () => {
    const mock = mockPlatform({ onWrite: () => ({ outcome: 'failed', details: 'HTTP 500 {"secret":"x"}' }) })
    const { orchestrator, store } = setup({ platforms: [mock], members: [member(1)], rules: [rule('mock', 'default', '*', 'member')], env: ON('mock') })
    const { run } = await orchestrator.planRun({ platformIds: ['mock'], startedBy: MANAGER })
    const result = await orchestrator.executeRun(run.id, { executedBy: MANAGER })
    assert.equal(result.failed, 1)
    assert.equal(mock.state.writes.length, 1)
    const [action] = store.actions
    assert.equal(action.status, 'failed')
    assert.equal(action.error_code, 'adapter_failed')
    assert.equal(JSON.stringify(store.actions).includes('secret'), false, 'no API response is stored')
    assert.equal(store.runs[0].status, 'finished')
  })

  test('a write that outlives its timeout is aborted through its signal', async () => {
    const mock = mockPlatform({
      onWrite: (_item, ctx) => new Promise((_, reject) => ctx.signal.addEventListener('abort', () => reject(ctx.signal.reason))),
    })
    const { orchestrator, store } = setup({ platforms: [mock], members: [member(1)], rules: [rule('mock', 'default', '*', 'member')], env: ON('mock'), writeTimeoutMs: 20 })
    const { run } = await orchestrator.planRun({ platformIds: ['mock'], startedBy: MANAGER })
    const result = await orchestrator.executeRun(run.id, { executedBy: MANAGER })
    assert.equal(result.failed, 1)
    assert.equal(store.actions[0].error_code, 'timeout')
  })

  test('a platform that asks for a person turns the change into a manual task', async () => {
    const mock = mockPlatform({ onWrite: () => ({ outcome: 'queued_manual', details: 'Plan required' }) })
    const { orchestrator, store } = setup({ platforms: [mock], members: [member(1)], rules: [rule('mock', 'default', '*', 'member')], env: ON('mock') })
    const { run } = await orchestrator.planRun({ platformIds: ['mock'], startedBy: MANAGER })
    await orchestrator.executeRun(run.id, { executedBy: MANAGER })
    const [action] = store.actions
    assert.deepEqual([action.status, action.classification], ['open', 'manual'])
    assert.ok(action.classification_reasons.includes('manual_result'))
    assert.equal(store.runs[0].status, 'planned', 'an open task keeps the run open')
    await orchestrator.completeManualAction(action.id, { memberId: MANAGER })
    assert.equal(store.actions[0].status, 'done')
    assert.equal(store.runs[0].status, 'finished')
  })
})

describe('cancel', () => {
  test('cancels the run and every change not yet made; nothing can run afterwards', async () => {
    const mock = mockPlatform({ accounts: [{ account: 'former@tum-blockchain.com', role: 'member' }] })
    const manual = mockPlatform({ id: 'manualp', mode: 'manual' })
    const { orchestrator, store } = setup({
      platforms: [mock, manual],
      members: [member(1)],
      rules: [rule('mock', 'default', '*', 'member'), rule('manualp', 'default', '*', 'member')],
      env: ON('mock'),
    })
    const { run, actions } = await orchestrator.planRun({ platformIds: ['mock', 'manualp'], startedBy: MANAGER })
    assert.deepEqual(plain(actions.map((a) => a.status).sort()), ['approved', 'open', 'pending_approval'])
    const result = await orchestrator.cancelRun(run.id, { cancelledBy: MANAGER })
    assert.equal(result.cancelledActions, 3)
    assert.equal(store.runs[0].status, 'cancelled')
    assert.equal(store.runs[0].cancelled_by, MANAGER)
    assert.ok(store.actions.every((a) => a.status === 'cancelled'))
    await assert.rejects(orchestrator.executeRun(run.id, { executedBy: MANAGER }), (e) => e.code === 'run_closed')
    await assert.rejects(orchestrator.decideAction(actions[0].id, 'approve', decider(MANAGER)), (e) => e.status === 409)
    await assert.rejects(orchestrator.cancelRun(run.id, { cancelledBy: MANAGER }), (e) => e.code === 'run_closed')
    assert.equal(mock.state.writes.length, 0)
    // A cancelled change can be planned again.
    const again = await orchestrator.planRun({ platformIds: ['mock'], startedBy: MANAGER })
    assert.equal(again.actions.length, 2)
  })

  test('executed changes keep their result', async () => {
    const mock = mockPlatform({ accounts: [{ account: 'former@tum-blockchain.com', role: 'member' }] })
    const { orchestrator, store } = setup({ platforms: [mock], members: [member(1)], rules: [rule('mock', 'default', '*', 'member')], env: ON('mock') })
    const { run } = await orchestrator.planRun({ platformIds: ['mock'], startedBy: MANAGER })
    await orchestrator.executeRun(run.id, { executedBy: MANAGER })
    await orchestrator.cancelRun(run.id, { cancelledBy: MANAGER })
    assert.deepEqual(plain(store.actions.map((a) => a.status).sort()), ['cancelled', 'succeeded'])
  })
})

describe('a stuck run', () => {
  const MINUTE = 60_000
  // A run whose server function died while it made its second change.
  async function stoppedMidRun() {
    const clock = { now: new Date('2026-12-15T10:00:00Z') }
    const mock = mockPlatform({ accounts: [{ account: 'former@tum-blockchain.com', role: 'member' }] })
    const ctx = setup({ platforms: [mock], members: [member(1), member(2)], rules: [rule('mock', 'default', '*', 'member')], env: ON('mock'), clock })
    const { run, actions } = await ctx.orchestrator.planRun({ platformIds: ['mock'], startedBy: MANAGER })
    const [first, second] = actions.filter((a) => a.status === 'approved')
    Object.assign(ctx.store.runs[0], { status: 'executing', started_at: clock.now.toISOString() })
    Object.assign(ctx.store.actions.find((a) => a.id === first.id), { status: 'succeeded', executed_at: clock.now.toISOString() })
    Object.assign(ctx.store.actions.find((a) => a.id === second.id), { status: 'executing' })
    return { ...ctx, clock, run, mock }
  }

  test('cannot be cancelled while it may still be running', async () => {
    const { orchestrator, clock, run, store } = await stoppedMidRun()
    clock.now = new Date(clock.now.getTime() + STUCK_RUN_AFTER_MS - MINUTE)
    assert.equal(orchestrator.isStuck(store.runs[0]), false)
    await assert.rejects(orchestrator.cancelRun(run.id, { cancelledBy: MANAGER }), (e) => e.status === 409 && e.code === 'run_executing')
    assert.equal(store.runs[0].status, 'executing')
  })

  test('after 15 minutes: open changes are cancelled and the running one is failed as interrupted', async () => {
    const { orchestrator, clock, run, store, mock } = await stoppedMidRun()
    clock.now = new Date(clock.now.getTime() + STUCK_RUN_AFTER_MS)
    assert.equal(orchestrator.isStuck(store.runs[0]), true)
    const result = await orchestrator.cancelRun(run.id, { cancelledBy: MANAGER })
    assert.deepEqual([result.cancelledActions, result.interruptedActions], [1, 1])
    assert.equal(store.runs[0].status, 'cancelled')
    assert.equal(store.runs[0].failed_count, 1)
    const byStatus = Object.groupBy(plain(store.actions), (a) => a.status)
    assert.equal(byStatus.succeeded.length, 1, 'a finished change keeps its result')
    assert.deepEqual(byStatus.failed.map((a) => [a.error_code, Boolean(a.executed_at)]), [['interrupted', true]])
    assert.equal(byStatus.cancelled.length, 1, 'the waiting revoke is cancelled')
    assert.equal(byStatus.executing, undefined)
    assert.equal(mock.state.writes.length, 0, 'cancelling never writes to a platform')
  })

  test('a late result from the stopped run cannot overwrite the interrupted mark', async () => {
    const { orchestrator, clock, run, store } = await stoppedMidRun()
    clock.now = new Date(clock.now.getTime() + STUCK_RUN_AFTER_MS)
    await orchestrator.cancelRun(run.id, { cancelledBy: MANAGER })
    const interrupted = store.actions.find((a) => a.error_code === 'interrupted')
    const late = await store.updateActions({ id: interrupted.id }, ['executing'], { status: 'succeeded' })
    assert.deepEqual(late, [])
    assert.equal(store.actions.find((a) => a.id === interrupted.id).status, 'failed')
  })

  test('each execution restarts the clock', async () => {
    const clock = { now: new Date('2026-12-15T10:00:00Z') }
    const mock = mockPlatform({ accounts: [{ account: 'former@tum-blockchain.com', role: 'member' }] })
    const { orchestrator, store } = setup({ platforms: [mock], members: [member(1)], rules: [rule('mock', 'default', '*', 'member')], env: ON('mock'), clock })
    const { run, actions } = await orchestrator.planRun({ platformIds: ['mock'], startedBy: MANAGER })
    await orchestrator.executeRun(run.id, { executedBy: MANAGER })
    clock.now = new Date(clock.now.getTime() + STUCK_RUN_AFTER_MS * 2)
    await orchestrator.decideAction(actions.find((a) => a.action === 'revoke').id, 'approve', decider(MANAGER))
    const write = mock.adapter.revokeAccess
    let seen
    mock.adapter.revokeAccess = async (items, ctx) => { seen = orchestrator.isStuck(store.runs[0]); return write(items, ctx) }
    await orchestrator.executeRun(run.id, { executedBy: MANAGER })
    assert.equal(seen, false, 'measured from the second execution, not the first')
  })
})

describe('Vercel and Vaultwarden through the orchestrator', () => {
  // One Vaultwarden organization; Vercel access is a collection inside it.
  function sharedOrganization() {
    const org = []
    const record = (a, role) => ({ externalId: a.account, email: a.account, role, status: 'active' })
    const diffFor = (id, adapter) => async (desired) =>
      computeAccessDiff({ adapterId: id, identityKey: 'email', desired, actual: await adapter.listAccess() })
    const base = (id, roles) => ({ id, displayName: id, mode: 'automated', identityKey: 'email', requiredSecrets: [], capabilities: {}, roles })
    const applied = (item) => ({ adapterId: 'x', action: item.action, identifier: item.identifier, outcome: 'applied' })
    const vercel = {
      ...base('vercel', [{ id: 'vaultwarden_collection_member', label: 'S', privileged: false }]),
      listAccess: async () => org.filter((a) => a.vercel).map((a) => record(a, 'vaultwarden_collection_member')),
      grantAccess: async (items) => items.map((item) => {
        const existing = org.find((a) => a.account === item.identifier)
        if (existing) existing.vercel = true
        else org.push({ account: item.identifier, role: 'user', vercel: true })
        return applied(item)
      }),
      revokeAccess: async (items) => items.map((item) => { org.find((a) => a.account === item.identifier).vercel = false; return applied(item) }),
    }
    vercel.dryRunDiff = diffFor('vercel', vercel)
    const vaultwarden = {
      ...base('vaultwarden', [{ id: 'user', label: 'U', privileged: false }, { id: 'admin', label: 'A', privileged: true }]),
      listAccess: async () => org.map((a) => record(a, a.role)),
      grantAccess: async (items) => items.map((item) => { org.push({ account: item.identifier, role: item.desiredRole, vercel: false }); return applied(item) }),
      revokeAccess: async (items) => items.map((item) => { org.splice(org.findIndex((a) => a.account === item.identifier), 1); return applied(item) }),
    }
    vaultwarden.dryRunDiff = diffFor('vaultwarden', vaultwarden)
    return { org, platforms: [{ adapter: vercel }, { adapter: vaultwarden }] }
  }

  test('running Vercel and then Vaultwarden never plans removing a Vercel member from the organization', async () => {
    const { org, platforms } = sharedOrganization()
    const { orchestrator, store } = setup({
      platforms,
      members: [member(1), member(2)],
      rules: [rule('vercel', 'explicit_grant', '*', 'vaultwarden_collection_member'), rule('vaultwarden', 'explicit_grant', '*', 'user')],
      grants: [grant(1, 'vercel'), grant(2, 'vaultwarden')],
      env: ON('vercel', 'vaultwarden'),
    })

    const first = await orchestrator.planRun({ platformIds: ['vercel'], startedBy: MANAGER })
    await orchestrator.executeRun(first.run.id, { executedBy: MANAGER })
    assert.deepEqual(plain(org), [{ account: 'm1@tum-blockchain.com', role: 'user', vercel: true }])

    const second = await orchestrator.planRun({ platformIds: ['vaultwarden'], startedBy: MANAGER })
    assert.deepEqual(plain(second.actions.map((a) => [a.action, a.identifier])), [['grant', 'm2@tum-blockchain.com']])
    await orchestrator.executeRun(second.run.id, { executedBy: MANAGER })
    assert.ok(store.actions.every((a) => a.action !== 'revoke'))
    assert.deepEqual(plain(org.map((a) => a.account).sort()), ['m1@tum-blockchain.com', 'm2@tum-blockchain.com'])

    // And Vercel again finds nothing to do.
    assert.equal((await orchestrator.planRun({ platformIds: ['vercel'], startedBy: MANAGER })).run, null)
  })
})

describe('the orchestrator is the only caller of grantAccess and revokeAccess', () => {
  const sourceFiles = (dir) =>
    readdirSync(dir).flatMap((name) => {
      const full = path.join(dir, name)
      if (statSync(full).isDirectory()) return ['node_modules', '.next', '.git', 'tests'].includes(name) ? [] : sourceFiles(full)
      return /\.(ts|tsx|mts|js|mjs)$/.test(name) ? [full] : []
    })

  test('no other source file calls them', () => {
    const callers = ['app', 'lib', 'components', 'scripts']
      .map((dir) => path.join(REPO_ROOT, dir))
      .flatMap((dir) => { try { return sourceFiles(dir) } catch { return [] } })
      .filter((file) => /\.(grantAccess|revokeAccess)\s*\(/.test(readFileSync(file, 'utf8')))
      .map((file) => path.relative(REPO_ROOT, file).split(path.sep).join('/'))
      // Adapters call their own helpers and each other (Vercel delegates to Vaultwarden).
      .filter((file) => !file.startsWith('lib/server/access-provisioning/adapters/'))
    assert.deepEqual(callers, ['lib/server/access-provisioning/orchestrator.ts'])
  })
})
