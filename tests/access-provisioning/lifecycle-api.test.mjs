// The lifecycle API's guards, with the reconciler and orchestrator replaced.
// No platform or database is reached.
import assert from 'node:assert/strict'
import * as crypto from 'node:crypto'
import test from 'node:test'

import { load } from '../helpers/load-ts-module.mjs'
import { loadProvisioningModule } from './contract.helper.mjs'

const platforms = load('lib/accessOverview.ts')
const shared = load('lib/accessProvisioningRuns.ts')
const { LIFECYCLE_SETTLE_MS } = loadProvisioningModule('lifecycle.ts')
const { createSupabaseMemberEventStore } = loadProvisioningModule('lifecycleStore.ts')

class AccessOverviewError extends Error {
  constructor(message, status) {
    super(message)
    this.status = status
  }
}
class ProvisioningRunError extends Error {
  constructor(message, status, code) {
    super(message)
    this.status = status
    this.code = code
  }
}

let session, adminTouched, calls
const sessionClient = { name: 'session' }
const adminClient = { name: 'admin' }

const runsModule = load('lib/server/accessProvisioningRuns.ts', {
  'server-only': {},
  'next/server': { NextResponse: { json: Response.json } },
  '@/lib/accessOverview': platforms,
  '@/lib/accessProvisioningRuns': shared,
  '@/lib/server/access-provisioning': {
    createInMemorySecretProvider: () => ({}),
    defaultAdapterRegistry: {},
    getAccessVaultAdminClient: () => null,
  },
  '@/lib/server/access-provisioning/policy': { normalizeGitHubHandle: (value) => value },
  '@/lib/server/access-provisioning/desired': { loadDesiredAccessState: async () => ({ rules: [], grants: [] }) },
  '@/lib/server/access-provisioning/orchestrator': {
    ProvisioningRunError,
    createProvisioningOrchestrator: (deps) => ({
      approveMemberRevokes: async (memberId, decider) => {
        calls.push(['approve-all', memberId, decider.memberId, deps.store.client.name])
        return { approved: [{ id: 'a' }], refused: [] }
      },
    }),
  },
  '@/lib/server/access-provisioning/runStore': {
    ACTION_STATUSES: [],
    RunStoreError: class extends Error {},
    createSupabaseRunStore: (client) => ({ client }),
  },
  '@/lib/server/accessOverview': {
    AccessOverviewError,
    OVERVIEW_MEMBER_COLUMNS: 'id',
    createVaultSecrets: () => ({}),
    invalidateAccessChecks: (id) => calls.push(['invalidate', id]),
    requireAccessOverviewSession: async () => {
      if (session.denied)
        throw new AccessOverviewError('Only the Head of IT, President and Vice President can open this page.', 403)
      return { client: sessionClient, signedIn: session.signedIn }
    },
  },
  '@/lib/server/requestMember': {
    getRequestMember: async () => ({ member: { id: 145, 'TBC Email': 'me@tum-blockchain.com' } }),
  },
  '@/lib/server/supabaseAdmin': {
    getSupabaseAdminClient: () => {
      adminTouched = true
      return adminClient
    },
  },
})

const lifecycleModule = load('lib/server/accessProvisioningLifecycle.ts', {
  'server-only': {},
  'node:crypto': crypto,
  '@/lib/accessOverview': platforms,
  '@/lib/server/access-provisioning/lifecycle': {
    createAccessReconciler: (deps) => ({
      processLifecycleQueue: async ({ startedBy }) => {
        calls.push(['process', startedBy, deps.events.client.name])
        return { run: { platform_ids: ['github'] }, execution: { succeeded: 1 }, events: { processed: 1, requeued: 0 } }
      },
      reconcileMembers: async (ids, options) => {
        calls.push(['reconcile', [...ids], options.trigger, options.startedBy])
        return { run: null, execution: null }
      },
      queueSummary: async () => {
        calls.push(['summary', deps.events.client.name])
        return { pending: 2, ready: 1, waiting: 1 }
      },
    }),
  },
  '@/lib/server/access-provisioning/lifecycleStore': { createSupabaseMemberEventStore: (client) => ({ client }) },
  '@/lib/server/access-provisioning/orchestrator': { ProvisioningRunError },
  '@/lib/server/accessOverview': {
    AccessOverviewError,
    OVERVIEW_MEMBER_COLUMNS: 'id',
    invalidateAccessChecks: (id) => calls.push(['invalidate', id]),
  },
  '@/lib/server/accessProvisioningRuns': runsModule,
  '@/lib/server/supabaseAdmin': {
    getSupabaseAdminClient: () => {
      adminTouched = true
      return adminClient
    },
  },
})

const route = (file) =>
  load(file, {
    '@/lib/server/accessProvisioningRuns': runsModule,
    '@/lib/server/accessProvisioningLifecycle': lifecycleModule,
  })
const processRoute = route('app/api/access-provisioning/lifecycle/process/route.ts')
const summaryRoute = route('app/api/access-provisioning/lifecycle/route.ts')
const approveRoute = route('app/api/access-provisioning/members/[id]/approve-revokes/route.ts')

const SECRET = 'cron-test-secret-0123456789'
const request = (method, authorization) =>
  new Request('http://localhost/api/access-provisioning/lifecycle/process', {
    method,
    headers: authorization === undefined ? {} : { Authorization: authorization },
  })

test.beforeEach(() => {
  session = { signedIn: true, denied: false }
  adminTouched = false
  calls = []
  process.env.CRON_SECRET = SECRET
})
test.after(() => {
  delete process.env.CRON_SECRET
})

test('the cron secret is compared in constant time and refused when missing or wrong', () => {
  const { hasCronSecret } = lifecycleModule
  assert.equal(hasCronSecret(request('GET', `Bearer ${SECRET}`)), true)
  for (const header of [
    undefined,
    '',
    `Bearer ${SECRET}x`,
    `bearer ${SECRET}`,
    SECRET,
    'Bearer ',
    `Bearer ${SECRET.slice(0, -1)}`,
  ]) {
    assert.equal(hasCronSecret(request('GET', header)), false, String(header))
  }
  assert.equal(hasCronSecret(request('GET', 'Bearer '), ''), false, 'no secret configured')
  assert.equal(hasCronSecret(request('GET', 'Bearer undefined'), ''), false)
  assert.equal(hasCronSecret(request('GET', 'Bearer '), '   '), false)
})

test('cron: a missing or wrong secret is rejected before anything is touched', async () => {
  for (const method of ['GET', 'POST']) {
    for (const header of [`Bearer wrong`, 'Basic abc', '']) {
      const response = await processRoute[method](request(method, header))
      assert.equal(response.status, 401, `${method} ${header}`)
      assert.equal(response.headers.get('cache-control'), 'private, no-store')
    }
  }
  const response = await processRoute.GET(request('GET'))
  assert.equal(response.status, 401)
  delete process.env.CRON_SECRET
  assert.equal((await processRoute.GET(request('GET', 'Bearer '))).status, 401, 'no secret set: always refused')
  assert.equal(adminTouched, false)
  assert.deepEqual(calls, [])
})

test('cron: the right secret processes the queue with no starter', async () => {
  const response = await processRoute.GET(request('GET', `Bearer ${SECRET}`))
  assert.equal(response.status, 200)
  assert.deepEqual(calls, [
    ['process', null, 'admin'],
    ['invalidate', 'github'],
  ])
  calls = []
  assert.equal((await processRoute.POST(request('POST', `Bearer ${SECRET}`))).status, 200)
  assert.deepEqual(calls[0], ['process', null, 'admin'])
})

test('a wrong secret never falls back to a manager session', async () => {
  const response = await processRoute.POST(request('POST', 'Bearer wrong'))
  assert.equal(response.status, 401)
  assert.deepEqual(calls, [])
})

test('Process now: a manager with the Platform Access permission, recorded as the starter', async () => {
  const response = await processRoute.POST(request('POST'))
  assert.equal(response.status, 200)
  assert.deepEqual(calls[0], ['process', 145, 'admin'])

  calls = []
  session.denied = true
  assert.equal((await processRoute.POST(request('POST'))).status, 403)
  session.denied = false
  session.signedIn = false
  assert.equal((await processRoute.POST(request('POST'))).status, 403, 'the local dev bypass cannot process')
  assert.deepEqual(calls, [])
})

test('the summary is read through the manager session', async () => {
  const response = await summaryRoute.GET()
  assert.deepEqual(await response.json(), { pending: 2, ready: 1, waiting: 1 })
  assert.deepEqual(calls, [['summary', 'session']])
  session.denied = true
  assert.equal((await summaryRoute.GET()).status, 403)
})

test('Approve all for this member: valid ids only, Platform Access only', async () => {
  const ctx = (id) => ({ params: Promise.resolve({ id }) })
  for (const id of ['0', '-1', '1.5', 'abc', '1 or 1=1', '99999999999999999']) {
    assert.equal(
      (await approveRoute.POST(new Request('http://localhost/x', { method: 'POST' }), ctx(id))).status,
      404,
      id,
    )
  }
  const response = await approveRoute.POST(new Request('http://localhost/x', { method: 'POST' }), ctx('42'))
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), { approved: 1, refused: [] })
  assert.deepEqual(calls, [['approve-all', 42, 145, 'admin']])
  session.denied = true
  assert.equal((await approveRoute.POST(new Request('http://localhost/x', { method: 'POST' }), ctx('42'))).status, 403)
})

test('the UI states the same settle time as the processor', () => {
  assert.equal(shared.LIFECYCLE_SETTLE_MINUTES * 60_000, LIFECYCLE_SETTLE_MS)
})

test('Process now explains what happened', () => {
  const base = {
    run: null,
    actionCount: 0,
    superseded: 0,
    events: { processed: 0, requeued: 0 },
    execution: null,
    notExecuted: 'nothing_to_run',
    waiting: 0,
  }
  assert.equal(shared.describeProcessResult(base), 'Nothing to process yet.')
  assert.equal(
    shared.describeProcessResult({
      ...base,
      run: {},
      actionCount: 3,
      superseded: 1,
      notExecuted: 'nothing_to_run',
      waiting: 2,
    }),
    'Planned 3 changes in one run. 1 older change was replaced. 2 changes are still settling.',
  )
  assert.equal(
    shared.describeProcessResult({
      ...base,
      run: {},
      actionCount: 1,
      execution: { succeeded: 1, failed: 0, skipped: 0 },
      events: { processed: 1, requeued: 1 },
    }),
    'Planned 1 change in one run. 1 done, 0 failed, 0 skipped. 1 member change stays queued for the next cycle.',
  )
})

test('the event store claims, finishes and releases only with compare-and-set filters', async () => {
  const log = []
  const builder = (op, payload) => {
    const entry = { op, payload, filters: [] }
    log.push(entry)
    const chain = {
      eq: (c, v) => (entry.filters.push(['eq', c, v]), chain),
      in: (c, v) => (entry.filters.push(['in', c, [...v]]), chain),
      is: (c, v) => (entry.filters.push(['is', c, v]), chain),
      lt: (c, v) => (entry.filters.push(['lt', c, v]), chain),
      order: () => chain,
      limit: () => chain,
      select: () => chain,
      then: (resolve) => resolve({ data: op === 'update' && payload.processed_at ? [{ id: 'e1' }] : [], error: null }),
    }
    return chain
  }
  const store = createSupabaseMemberEventStore({
    from: (table) => {
      assert.equal(table, 'access_provisioning_member_events')
      return { select: () => builder('select'), update: (patch) => builder('update', patch) }
    },
  })
  await store.claim([7], 'NOW', 'STALE')
  assert.deepEqual(
    log.map((e) => e.filters),
    [
      [
        ['in', 'member_id', [7]],
        ['is', 'processed_at', null],
        ['is', 'claimed_at', null],
      ],
      [
        ['in', 'member_id', [7]],
        ['is', 'processed_at', null],
        ['lt', 'claimed_at', 'STALE'],
      ],
    ],
  )
  log.length = 0
  assert.equal(await store.finish({ id: 'e1', change_count: 3 }, 'run-1', 'NOW'), true)
  assert.deepEqual(log[0].filters, [
    ['eq', 'id', 'e1'],
    ['is', 'processed_at', null],
    ['eq', 'change_count', 3],
  ])
  assert.deepEqual(log[0].payload, {
    processed_at: 'NOW',
    run_id: 'run-1',
    claimed_at: null,
    snapshot_tbc_email: null,
    snapshot_university_email: null,
    snapshot_github: null,
  })
  log.length = 0
  await store.release(['e1'], null)
  assert.deepEqual(
    [log[0].payload, log[0].filters],
    [
      { claimed_at: null },
      [
        ['in', 'id', ['e1']],
        ['is', 'processed_at', null],
      ],
    ],
  )
})
