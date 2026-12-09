import assert from 'node:assert/strict'
import test from 'node:test'
import { load } from './helpers/load-ts-module.mjs'

let session
let vaultTouched
let handlerCalls
let forceError

const client = {
  rpc: async (name) => {
    assert.equal(name, 'can_manage_access_provisioning')
    return { data: session.allowed, error: session.rpcError ?? null }
  },
}

const auth = load('lib/server/joiners/auth.ts', {
  'server-only': {},
  '@/lib/server/requestMember': {
    getRequestMember: async () => ({
      user: session.user,
      member: session.member ?? null,
      isDevBypass: session.bypass === true,
      supabase: client,
      dataClient: client,
    }),
  },
  '@/lib/server/access-provisioning': {
    canManageAccessProvisioning: (m) => m?.leader === true,
  },
  './services': {
    FAKE_DEV_LEADER_MEMBER: { id: 9001, 'TBC Email': 'head.it@tum-blockchain.com' },
    isJoinerFakeModeEnabled: () => false,
  },
})

class FakeJoinerInputError extends Error {
  constructor(message, status = 400) {
    super(message)
    this.status = status
  }
}

const sharedDeps = {
  'next/server': { NextResponse: { json: Response.json } },
  '@/lib/server/joiners/auth': auth,
  '@/lib/server/joiners/services': {
    resolveJoinerServices: async () => {
      vaultTouched = true
      return { domain: 'tum-blockchain.com' }
    },
  },
  '@/lib/server/joiners/preview': {
    JoinerInputError: FakeJoinerInputError,
    previewJoiners: async (input) => {
      handlerCalls.push('preview')
      if (forceError) throw forceError
      if (typeof input.csv !== 'string' || Buffer.byteLength(input.csv, 'utf8') > 1_048_576) {
        throw new FakeJoinerInputError('CSV file is larger than 1 MB.', 400)
      }
      return { semesterJoined: 'SS2027', domain: 'tum-blockchain.com', rows: [], counts: {} }
    },
  },
  '@/lib/server/joiners/processOne': {
    processOneJoiner: async () => {
      handlerCalls.push('process')
      if (forceError) throw forceError
      return { submissionId: 'sub-1', state: 'done' }
    },
    resendJoinerPassword: async () => {
      handlerCalls.push('resend')
      if (forceError) throw forceError
      return { submissionId: 'sub-1', emailSent: true }
    },
  },
}

const previewRoute = load('app/api/joiners/preview/route.ts', sharedDeps)
const processRoute = load('app/api/joiners/process/route.ts', sharedDeps)
const resendRoute = load('app/api/joiners/resend-password/route.ts', sharedDeps)

const jsonReq = (body) =>
  new Request('http://localhost/api/joiners', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  })

test.beforeEach(() => {
  session = { user: { id: 'u1' }, allowed: true, member: { 'TBC Email': 'head.it@tum-blockchain.com' } }
  vaultTouched = false
  handlerCalls = []
  forceError = null
})

test('all three routes reject 401, 403, 503, and non-leader dev bypass BEFORE touching CSV or vault', async () => {
  const routes = [
    [previewRoute, { csv: 'a,b' }],
    [processRoute, { csv: 'a,b', submissionId: 's1', semesterJoined: 'SS2027' }],
    [resendRoute, { submissionId: 's1' }],
  ]

  for (const [route, payload] of routes) {
    session = { user: null }
    assert.equal((await route.POST(jsonReq(payload))).status, 401)
    session = { user: { id: 'u1' }, allowed: false }
    assert.equal((await route.POST(jsonReq(payload))).status, 403)
    session = { user: { id: 'u1' }, allowed: true, rpcError: { message: 'db down' } }
    assert.equal((await route.POST(jsonReq(payload))).status, 503)
    session = { user: null, bypass: true, member: { leader: false } }
    assert.equal((await route.POST(jsonReq(payload))).status, 403)
  }

  assert.equal(vaultTouched, false)
  assert.deepEqual(handlerCalls, [])
})

test('authorized leader gets 200 with Cache-Control: private, no-store on all routes', async () => {
  const r1 = await previewRoute.POST(jsonReq({ csv: 'Submission ID\ns1' }))
  assert.equal(r1.status, 200)
  assert.match(r1.headers.get('cache-control'), /no-store/)

  const r2 = await processRoute.POST(
    jsonReq({ csv: 'Submission ID\ns1', submissionId: 's1', semesterJoined: 'SS2027' }),
  )
  assert.equal(r2.status, 200)
  assert.match(r2.headers.get('cache-control'), /no-store/)

  const r3 = await resendRoute.POST(jsonReq({ submissionId: 's1' }))
  assert.equal(r3.status, 200)
  assert.match(r3.headers.get('cache-control'), /no-store/)
})

test('invalid JSON or oversized CSV returns 400 with a plain message', async () => {
  const badJson = await previewRoute.POST(jsonReq('{not-json'))
  assert.equal(badJson.status, 400)

  const huge = await previewRoute.POST(jsonReq({ csv: 'x'.repeat(1_048_577) }))
  assert.equal(huge.status, 400)
  assert.match((await huge.json()).error, /1 MB/i)
})

test('internal errors return 500 without leaking DB details, passwords, or form answers', async () => {
  forceError = new Error('relation "secret_table" leaked StartingPass999 and +49 170 999')
  const res = await processRoute.POST(
    jsonReq({ csv: 'a,b', submissionId: 's1', semesterJoined: 'SS2027' }),
  )
  assert.equal(res.status, 500)
  const text = await res.text()
  assert.doesNotMatch(text, /secret_table|StartingPass999|\+49 170 999/)
})

test('routes export only POST and maxDuration, never GET/PUT/PATCH/DELETE', () => {
  for (const route of [previewRoute, processRoute, resendRoute]) {
    assert.equal(route.maxDuration, 60)
    assert.deepEqual(
      ['GET', 'PUT', 'PATCH', 'DELETE'].filter((m) => m in route),
      [],
    )
  }
})
