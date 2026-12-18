// The run API's guards, with the orchestrator replaced. No platform or database is reached.
import assert from 'node:assert/strict'
import test from 'node:test'

import { load } from '../helpers/load-ts-module.mjs'

const platforms = load('lib/accessOverview.ts')
const shared = load('lib/accessProvisioningRuns.ts')

class AccessOverviewError extends Error {
  constructor(message, status) { super(message); this.status = status }
}
class ProvisioningRunError extends Error {
  constructor(message, status, code) { super(message); this.status = status; this.code = code }
}
class RunStoreError extends Error {
  constructor(code, table) { super('store'); this.code = code; this.table = table }
}

let session, adminTouched, vaultTouched, calls, failWith
const sessionClient = { from: () => ({ select: async () => ({ data: [], error: null }) }) }
const fakeOrchestrator = {
  planRun: async (input) => { calls.push(['plan', input]); if (failWith) throw failWith; return { run: { id: 'r' }, actions: [], platforms: [] } },
  executeRun: async (id, by) => { calls.push(['execute', id, by]); if (failWith) throw failWith; return { run: { platform_ids: ['github'] } } },
  cancelRun: async (id, by) => { calls.push(['cancel', id, by]); return { run: {}, cancelledActions: 0 } },
  decideAction: async (id, decision, decider) => { calls.push(['decide', id, decision, decider]); return { id } },
  decideActions: async (ids, decision, decider) => {
    calls.push(['decide-batch', ids, decision, decider])
    return { decided: ids.map((id) => ({ id })), refused: [] }
  },
  completeManualAction: async (id, by) => { calls.push(['done', id, by]); return { id } },
  listActions: async (statuses, options) => { calls.push(['actions', statuses, options]); return [{ id: 'a', status: 'pending_approval' }] },
  listRuns: async () => [{ id: 'r1', status: 'executing' }, { id: 'r2', status: 'planned' }],
  isOwnPrivilegedChange: () => true,
  isStuck: (run) => run.id === 'r1',
}

const server = load('lib/server/accessProvisioningRuns.ts', {
  'server-only': {},
  'next/server': { NextResponse: { json: Response.json } },
  '@/lib/accessOverview': platforms,
  '@/lib/accessProvisioningRuns': shared,
  '@/lib/server/access-provisioning': {
    createInMemorySecretProvider: () => ({}),
    defaultAdapterRegistry: {},
    getAccessVaultAdminClient: () => { vaultTouched = true; return null },
  },
  '@/lib/server/access-provisioning/policy': { normalizeGitHubHandle: (value) => value?.replace(/^@/, '') },
  '@/lib/server/access-provisioning/desired': { loadDesiredAccessState: async () => ({ rules: [], grants: [] }) },
  '@/lib/server/access-provisioning/orchestrator': {
    ProvisioningRunError,
    createProvisioningOrchestrator: (deps) => { calls.push(['create', Boolean(deps.store)]); return fakeOrchestrator },
  },
  '@/lib/server/access-provisioning/overview': {},
  '@/lib/server/access-provisioning/runStore': {
    ACTION_STATUSES: ['pending_approval', 'approved', 'rejected', 'executing', 'succeeded', 'failed', 'skipped', 'open', 'done', 'cancelled'],
    RunStoreError,
    createSupabaseRunStore: (client) => ({ client }),
  },
  '@/lib/server/accessOverview': {
    AccessOverviewError,
    OVERVIEW_MEMBER_COLUMNS: 'id',
    createVaultSecrets: () => ({}),
    invalidateAccessChecks: (id) => calls.push(['invalidate', id]),
    requireAccessOverviewSession: async () => {
      if (session.denied) throw new AccessOverviewError('Only the Head of IT, President and Vice President can open this page.', 403)
      return { client: sessionClient, signedIn: session.signedIn }
    },
  },
  '@/lib/server/requestMember': {
    getRequestMember: async () => ({ member: session.member }),
  },
  '@/lib/server/supabaseAdmin': { getSupabaseAdminClient: () => { adminTouched = true; return session.noAdmin ? null : { admin: true } } },
})

const route = (file) => load(file, { '@/lib/server/accessProvisioningRuns': server })
const runs = route('app/api/access-provisioning/runs/route.ts')
const execute = route('app/api/access-provisioning/runs/[id]/execute/route.ts')
const cancel = route('app/api/access-provisioning/runs/[id]/cancel/route.ts')
const actions = route('app/api/access-provisioning/actions/route.ts')
const decision = route('app/api/access-provisioning/actions/[id]/decision/route.ts')
const batchDecision = route('app/api/access-provisioning/actions/batch-decision/route.ts')
const done = route('app/api/access-provisioning/actions/[id]/done/route.ts')

const ID = '0f8fad5b-d9cb-469f-a165-70867728950e'
const ID2 = '1f8fad5b-d9cb-469f-a165-70867728950e'
const ctx = (id = ID) => ({ params: Promise.resolve({ id }) })
const post = (body) => new Request('http://localhost/api/access-provisioning/runs', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
const MEMBER = { id: 145, 'TBC Email': 'me@tum-blockchain.com', 'University Email': 'me@tum.de', GitHub: '@me-gh' }

const everyWrite = () => [
  runs.POST(post({ platformIds: ['github'] })),
  execute.POST(post({}), ctx()),
  cancel.POST(post({}), ctx()),
  decision.POST(post({ decision: 'approve' }), ctx()),
  batchDecision.POST(post({ actionIds: [ID], decision: 'approve' })),
  done.POST(post({}), ctx()),
]
const everyRead = () => [runs.GET(), actions.GET(new Request('http://localhost/api/access-provisioning/actions'))]

test.beforeEach(() => {
  session = { signedIn: true, member: MEMBER }
  adminTouched = false
  vaultTouched = false
  calls = []
  failWith = null
})

test('without the Platform Access permission, nothing is touched', async () => {
  session.denied = true
  for (const response of await Promise.all([...everyWrite(), ...everyRead()])) {
    assert.equal(response.status, 403)
    assert.equal(response.headers.get('cache-control'), 'private, no-store')
  }
  assert.equal(adminTouched, false)
  assert.equal(vaultTouched, false)
  assert.deepEqual(calls, [])
})

test('the local dev bypass can read but never write', async () => {
  session.signedIn = false
  for (const response of await Promise.all(everyWrite())) assert.equal(response.status, 403)
  assert.equal(adminTouched, false)
  for (const response of await Promise.all(everyRead())) assert.equal(response.status, 200)
  assert.equal(adminTouched, false, 'reads use the session client, so row-level security applies')
})

test('writes use the service-role store after the check and record the signed-in member', async () => {
  const response = await runs.POST(post({ platformIds: ['google-workspace'] }))
  assert.equal(response.status, 201)
  assert.equal(response.headers.get('cache-control'), 'private, no-store')
  assert.equal(adminTouched, true)
  const plan = calls.find(([name]) => name === 'plan')[1]
  assert.deepEqual(JSON.parse(JSON.stringify(plan)), { platformIds: ['google-workspace'], trigger: 'manual', startedBy: 145 })
})

test('plans only known platforms and valid member lists', async () => {
  for (const body of [{}, { platformIds: [] }, { platformIds: ['strapi'] }, { platformIds: 'github' }, { platformIds: ['github'], memberIds: [0] }, { platformIds: ['github'], memberIds: ['1'] }]) {
    assert.equal((await runs.POST(post(body))).status, 400)
  }
  assert.equal(calls.some(([name]) => name === 'plan'), false)
})

test('ids must be UUIDs; decisions must be approve or reject', async () => {
  assert.equal((await execute.POST(post({}), ctx('1 or 1=1'))).status, 404)
  assert.equal((await decision.POST(post({ decision: 'maybe' }), ctx())).status, 400)
  assert.equal((await decision.POST(post({ decision: 'approve' }), ctx())).status, 200)
  const [, , , decider] = calls.find(([name]) => name === 'decide')
  assert.deepEqual(JSON.parse(JSON.stringify(decider)), { memberId: 145, identifiers: ['me@tum-blockchain.com', 'me@tum.de', 'me-gh'] })
})

test('executing a run clears every cached platform check', async () => {
  assert.equal((await execute.POST(post({}), ctx())).status, 200)
  assert.deepEqual(calls.filter(([name]) => name === 'invalidate'), [['invalidate', undefined]], 'every platform is checked again, not only the run\'s')
})

test('known errors keep their status; unknown errors hide their details', async () => {
  failWith = new ProvisioningRunError('This run is closed.', 409, 'run_closed')
  let response = await execute.POST(post({}), ctx())
  assert.equal(response.status, 409)
  assert.deepEqual(await response.json(), { error: 'This run is closed.', code: 'run_closed' })
  failWith = new Error('relation "access_provisioning_runs" secret details')
  response = await runs.POST(post({ platformIds: ['github'] }))
  assert.equal(response.status, 500)
  assert.equal(JSON.stringify(await response.json()).includes('secret'), false)
})

test('action lists validate the status filter and flag self-approval', async () => {
  assert.equal((await actions.GET(new Request('http://localhost/x?status=pending_approval,bogus'))).status, 400)
  const response = await actions.GET(new Request('http://localhost/x?status=pending_approval'))
  const body = await response.json()
  assert.deepEqual(body.actions, [{ id: 'a', status: 'pending_approval', approvalBlocked: 'self_approval' }])
})

test('a missing service-role key fails closed', async () => {
  session.noAdmin = true
  const response = await runs.POST(post({ platformIds: ['github'] }))
  assert.equal(response.status, 503)
  assert.equal(calls.some(([name]) => name === 'plan'), false)
})

test('runs say whether they are stuck, so a stopped run can be cancelled', async () => {
  const body = await (await runs.GET()).json()
  assert.deepEqual(body.runs.map((run) => [run.id, run.stuck]), [['r1', true], ['r2', false]])
})

test('interrupted changes can be listed, newest first', async () => {
  assert.equal((await actions.GET(new Request('http://localhost/x?status=failed&errorCode=Bad-Code'))).status, 400)
  const response = await actions.GET(new Request('http://localhost/x?status=failed&errorCode=interrupted'))
  assert.equal(response.status, 200)
  const [, statuses, options] = calls.find(([name]) => name === 'actions')
  assert.deepEqual(JSON.parse(JSON.stringify([statuses, options])), [['failed'], { errorCode: 'interrupted', newestFirst: true, limit: 50 }])
})

test("one run's change log lists every change of that run, whatever its status", async () => {
  assert.equal((await actions.GET(new Request('http://localhost/x?runId=not-a-run'))).status, 404)
  const response = await actions.GET(new Request(`http://localhost/x?runId=${ID.toUpperCase()}`))
  assert.equal(response.status, 200)
  const [, statuses, options] = calls.findLast(([name]) => name === 'actions')
  assert.deepEqual(JSON.parse(JSON.stringify(statuses)), ['pending_approval', 'approved', 'rejected', 'executing', 'succeeded', 'failed', 'skipped', 'open', 'done', 'cancelled'])
  assert.deepEqual(JSON.parse(JSON.stringify(options)), { runId: ID, limit: 1000 })
})

test('a run with failures names the platform and the reason, never platform text', () => {
  const name = (id) => ({ vaultwarden: 'Vaultwarden', vercel: 'Vercel' })[id] ?? id
  assert.deepEqual(JSON.parse(JSON.stringify(shared.describeExecuteResult([{ succeeded: 2, failed: 0, skipped: 0, blocked: [] }], name))), { ok: true, message: '2 done.' })
  const failed = shared.describeExecuteResult([
    {
      succeeded: 1,
      failed: 2,
      skipped: 0,
      blocked: [],
      changes: [
        { id: 'a', platformId: 'vaultwarden', identifier: 'x', status: 'failed', errorCode: 'platform_rejected' },
        { id: 'b', platformId: 'vaultwarden', identifier: 'y', status: 'failed', errorCode: 'platform_rejected' },
        { id: 'c', platformId: 'vaultwarden', identifier: 'z', status: 'succeeded', errorCode: null },
      ],
    },
    { succeeded: 0, failed: 0, skipped: 0, blocked: [{ platformId: 'vercel', reason: 'diff_failed' }] },
  ], name)
  assert.deepEqual(JSON.parse(JSON.stringify(failed)), {
    ok: false,
    message: '1 done, 2 failed.',
    detail: 'Vaultwarden: the platform rejected the request · Vercel could not be read, nothing ran',
  })
})

test('batch decisions validate ids and decisions, deduplicate, and format outcomes', async () => {
  for (const body of [{}, { actionIds: [], decision: 'approve' }, { actionIds: ['not-a-uuid'], decision: 'approve' }, { actionIds: [ID], decision: 'maybe' }]) {
    assert.equal((await batchDecision.POST(post(body))).status, 400)
  }
  assert.equal(calls.some(([name]) => name === 'decide-batch'), false)

  const response = await batchDecision.POST(post({ actionIds: [ID.toUpperCase(), ID2, ID], decision: 'approve' }))
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), { decidedIds: [ID, ID2], refused: [] })
  const [, ids, chosen, decider] = calls.find(([name]) => name === 'decide-batch')
  assert.deepEqual(JSON.parse(JSON.stringify([ids, chosen, decider.memberId])), [[ID, ID2], 'approve', 145])

  assert.deepEqual(JSON.parse(JSON.stringify(shared.describeBatchDecisionResult('approve', 2, { decidedIds: [ID, ID2], refused: [] }))), {
    ok: true,
    message: '2 changes approved.',
  })
  assert.deepEqual(JSON.parse(JSON.stringify(shared.describeBatchDecisionResult('approve', 3, { decidedIds: [ID, ID2], refused: [{ id: 'x', code: 'self_approval' }] }))), {
    ok: true,
    message: '2 of 3 changes approved; 1 other could not be approved.',
  })
  assert.deepEqual(JSON.parse(JSON.stringify(shared.describeBatchDecisionResult('approve', 1, { decidedIds: [], refused: [{ id: ID, code: 'not_pending' }] }))), {
    ok: false,
    message: 'None of the selected changes could be approved.',
  })
})

test('runEvents notifies subscribers only for finished or cancelled runs', () => {
  const runEvents = load('app/dashboard/tabs/access-overview/runEvents.ts')
  const seen = []
  const unsubscribe = runEvents.subscribeClosedRuns((ids) => seen.push([...ids]))
  runEvents.notifyRunsLoaded([{ id: 'r-planned', status: 'planned' }, { id: 'r-exec', status: 'executing' }])
  assert.deepEqual(seen, [])
  runEvents.notifyRunsLoaded([
    { id: 'r-planned', status: 'planned' },
    { id: 'r-done', status: 'finished' },
    { id: 'r-cancel', status: 'cancelled' },
  ])
  assert.deepEqual(seen, [['r-done', 'r-cancel']])
  unsubscribe()
  runEvents.notifyRunsLoaded([{ id: 'r-after', status: 'finished' }])
  assert.deepEqual(seen, [['r-done', 'r-cancel']])
})

test('running changes tells the platform checks to refresh', () => {
  const runEvents = load('app/dashboard/tabs/access-overview/runEvents.ts')
  let refreshed = 0
  const unsubscribe = runEvents.subscribeChangesRan(() => { refreshed += 1 })
  runEvents.notifyChangesRan()
  assert.equal(refreshed, 1)
  unsubscribe()
  runEvents.notifyChangesRan()
  assert.equal(refreshed, 1)
})
