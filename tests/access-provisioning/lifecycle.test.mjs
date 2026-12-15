// Step 5 lifecycle processing, with mock adapters and in-memory stores only.
import assert from 'node:assert/strict'
import test, { describe } from 'node:test'

import { loadProvisioningModule } from './contract.helper.mjs'
import { ON, member, mockPlatform, plain, rule } from './mock-platform.helper.mjs'

const { createProvisioningOrchestrator } = loadProvisioningModule('orchestrator.ts')
const { createMemoryRunStore } = loadProvisioningModule('runStore.ts')
const { createMemoryMemberEventStore, TRACKED_MEMBER_COLUMNS } = loadProvisioningModule('lifecycleStore.ts')
const { LIFECYCLE_CLAIM_EXPIRES_MS, LIFECYCLE_SETTLE_MS, createAccessReconciler } = loadProvisioningModule('lifecycle.ts')
const { createInMemorySecretProvider } = loadProvisioningModule('secrets.ts')

const MINUTE = 60_000
const MANAGER = 900

/** members_main, its trigger, the run log and a reconciler, all in memory. */
function world({ platforms, members = [], rules, grants = [], env = {} }) {
  const clock = { now: new Date('2026-12-15T10:00:00Z') }
  const now = () => clock.now
  const runs = createMemoryRunStore(now)
  const events = createMemoryMemberEventStore(now)
  const db = { members: members.map((m) => ({ ...m })) }
  const environment = { current: env }
  const byId = new Map(platforms.map((p) => [p.adapter.id, p.adapter]))
  const hooks = { beforeLoad: null }
  const loadMembers = async () => {
    const hook = hooks.beforeLoad
    hooks.beforeLoad = null
    hook?.()
    return plain(db.members)
  }
  const orchestrator = createProvisioningOrchestrator({
    store: runs,
    adapters: { require: (id) => byId.get(id) },
    secrets: createInMemorySecretProvider({}),
    loadMembers,
    loadState: async () => ({ rules, grants }),
    env: () => environment.current,
    now,
  })
  const reconciler = createAccessReconciler({ orchestrator, events, loadMembers, platformIds: [...byId.keys()], now })

  const tracked = (row) => TRACKED_MEMBER_COLUMNS.filter((column) => row[column] !== null && row[column] !== undefined)
  const edit = {
    insert(row) {
      db.members.push({ ...row })
      events.record({ memberId: row.id, kind: 'insert', changedColumns: tracked(row), after: row })
    },
    update(id, patch) {
      const row = db.members.find((m) => m.id === id)
      const before = { ...row }
      Object.assign(row, patch)
      const changed = TRACKED_MEMBER_COLUMNS.filter((column) => before[column] !== row[column])
      if (changed.length > 0) events.record({ memberId: id, kind: 'update', changedColumns: changed, before, after: row })
    },
    remove(id) {
      const row = db.members.find((m) => m.id === id)
      db.members = db.members.filter((m) => m.id !== id)
      events.record({ memberId: id, kind: 'delete', before: row })
    },
  }
  const advance = (ms) => { clock.now = new Date(clock.now.getTime() + ms) }
  const reconcileMembersOnly = (ids) => reconciler.reconcileMembers(ids, { trigger: 'manual', startedBy: MANAGER })
  const settle = () => advance(LIFECYCLE_SETTLE_MS)
  return { clock, advance, settle, runs, events, db, edit, orchestrator, reconciler, reconcileMembersOnly, environment, hooks }
}

const decider = (memberId) => ({ memberId, identifiers: [] })
const actionsOf = (w, runId) => plain(w.runs.actions.filter((a) => a.run_id === runId))
const summary = (actions) => actions.map((a) => [a.platform_id, a.action, a.identifier, a.classification, a.status])

describe('lifecycle queue', () => {
  test('a new member: grants are planned and the safe ones run when the switches allow', async () => {
    const mock = mockPlatform()
    const w = world({ platforms: [mock], rules: [rule('mock', 'default', '*', 'member')], env: ON('mock') })
    w.edit.insert(member(1))
    w.settle()
    const result = await w.reconciler.processLifecycleQueue()
    assert.equal(result.run.trigger, 'lifecycle')
    assert.equal(result.run.started_by, null, 'a cron run has no starter')
    assert.deepEqual(summary(actionsOf(w, result.run.id)), [['mock', 'grant', 'm1@tum-blockchain.com', 'auto', 'succeeded']])
    assert.equal(result.execution.succeeded, 1)
    assert.deepEqual(plain(mock.state.writes), [{ kind: 'grant', identifier: 'm1@tum-blockchain.com', role: 'member' }])
    const [event] = w.events.events
    assert.equal(event.run_id, result.run.id)
    assert.ok(event.processed_at)
  })

  test('with the kill switch off nothing executes; the run stays planned for the Changes tab', async () => {
    const mock = mockPlatform()
    const w = world({ platforms: [mock], rules: [rule('mock', 'default', '*', 'member')], env: {} })
    w.edit.insert(member(1))
    w.settle()
    const result = await w.reconciler.processLifecycleQueue()
    assert.equal(result.notExecuted, 'writes_disabled')
    assert.equal(result.execution, null)
    assert.equal(mock.state.writes.length, 0)
    assert.equal(w.runs.runs[0].status, 'planned')
    assert.equal(w.runs.actions[0].status, 'approved')
  })

  test('only allowlisted platforms run, even when writes are on', async () => {
    const mock = mockPlatform()
    const w = world({ platforms: [mock], rules: [rule('mock', 'default', '*', 'member')], env: ON('github') })
    w.edit.insert(member(1))
    w.settle()
    const result = await w.reconciler.processLifecycleQueue()
    assert.deepEqual(plain(result.execution.blocked), [{ platformId: 'mock', reason: 'platform_not_allowed' }])
    assert.equal(mock.state.writes.length, 0)
  })

  test('Active → Left: the removals need approval and nothing runs', async () => {
    const mock = mockPlatform({ accounts: [{ account: 'm1@tum-blockchain.com', role: 'member' }] })
    const github = mockPlatform({ id: 'github', identityKey: 'externalHandle', accounts: [{ account: 'm1-gh', role: 'member' }] })
    const w = world({
      platforms: [mock, github],
      members: [member(1)],
      rules: [rule('mock', 'default', '*', 'member'), rule('github', 'default', '*', 'member')],
      env: ON('mock', 'github'),
    })
    w.edit.update(1, { Status: 'Left' })
    w.settle()
    const result = await w.reconciler.processLifecycleQueue()
    const actions = actionsOf(w, result.run.id)
    assert.deepEqual(summary(actions), [
      ['mock', 'revoke', 'm1@tum-blockchain.com', 'approval', 'pending_approval'],
      ['github', 'revoke', 'm1-gh', 'approval', 'pending_approval'],
    ])
    assert.ok(actions.every((a) => a.classification_reasons.includes('revoke') && a.member_id === 1))
    assert.equal(result.notExecuted, 'nothing_to_run')
    assert.equal(mock.state.writes.length + github.state.writes.length, 0)
  })

  test('a Role change to Board: the privileged access needs approval', async () => {
    const mock = mockPlatform({ accounts: [{ account: 'm1@tum-blockchain.com', role: 'member' }] })
    const w = world({
      platforms: [mock],
      members: [member(1)],
      rules: [rule('mock', 'default', '*', 'member'), rule('mock', 'governance_role', 'board_member', 'admin')],
      env: ON('mock'),
    })
    w.edit.update(1, { Role: 'Board Member' })
    w.settle()
    const result = await w.reconciler.processLifecycleQueue()
    const [action] = actionsOf(w, result.run.id)
    assert.deepEqual([action.action, action.previous_role, action.role, action.classification], ['update', 'member', 'admin', 'approval'])
    assert.ok(action.classification_reasons.includes('privileged_role'))
    assert.equal(mock.state.writes.length, 0)
  })

  test('two quick changes make one run, and the earlier plan for the member is superseded', async () => {
    const github = mockPlatform({ id: 'github', identityKey: 'externalHandle' })
    const w = world({
      platforms: [github],
      rules: [rule('github', 'default', '*', 'member'), rule('github', 'governance_role', 'board_member', 'admin')],
    })
    w.edit.insert(member(1))
    w.settle()
    const first = await w.reconciler.processLifecycleQueue()
    const [waiting] = actionsOf(w, first.run.id)
    assert.deepEqual([waiting.role, waiting.status], ['member', 'pending_approval'])

    w.advance(MINUTE)
    w.edit.update(1, { Department: 'Industry' })
    w.advance(MINUTE / 2)
    w.edit.update(1, { Role: 'Board Member' })
    assert.equal(w.events.events.filter((e) => e.processed_at === null).length, 1, 'merged into one event')
    w.settle()
    const second = await w.reconciler.processLifecycleQueue()

    assert.equal(w.runs.runs.length, 2, 'one new run for both changes')
    assert.equal(second.superseded, 1)
    const old = w.runs.actions.find((a) => a.id === waiting.id)
    assert.deepEqual([old.status, old.error_code], ['cancelled', 'superseded'])
    assert.equal(w.runs.runs.find((r) => r.id === first.run.id).status, 'finished', 'the emptied run is closed')
    assert.deepEqual(summary(actionsOf(w, second.run.id)), [['github', 'grant', 'm1-gh', 'approval', 'pending_approval']])
    assert.equal(actionsOf(w, second.run.id)[0].role, 'admin')
    assert.equal(w.events.events[0].superseded_by, second.run.id)
  })

  test('a deleted member: revokes come from the snapshot, which is cleared afterwards', async () => {
    const mock = mockPlatform({ accounts: [{ account: 'm1@tum-blockchain.com', role: 'member' }, { account: 'm2@tum-blockchain.com', role: 'member' }] })
    const github = mockPlatform({ id: 'github', identityKey: 'externalHandle', accounts: [{ account: 'm1-gh', role: 'member' }] })
    const w = world({
      platforms: [mock, github],
      members: [member(1), member(2)],
      rules: [rule('mock', 'default', '*', 'member'), rule('github', 'default', '*', 'member')],
    })
    w.edit.remove(1)
    assert.equal(w.events.events[0].snapshot_tbc_email, 'm1@tum-blockchain.com')
    w.settle()
    const result = await w.reconciler.processLifecycleQueue()
    assert.deepEqual(summary(actionsOf(w, result.run.id)), [
      ['mock', 'revoke', 'm1@tum-blockchain.com', 'approval', 'pending_approval'],
      ['github', 'revoke', 'm1-gh', 'approval', 'pending_approval'],
    ])
    assert.ok(actionsOf(w, result.run.id).every((a) => a.member_id === 1), 'never anyone else')
    const [event] = w.events.events
    assert.deepEqual([event.snapshot_tbc_email, event.snapshot_university_email, event.snapshot_github], [null, null, null])
    assert.equal(event.run_id, result.run.id)
  })

  test('a changed club email: the old account is removed and the new one added; old values are cleared', async () => {
    const mock = mockPlatform({ accounts: [{ account: 'm1@tum-blockchain.com', role: 'member' }] })
    const w = world({ platforms: [mock], members: [member(1)], rules: [rule('mock', 'default', '*', 'member')], env: ON('mock') })
    w.edit.update(1, { 'TBC Email': 'renamed1@tum-blockchain.com' })
    assert.equal(w.events.events[0].snapshot_tbc_email, 'm1@tum-blockchain.com')
    w.settle()
    const result = await w.reconciler.processLifecycleQueue()
    assert.deepEqual(summary(actionsOf(w, result.run.id)), [
      ['mock', 'grant', 'renamed1@tum-blockchain.com', 'auto', 'succeeded'],
      ['mock', 'revoke', 'm1@tum-blockchain.com', 'approval', 'pending_approval'],
    ])
    assert.ok(actionsOf(w, result.run.id).every((a) => a.member_id === 1))
    assert.deepEqual(plain(mock.state.writes), [{ kind: 'grant', identifier: 'renamed1@tum-blockchain.com', role: 'member' }], 'the removal waits for approval')
    const [event] = w.events.events
    assert.deepEqual([event.snapshot_tbc_email, event.snapshot_university_email, event.snapshot_github], [null, null, null])
  })

  test('a changed GitHub handle: removing the old one and adding the new one both need approval', async () => {
    const github = mockPlatform({ id: 'github', identityKey: 'externalHandle', accounts: [{ account: 'm1-gh', role: 'member' }] })
    const w = world({ platforms: [github], members: [member(1)], rules: [rule('github', 'default', '*', 'member')], env: ON('github') })
    w.edit.update(1, { GitHub: 'm1-renamed' })
    w.settle()
    const result = await w.reconciler.processLifecycleQueue()
    assert.deepEqual(summary(actionsOf(w, result.run.id)), [
      ['github', 'grant', 'm1-renamed', 'approval', 'pending_approval'],
      ['github', 'revoke', 'm1-gh', 'approval', 'pending_approval'],
    ])
    assert.equal(github.state.writes.length, 0)
  })

  test('two changes in a row: the original account is removed and the intermediate one is never planned', async () => {
    const mock = mockPlatform({ accounts: [{ account: 'm1@tum-blockchain.com', role: 'member' }] })
    const w = world({ platforms: [mock], members: [member(1)], rules: [rule('mock', 'default', '*', 'member')] })
    w.edit.update(1, { 'TBC Email': 'typo1@tum-blockchain.com' })
    w.advance(MINUTE / 2)
    w.edit.update(1, { 'TBC Email': 'fixed1@tum-blockchain.com' })
    assert.equal(w.events.events[0].snapshot_tbc_email, 'm1@tum-blockchain.com', 'the original, not the typo')
    w.settle()
    const result = await w.reconciler.processLifecycleQueue()
    const identifiers = actionsOf(w, result.run.id).map((a) => [a.action, a.identifier])
    assert.deepEqual(identifiers, [['grant', 'fixed1@tum-blockchain.com'], ['revoke', 'm1@tum-blockchain.com']])
  })

  test('an old address that now belongs to someone else is never removed', async () => {
    const mock = mockPlatform({
      accounts: [{ account: 'm1@tum-blockchain.com', role: 'member' }, { account: 'm2@tum-blockchain.com', role: 'member' }],
    })
    const w = world({ platforms: [mock], members: [member(1), member(2)], rules: [rule('mock', 'default', '*', 'member')] })
    // Member 1 moves to a new address, and member 2 takes over member 1's old one.
    w.edit.update(1, { 'TBC Email': 'new1@tum-blockchain.com' })
    w.edit.update(2, { 'TBC Email': 'm1@tum-blockchain.com' })
    // Only member 1, first: the old address is member 2's now, so it is not touched.
    const alone = await w.reconcileMembersOnly([1])
    assert.deepEqual(actionsOf(w, alone.run.id).map((a) => [a.action, a.identifier]), [['grant', 'new1@tum-blockchain.com']])
    w.settle()
    const both = await w.reconciler.processLifecycleQueue()
    assert.deepEqual(
      actionsOf(w, both.run.id).map((a) => [a.member_id, a.action, a.identifier]),
      [[2, 'revoke', 'm2@tum-blockchain.com']],
      'member 2 loses their old address; m1@ is now theirs and stays',
    )
  })

  test('manual platforms: an email change gives a removal task for the old address and an add task for the new one', async () => {
    // Plausible: a manual platform with rules of its own (Pitch now follows Google Workspace).
    const plausible = mockPlatform({ id: 'plausible', mode: 'manual', roles: [{ id: 'member', label: 'M', privileged: false }] })
    const w = world({ platforms: [plausible], members: [member(1)], rules: [rule('plausible', 'default', '*', 'member')] })
    w.edit.update(1, { 'TBC Email': 'new1@tum-blockchain.com' })
    w.settle()
    const result = await w.reconciler.processLifecycleQueue()
    assert.deepEqual(summary(actionsOf(w, result.run.id)), [
      ['plausible', 'grant', 'new1@tum-blockchain.com', 'manual', 'open'],
      ['plausible', 'revoke', 'm1@tum-blockchain.com', 'manual', 'open'],
    ])
  })

  test('never plans for anyone outside the queued members', async () => {
    // Member 2 is out of sync on every platform, but did not change.
    const mock = mockPlatform({ accounts: [{ account: 'stranger@tum-blockchain.com', role: 'member' }] })
    const w = world({ platforms: [mock], members: [member(2)], rules: [rule('mock', 'default', '*', 'member')] })
    w.edit.insert(member(1))
    w.settle()
    const result = await w.reconciler.processLifecycleQueue()
    assert.deepEqual(actionsOf(w, result.run.id).map((a) => a.member_id), [1])
  })

  test('processing the same changes again does nothing', async () => {
    const mock = mockPlatform()
    const github = mockPlatform({ id: 'github', identityKey: 'externalHandle' })
    const w = world({ platforms: [mock, github], rules: [rule('mock', 'default', '*', 'member'), rule('github', 'default', '*', 'member')], env: ON('mock') })
    w.edit.insert(member(1))
    w.settle()
    await w.reconciler.processLifecycleQueue()
    const actionsBefore = w.runs.actions.length
    const again = await w.reconciler.processLifecycleQueue()
    assert.equal(again.run, null)
    const direct = await w.reconciler.reconcileMembers([1], { trigger: 'manual', startedBy: MANAGER })
    assert.equal(direct.run, null, 'the waiting GitHub approval is already queued')
    assert.equal(w.runs.actions.length, actionsBefore)
    assert.equal(mock.state.writes.length, 1)
  })

  test('a change waits until it has settled', async () => {
    const mock = mockPlatform()
    const w = world({ platforms: [mock], rules: [rule('mock', 'default', '*', 'member')] })
    w.edit.insert(member(1))
    w.advance(LIFECYCLE_SETTLE_MS - MINUTE)
    const early = await w.reconciler.processLifecycleQueue()
    assert.deepEqual([early.run, early.waiting], [null, 1])
    assert.deepEqual(await w.reconciler.queueSummary(), { pending: 1, ready: 0, waiting: 1 })
    w.advance(MINUTE)
    assert.deepEqual(await w.reconciler.queueSummary(), { pending: 1, ready: 1, waiting: 0 })
    assert.ok((await w.reconciler.processLifecycleQueue()).run)
  })

  test('a change merged in while it was being planned keeps the event queued for the next cycle', async () => {
    const mock = mockPlatform()
    const w = world({ platforms: [mock], rules: [rule('mock', 'default', '*', 'member'), rule('mock', 'governance_role', 'board_member', 'admin')] })
    w.edit.insert(member(1))
    w.settle()
    // Someone edits the member while the processor is reading.
    w.hooks.beforeLoad = () => { w.advance(1000); w.edit.update(1, { Role: 'Board Member' }) }
    const first = await w.reconciler.processLifecycleQueue()
    assert.deepEqual(first.events, { processed: 0, requeued: 1 })
    assert.equal(w.events.events[0].processed_at, null, 'not marked processed over the newer change')
    assert.equal(w.events.events[0].run_id, first.run.id)
    w.settle()
    const second = await w.reconciler.processLifecycleQueue()
    assert.equal(second.events.processed, 1)
    // The edit landed before the first plan read the members, so that plan already
    // has the admin role: the second cycle only confirms it, without a new run.
    assert.equal(second.run, null)
    assert.equal(actionsOf(w, first.run.id).at(-1).role, 'admin')
    assert.equal(w.events.events[0].run_id, first.run.id)
  })

  test('a change that lands after the plan read the members is planned next cycle', async () => {
    const mock = mockPlatform()
    const w = world({ platforms: [mock], rules: [rule('mock', 'default', '*', 'member'), rule('mock', 'governance_role', 'board_member', 'admin')] })
    w.edit.insert(member(1))
    w.settle()
    const plan = w.orchestrator.planRun
    w.orchestrator.planRun = async (input) => {
      const result = await plan(input)
      w.advance(1000)
      w.edit.update(1, { Role: 'Board Member' })
      return result
    }
    const first = await w.reconciler.processLifecycleQueue()
    w.orchestrator.planRun = plan
    assert.deepEqual(actionsOf(w, first.run.id).map((a) => a.role), ['member'])
    assert.deepEqual(first.events, { processed: 0, requeued: 1 })
    w.advance(LIFECYCLE_SETTLE_MS)
    const second = await w.reconciler.processLifecycleQueue()
    assert.equal(second.superseded, 1, 'the plan made from the older data is cancelled')
    assert.deepEqual(actionsOf(w, second.run.id).map((a) => [a.action, a.role]), [['grant', 'admin']])
  })

  test('a platform that cannot be read keeps the change queued; next cycle plans only what is missing', async () => {
    const github = mockPlatform({ id: 'github', identityKey: 'externalHandle' })
    const flaky = mockPlatform({ id: 'flaky', failReads: true })
    const w = world({ platforms: [github, flaky], rules: [rule('github', 'default', '*', 'member'), rule('flaky', 'default', '*', 'member')] })
    w.edit.insert(member(1))
    w.settle()
    const first = await w.reconciler.processLifecycleQueue()
    assert.deepEqual(first.platforms.map((p) => [p.platformId, p.status]), [['github', 'planned'], ['flaky', 'failed']])
    assert.deepEqual(first.events, { processed: 0, requeued: 1 })
    // A manager rejects the GitHub change in the meantime.
    const [githubAction] = actionsOf(w, first.run.id)
    await w.orchestrator.decideAction(githubAction.id, 'reject', decider(MANAGER))

    flaky.state.failReads = false
    w.advance(LIFECYCLE_SETTLE_MS)
    const second = await w.reconciler.processLifecycleQueue()
    assert.deepEqual(summary(actionsOf(w, second.run.id)), [['flaky', 'grant', 'm1@tum-blockchain.com', 'auto', 'approved']])
    assert.equal(second.superseded, 0, 'the first run planned the same change, so nothing is stale')
    assert.equal(w.events.events[0].run_id, second.run.id)
  })

  test('a processor that died holding a claim does not block the change for good', async () => {
    const mock = mockPlatform()
    const w = world({ platforms: [mock], rules: [rule('mock', 'default', '*', 'member')] })
    w.edit.insert(member(1))
    w.settle()
    await w.events.claim([1], w.clock.now.toISOString(), new Date(0).toISOString())
    assert.equal((await w.reconciler.processLifecycleQueue()).run, null, 'still held')
    w.advance(LIFECYCLE_CLAIM_EXPIRES_MS + MINUTE)
    assert.ok((await w.reconciler.processLifecycleQueue()).run)
  })

  test('manual platforms: a joiner gets a grant task, a leaver a removal task, other edits none', async () => {
    const whatsapp = mockPlatform({ id: 'whatsapp', mode: 'manual', roles: [{ id: 'member', label: 'M', privileged: false }] })
    const w = world({ platforms: [whatsapp], rules: [rule('whatsapp', 'default', '*', 'member')] })
    w.edit.insert(member(1))
    w.settle()
    const joined = await w.reconciler.processLifecycleQueue()
    assert.deepEqual(summary(actionsOf(w, joined.run.id)), [['whatsapp', 'grant', 'm1@tum-blockchain.com', 'manual', 'open']])
    await w.orchestrator.completeManualAction(w.runs.actions[0].id, { memberId: MANAGER })

    w.advance(MINUTE)
    w.edit.update(1, { GitHub: 'renamed-gh' })
    w.settle()
    assert.equal((await w.reconciler.processLifecycleQueue()).run, null, 'still has the same access')

    w.advance(MINUTE)
    w.edit.update(1, { Status: 'Left' })
    w.settle()
    const left = await w.reconciler.processLifecycleQueue()
    assert.deepEqual(summary(actionsOf(w, left.run.id)), [['whatsapp', 'revoke', 'm1@tum-blockchain.com', 'manual', 'open']])
    assert.equal(whatsapp.state.writes.length, 0)
  })

  test('a joiner reconciled directly takes their queued insert with them', async () => {
    const mock = mockPlatform()
    const w = world({ platforms: [mock], rules: [rule('mock', 'default', '*', 'member')] })
    w.edit.insert(member(1))
    const joiner = await w.reconciler.reconcileMembers([1], { trigger: 'joiner', startedBy: 145 })
    assert.deepEqual([joiner.run.trigger, joiner.run.started_by], ['joiner', 145])
    assert.equal(w.events.events[0].run_id, joiner.run.id)
    w.settle()
    assert.equal((await w.reconciler.processLifecycleQueue()).run, null, 'the queue has nothing left')
  })
})

describe('Approve all for this member', () => {
  test('approves only that member’s removals, one by one', async () => {
    const mock = mockPlatform({ accounts: [{ account: 'm1@tum-blockchain.com', role: 'member' }, { account: 'm2@tum-blockchain.com', role: 'member' }] })
    const github = mockPlatform({ id: 'github', identityKey: 'externalHandle', accounts: [{ account: 'm1-gh', role: 'member' }] })
    const other = mockPlatform({ id: 'other' })
    const w = world({
      platforms: [mock, github, other],
      members: [member(1), member(2)],
      rules: [rule('mock', 'default', '*', 'member'), rule('github', 'default', '*', 'member'), rule('other', 'governance_role', 'board_member', 'admin')],
    })
    // Member 1 leaves; member 2 becomes a board member (a privileged grant) and also leaves "mock".
    w.edit.update(1, { Status: 'Left' })
    w.edit.update(2, { Role: 'Board Member' })
    w.settle()
    await w.reconciler.processLifecycleQueue()

    const result = await w.orchestrator.approveMemberRevokes(1, decider(MANAGER))
    assert.deepEqual(result.approved.map((a) => [a.platform_id, a.identifier]).sort(), [['github', 'm1-gh'], ['mock', 'm1@tum-blockchain.com']])
    assert.deepEqual(result.refused, [])
    const othersStillWaiting = w.runs.actions.filter((a) => a.member_id === 2)
    assert.ok(othersStillWaiting.length > 0 && othersStillWaiting.every((a) => a.status === 'pending_approval'))
  })

  test('never approves the member’s own privileged access, which is not a removal', async () => {
    const other = mockPlatform({ id: 'other', accounts: [{ account: 'm2@tum-blockchain.com', role: 'member' }] })
    const stray = mockPlatform({ id: 'stray', accounts: [{ account: 'm2@tum-blockchain.com', role: 'member' }] })
    const w = world({
      platforms: [other, stray],
      members: [member(2)],
      rules: [rule('other', 'default', '*', 'member'), rule('other', 'governance_role', 'board_member', 'admin')],
    })
    w.edit.update(2, { Role: 'Board Member' })
    w.settle()
    await w.reconciler.processLifecycleQueue()
    const result = await w.orchestrator.approveMemberRevokes(2, decider(2))
    assert.deepEqual(result.approved.map((a) => [a.platform_id, a.action]), [['stray', 'revoke']])
    const promotion = w.runs.actions.find((a) => a.platform_id === 'other')
    assert.deepEqual([promotion.action, promotion.status], ['update', 'pending_approval'])
    await assert.rejects(w.orchestrator.decideAction(promotion.id, 'approve', decider(2)), (e) => e.code === 'self_approval')
  })
})
