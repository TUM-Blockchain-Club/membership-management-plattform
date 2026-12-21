// Recruiting workspace API (E2): the real route handlers and read-model builders, with only the
// access guard, RPC wrappers and the service-role client replaced. Synthetic data only.
import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import vm from 'node:vm'

const require = createRequire(import.meta.url)
const ts = require('typescript')
const testEnv = {}

function load(file, deps = {}) {
  const exports = {}
  const code = ts.transpileModule(readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  vm.runInNewContext(code, {
    exports, Response, Request, URL, console, Error, Promise, process: { env: testEnv },
    require: (id) => { if (!(id in deps)) throw new Error(`Unexpected dependency ${id}`); return deps[id] },
  })
  return exports
}

const nextServer = { NextResponse: { json: (body, init) => Response.json(body, init) } }
const constants = load('lib/recruiting/constants.ts')
const knockouts = load('lib/recruiting/knockouts.ts')
const rubric = load('lib/recruiting/rubric.ts')
const VIEWER = 990001
const OTHER = 990002

// --- Guard and RPC stubs ----------------------------------------------------------------------
const state = { guard: 'ok', calls: [], rpcResult: { ok: true }, views: new Map(), cv: null, existingByEmail: null, signed: [] }
const recruitingErrorResponse = (status, error, message, field) => Response.json({ ok: false, error, message, ...(field ? { field } : {}) }, { status })
const statusForRecruitingError = (error) => ({ forbidden: 403, not_found: 404, conflict: 409, duplicate_email: 409 })[error] ?? 400

function makeDb() {
  return {
    storage: { from: () => ({ createSignedUrl: async (path, seconds, options) => { state.signed.push({ path, seconds, options }); return { data: { signedUrl: `https://storage.invalid/${path}?download=${options?.download ?? ''}` }, error: null } } }) },
    from(table) {
      const filters = []
      let operation = 'select'
      let payload
      const run = () => {
        if (table === 'recruiting_applications') {
          if (filters.some(([key]) => key === 'email_normalized')) return { data: state.existingByEmail, error: null }
          return { data: state.cv, error: null }
        }
        if (table !== 'recruiting_saved_views') return { data: null, error: null }
        const id = filters.find(([key]) => key === 'id')?.[1]
        const owner = filters.find(([key]) => key === 'owner_member_id')?.[1]
        const view = state.views.get(id)
        const owned = view && (owner === undefined || view.owner_member_id === owner)
        if (operation === 'update') { if (!owned) return { data: null, error: null }; Object.assign(view, payload); return { data: view, error: null } }
        if (operation === 'delete') { if (!owned) return { data: [], error: null }; state.views.delete(id); return { data: [{ id }], error: null } }
        if (operation === 'insert') { const row = { id: 'new', ...payload }; return { data: row, error: null } }
        return { data: view ?? null, error: null }
      }
      const query = {
        select: () => query, eq: (key, value) => { filters.push([key, value]); return query }, order: () => query, or: () => query, in: () => query, limit: () => query,
        update: (value) => { operation = 'update'; payload = value; return query },
        delete: () => { operation = 'delete'; return query },
        insert: (value) => { operation = 'insert'; payload = value; return query },
        maybeSingle: async () => run(), single: async () => run(),
        then: (resolve, reject) => Promise.resolve(run()).then(resolve, reject),
      }
      return query
    },
  }
}

const access = {
  requireRecruitingApi: async () => {
    if (state.guard === 'signed_out') return { ok: false, response: recruitingErrorResponse(401, 'unauthorized', 'Sign in.') }
    if (state.guard === 'forbidden') return { ok: false, response: recruitingErrorResponse(403, 'forbidden', 'No.') }
    return { ok: true, access: { member: { id: VIEWER }, capabilities: { access: true }, bookingUrl: null, db: makeDb() } }
  },
  recruitingErrorResponse,
  statusForRecruitingError,
}
const db = {
  pickSelectedCycle: (cycles, requested) => cycles.find((cycle) => cycle.id === requested) ?? cycles[0] ?? null,
  listCycles: async () => [],
  getRecruitingDb: () => makeDb(),
  RecruitingSetupError: class extends Error {},
  RecruitingDbError: class extends Error {},
  setBookingUrl: async (actor, url) => { state.calls.push(['setBookingUrl', actor, url]); return { ok: true, booking_url: url } },
  addNote: async (actor, id, body) => { state.calls.push(['addNote', actor, id, body]); return state.rpcResult.ok ? { ok: true, note: { id: 'n1', body } } : state.rpcResult },
  togglePotential: async (actor, id) => { state.calls.push(['togglePotential', actor, id]); return state.rpcResult.ok ? { ok: true, marked: true } : state.rpcResult },
  addManualApplication: async (args) => { state.calls.push(['addManualApplication', args]); return state.rpcResult.ok ? { ok: true, application_id: 'a1', reference: 'TBC-X', cycle_id: args.cycleId } : state.rpcResult },
}

const queries = load('lib/server/recruiting/queries.ts', {
  'server-only': {}, react: { cache: (fn) => fn }, 'next/server': nextServer,
  '@/app/dashboard/lib/memberUtils': { getPictureUrl: (value) => value ?? null },
  '@/lib/recruiting/formDefinition': { getFormDefinition: () => null },
  '@/lib/recruiting/knockouts': knockouts, '@/lib/recruiting/rubric': rubric, '@/lib/recruiting/constants': constants,
  './access': access, './db': db,
})
const routeDeps = {
  '@/lib/server/recruiting/mail/cvCheck': {
    prepareApplicationCv: async (id) => { state.calls.push(['prepare', id]); return { ok: true, processed: 1 } },
  },
  'next/server': nextServer, '@/lib/recruiting/constants': constants, '@/lib/server/recruiting/access': access,
  '@/lib/server/recruiting/db': db, '@/lib/server/recruiting/queries': queries,
  '@/app/dashboard/tabs/recruiting/booking-link/bookingUrl': load('app/dashboard/tabs/recruiting/booking-link/bookingUrl.ts', { '@/lib/recruiting/constants': constants }),
  'node:crypto': { randomUUID: () => '00000000-0000-4000-8000-000000000001' },
}
const route = (file) => load(file, routeDeps)
const json = (url, method, body) => new Request(`http://localhost${url}`, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
const params = (value) => ({ params: Promise.resolve(value) })
const APP = '0f8b6c1e-2d3a-4b5c-8d9e-0a1b2c3d4e5f'
const reset = () => { state.guard = 'ok'; state.calls = []; state.rpcResult = { ok: true }; state.existingByEmail = null; state.signed = [] }

// --- Read models ------------------------------------------------------------------------------
const scores = (value) => ({ motivation: value, blockchain: value, proof_of_work: value, initiative: value, department_fit: value })
const review = (reviewer, state, value = 3, recommendation = 'yes') =>
  ({ application_id: APP, reviewer_member_id: reviewer, state, scores: state === 'submitted' ? scores(value) : {}, recommendation: state === 'submitted' ? recommendation : null, kind: 'board' })

test('review aggregates stay hidden until the viewer reviewed or skipped', () => {
  const others = [review(OTHER, 'submitted', 4, 'strong_yes'), review(990003, 'submitted', 2, 'no')]
  const hidden = queries.summarizeReviews(others, VIEWER)
  assert.deepEqual({ ...hidden }, { review_count: 2, my_review_state: null, average_score: null, recommendation_tally: null })
  const skipped = queries.summarizeReviews([...others, review(VIEWER, 'skipped')], VIEWER)
  assert.equal(skipped.review_count, 2)
  assert.equal(skipped.my_review_state, 'skipped')
  assert.equal(skipped.average_score, 3)
  assert.deepEqual({ ...skipped.recommendation_tally }, { strong_no: 0, no: 1, yes: 0, strong_yes: 1 })
  const reviewed = queries.summarizeReviews([...others, review(VIEWER, 'submitted', 3)], VIEWER)
  assert.equal(reviewed.review_count, 3)
  assert.equal(reviewed.average_score, 3)
  // AI reviews (later) never count as board reviews.
  assert.equal(queries.summarizeReviews([{ ...review(OTHER, 'submitted'), kind: 'ai' }], VIEWER).review_count, 0)
})

const listRow = (overrides = {}) => ({
  id: APP, cycle_id: 'sose-2027', reference: 'TBC-S27-AAAAA', submitted_at: '2027-03-20T10:00:00Z', source: 'website', full_name: 'Alex Example',
  email: 'alex@example.invalid', linkedin_url: null, github_url: null, in_munich: true, university: 'TUM', university_other: null, subject: 'Informatics',
  degree: 'Bachelor', degree_other: null, semester: '3', hours_per_week: 10, hackathon_before: false, onboarding_available: true,
  department_ratings: { Research: 4 }, cv_status: 'ok', stage: 'applied', outcome: null, outcome_at: null, final_department: null, owner_member_id: OTHER,
  co_interviewer_member_ids: null, interview_at: null, gmail_thread_id: null, last_outbound_at: null, last_inbound_at: null, follow_up_count: 0,
  next_follow_up_at: null, unresponsive_at: null, updated_at: '2027-03-20T10:00:00Z', ...overrides,
})

test('list items carry marks, pending email state and duplicate names', () => {
  const second = '1f8b6c1e-2d3a-4b5c-8d9e-0a1b2c3d4e5f'
  const items = queries.buildListItems({
    rows: [listRow(), listRow({ id: second, full_name: ' alex  EXAMPLE ' }), listRow({ id: 'x', full_name: 'Someone Else' })],
    reviews: [review(OTHER, 'submitted')],
    marks: [{ application_id: APP, member_id: OTHER, created_at: '2027-03-22T00:00:00Z' }, { application_id: APP, member_id: VIEWER, created_at: '2027-03-21T00:00:00Z' }],
    messages: [
      { application_id: APP, direction: 'out', state: 'sent', created_at: '2027-03-20T00:00:00Z' },
      { application_id: APP, direction: 'out', state: 'failed', created_at: '2027-03-23T00:00:00Z' },
      { application_id: second, direction: 'out', state: 'failed', created_at: '2027-03-20T00:00:00Z' },
      { application_id: second, direction: 'out', state: 'sent', created_at: '2027-03-21T00:00:00Z' },
    ],
    viewerId: VIEWER,
  })
  assert.deepEqual([...items[0].potential_mark_member_ids], [VIEWER, OTHER])
  assert.equal(items[0].pending_message_state, 'failed')
  assert.equal(items[1].pending_message_state, null)
  assert.deepEqual(items.map((item) => item.duplicate_name), [true, true, false])
  assert.deepEqual([...items[0].co_interviewer_member_ids], [])
  assert.equal(items[0].average_score, null)
  assert.equal('withdraw_token_hash' in items[0], false)
  assert.deepEqual([...queries.referencedMemberIds(items)].sort(), [OTHER, VIEWER].sort())
})

test('list items and details normalize legacy department names and default e14 fields', async () => {
  const row = listRow({
    department_ratings: { 'External Affairs': 5, Marketing: 2 },
    final_department: 'External Affairs',
  })
  const [item] = queries.buildListItems({ rows: [row], reviews: [], marks: [], messages: [], viewerId: VIEWER })
  assert.deepEqual({ ...item.department_ratings }, { 'External Relations': 5, Marketing: 2 })
  assert.equal(item.final_department, 'External Relations')
  assert.equal(item.is_test, false)
  assert.equal(item.interviewed_at, null)

  const detail = queries.buildApplicationDetail({
    row: { ...row, motivation_remote: null, answers: {}, privacy_consent_at: null, added_by_member_id: null, outcome_by: null, rejection_reason: null, cv_path: null },
    viewerId: VIEWER, reviews: [], marks: [], notes: [], events: [], messages: [], sameNameCount: 1, members: {},
  })
  assert.deepEqual({ ...detail.department_ratings }, { 'External Relations': 5, Marketing: 2 })
  assert.equal(detail.final_department, 'External Relations')
  assert.equal(detail.is_test, false)
  assert.equal(detail.interviewed_at, null)

  // Graceful 42703 fallback before e14 columns exist.
  const selects = []
  const fallbackDb = {
    from(table) {
      let columns = ''
      const query = {
        select(cols) { columns = cols; selects.push([table, cols]); return query },
        eq() { return query },
        in() { return query },
        order() { return query },
        range() {
          if (table === 'recruiting_applications' && columns.includes('is_test')) {
            return Promise.resolve({ data: null, error: { code: '42703', message: 'column is_test does not exist' } })
          }
          if (table === 'recruiting_applications') return Promise.resolve({ data: [row], error: null })
          return Promise.resolve({ data: [], error: null })
        },
        then(onFulfilled, onRejected) {
          return Promise.resolve({ data: [], error: null }).then(onFulfilled, onRejected)
        },
      }
      return query
    },
  }
  const listed = await queries.listApplicationItems(fallbackDb, 'sose-2027', VIEWER)
  assert.equal(listed.items.length, 1)
  assert.equal(listed.items[0].is_test, false)
  assert.equal(listed.items[0].interviewed_at, null)
  assert.equal(listed.items[0].final_department, 'External Relations')
  assert.ok(selects.some(([t, c]) => t === 'recruiting_applications' && !c.includes('is_test')))
})

test('the detail hides colleagues’ reviews but always returns the viewer’s own', () => {
  const base = { row: { ...listRow(), motivation_remote: null, answers: { stand_out: 'x' }, privacy_consent_at: null, added_by_member_id: null, outcome_by: null, rejection_reason: null, cv_path: 'sose-2027/a.pdf' },
    marks: [], notes: [], events: [], messages: [], sameNameCount: 1, members: {} }
  const reviews = [{ ...review(OTHER, 'submitted'), id: 'r1', cycle_id: 'sose-2027', comment: 'secret' }]
  const hidden = queries.buildApplicationDetail({ ...base, viewerId: VIEWER, reviews })
  assert.equal(hidden.reviews, null)
  assert.equal(hidden.my_review, null)
  assert.equal(hidden.has_cv, true)
  assert.equal(JSON.stringify(hidden).includes('secret'), false)
  const mine = { ...review(VIEWER, 'skipped'), id: 'r2', cycle_id: 'sose-2027', comment: null }
  const visible = queries.buildApplicationDetail({ ...base, viewerId: VIEWER, reviews: [...reviews, mine] })
  assert.equal(visible.reviews.length, 2)
  assert.equal(visible.my_review.id, 'r2')
  assert.equal('cycle_id' in visible.reviews[0], false)
  assert.equal('cv_path' in visible, false) // the panel gets has_cv; bytes only via the signed-URL route
})

test('saved-view bodies are validated', () => {
  assert.equal(queries.parseSavedViewInput({ name: 'Mine', config: { type: 'table' } }).ok, true)
  for (const body of [null, [], { name: '', config: { type: 'table' } }, { name: 'x'.repeat(61), config: { type: 'table' } },
    { name: 'A', config: { type: 'kanban' } }, { name: 'A', shared: 'yes', config: { type: 'board' } }, { name: 'A', config: { type: 'table', blob: 'x'.repeat(21000) } }]) {
    assert.equal(queries.parseSavedViewInput(body).ok, false, JSON.stringify(body)?.slice(0, 60))
  }
  assert.deepEqual({ ...queries.parseSavedViewInput({ shared: true }, true).value }, { shared: true })
})

// --- Routes -----------------------------------------------------------------------------------
test('every route answers 401/403 from the guard before touching data', async () => {
  const cases = [
    ['app/api/recruiting/applications/route.ts', 'GET', [json('/api/recruiting/applications', 'GET')]],
    ['app/api/recruiting/applications/[applicationId]/route.ts', 'GET', [json('/x', 'GET'), params({ applicationId: APP })]],
    ['app/api/recruiting/applications/[applicationId]/notes/route.ts', 'POST', [json('/x', 'POST', { body: 'hi' }), params({ applicationId: APP })]],
    ['app/api/recruiting/applications/[applicationId]/marks/route.ts', 'POST', [json('/x', 'POST'), params({ applicationId: APP })]],
    ['app/api/recruiting/applications/[applicationId]/cv/route.ts', 'GET', [json('/x', 'GET'), params({ applicationId: APP })]],
    ['app/api/recruiting/applications/manual/route.ts', 'POST', [json('/x', 'POST', {})]],
    ['app/api/recruiting/applications/manual/cv-upload-url/route.ts', 'POST', []],
    ['app/api/recruiting/views/route.ts', 'GET', []],
    ['app/api/recruiting/views/route.ts', 'POST', [json('/x', 'POST', {})]],
    ['app/api/recruiting/views/[viewId]/route.ts', 'PATCH', [json('/x', 'PATCH', {}), params({ viewId: APP })]],
    ['app/api/recruiting/views/[viewId]/route.ts', 'DELETE', [json('/x', 'DELETE'), params({ viewId: APP })]],
    ['app/api/recruiting/booking-link/route.ts', 'PUT', [json('/x', 'PUT', { url: null })]],
  ]
  for (const [guard, status] of [['signed_out', 401], ['forbidden', 403]]) {
    reset(); state.guard = guard
    for (const [file, method, args] of cases) {
      const response = await route(file)[method](...args)
      assert.equal(response.status, status, `${method} ${file}`)
      assert.equal((await response.json()).ok, false)
    }
    assert.deepEqual(state.calls, [])
  }
})

test('booking links must be https and only ever change the caller’s own link', async () => {
  reset()
  const put = route('app/api/recruiting/booking-link/route.ts').PUT
  for (const body of [{}, { url: 5 }, { url: 'http://cal.example.invalid/x' }, { url: 'https://nohost' }, { url: 'https://cal.example.invalid/a b' }]) {
    assert.equal((await put(json('/x', 'PUT', body))).status, 400, JSON.stringify(body))
  }
  assert.deepEqual(state.calls, [])
  const ok = await put(json('/x', 'PUT', { url: ' https://cal.example.invalid/me ', member_id: OTHER }))
  assert.equal(ok.status, 200)
  assert.deepEqual(await ok.json(), { ok: true, booking_url: 'https://cal.example.invalid/me' })
  await put(json('/x', 'PUT', { url: null }))
  assert.deepEqual(state.calls, [['setBookingUrl', VIEWER, 'https://cal.example.invalid/me'], ['setBookingUrl', VIEWER, null]])
})

test('notes, marks and manual adds validate input and map RPC errors', async () => {
  reset()
  const notes = route('app/api/recruiting/applications/[applicationId]/notes/route.ts').POST
  assert.equal((await notes(json('/x', 'POST', { body: '   ' }), params({ applicationId: APP }))).status, 400)
  assert.equal((await notes(json('/x', 'POST', { body: 'x'.repeat(5001) }), params({ applicationId: APP }))).status, 400)
  assert.equal((await notes(json('/x', 'POST', { body: 'hi' }), params({ applicationId: 'not-a-uuid' }))).status, 404)
  assert.equal(state.calls.length, 0)
  assert.equal((await notes(json('/x', 'POST', { body: ' Synthetic note ' }), params({ applicationId: APP }))).status, 201)
  assert.deepEqual(state.calls.at(-1), ['addNote', VIEWER, APP, 'Synthetic note'])
  state.rpcResult = { ok: false, error: 'not_found' }
  assert.equal((await route('app/api/recruiting/applications/[applicationId]/marks/route.ts').POST(json('/x', 'POST'), params({ applicationId: APP }))).status, 404)

  reset()
  const manual = route('app/api/recruiting/applications/manual/route.ts').POST
  assert.equal((await manual(json('/x', 'POST', { cycle_id: 'spring', answers: {} }))).status, 400)
  assert.equal((await manual(json('/x', 'POST', { cycle_id: 'sose-2027', answers: [] }))).status, 400)
  assert.equal((await manual(json('/x', 'POST', { cycle_id: 'sose-2027', answers: {}, cv_path: 'sose-2027/stolen.pdf' }))).status, 400)
  assert.equal((await manual(json('/x', 'POST', { cycle_id: 'sose-2027', answers: {}, is_test: 'yes' }))).status, 400)
  assert.equal(state.calls.length, 0)
  state.rpcResult = { ok: false, error: 'duplicate_email' }
  state.existingByEmail = { id: APP }
  const duplicate = await manual(json('/x', 'POST', { cycle_id: 'sose-2027', answers: { full_name: 'A', email: ' Alex@Example.Invalid ' }, cv_path: 'incoming/abc.pdf', is_test: true }))
  assert.equal(duplicate.status, 409)
  const dupBody = await duplicate.json()
  assert.equal(dupBody.error, 'duplicate_email')
  assert.equal(dupBody.existing_application_id, APP)
  assert.equal(state.calls[0][1].actorMemberId, VIEWER)
  assert.equal(state.calls[0][1].cvPath, 'incoming/abc.pdf')
  assert.equal(state.calls[0][1].isTest, true)
})

test('CV URLs are signed for at most ten minutes and only when a CV exists', async () => {
  reset()
  const get = route('app/api/recruiting/applications/[applicationId]/cv/route.ts').GET
  state.cv = null
  assert.equal((await get(json('/x', 'GET'), params({ applicationId: APP }))).status, 404)
  state.cv = { id: APP, full_name: 'Alex Example', cv_path: null, cv_status: 'missing' }
  assert.equal((await get(json('/x', 'GET'), params({ applicationId: APP }))).status, 404)
  state.cv = { ...state.cv, cv_status: 'pending_check', cv_path: 'incoming/source.docx' }
  assert.equal((await get(json('/x', 'GET'), params({ applicationId: APP }))).status, 404)
  state.cv = { id: APP, full_name: 'Alex Example', cv_path: 'sose-2027/a.pdf', cv_status: 'ok' }
  const response = await get(json('/x', 'GET'), params({ applicationId: APP }))
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('cache-control'), 'private, no-store')
  const body = await response.json()
  assert.equal(body.cv_status, 'ok')
  assert.ok(state.signed.every((call) => call.seconds <= 600 && call.path === 'sose-2027/a.pdf'))
  assert.equal(state.signed[1].options.download, 'CV-Alex-Example.pdf')
})

test('only the owner can change or delete a saved view; others’ private views do not exist', async () => {
  reset()
  const viewRoute = route('app/api/recruiting/views/[viewId]/route.ts')
  const id = (n) => `00000000-0000-4000-8000-00000000000${n}`
  state.views = new Map([
    [id(1), { id: id(1), owner_member_id: VIEWER, shared: false, name: 'Mine', config: { type: 'table' } }],
    [id(2), { id: id(2), owner_member_id: OTHER, shared: true, name: 'Shared', config: { type: 'table' } }],
    [id(3), { id: id(3), owner_member_id: OTHER, shared: false, name: 'Private', config: { type: 'table' } }],
  ])
  assert.equal((await viewRoute.PATCH(json('/x', 'PATCH', { name: 'Hijack' }), params({ viewId: id(2) }))).status, 403)
  assert.equal((await viewRoute.DELETE(json('/x', 'DELETE'), params({ viewId: id(2) }))).status, 403)
  assert.equal((await viewRoute.PATCH(json('/x', 'PATCH', { name: 'Hijack' }), params({ viewId: id(3) }))).status, 404)
  assert.equal((await viewRoute.DELETE(json('/x', 'DELETE'), params({ viewId: 'nope' }))).status, 404)
  assert.equal(state.views.get(id(2)).name, 'Shared')
  assert.equal((await viewRoute.PATCH(json('/x', 'PATCH', { config: { type: 'nope' } }), params({ viewId: id(1) }))).status, 400)
  const renamed = await viewRoute.PATCH(json('/x', 'PATCH', { name: 'Renamed', owner_member_id: OTHER }), params({ viewId: id(1) }))
  assert.equal(renamed.status, 200)
  assert.equal(state.views.get(id(1)).name, 'Renamed')
  assert.equal(state.views.get(id(1)).owner_member_id, VIEWER)
  assert.equal((await viewRoute.DELETE(json('/x', 'DELETE'), params({ viewId: id(1) }))).status, 200)
  assert.equal(state.views.has(id(1)), false)
})

test('preview PDF processing requires reviewer access, explicit intent and a single application', async () => {
  reset()
  const post = route('app/api/recruiting/applications/[applicationId]/cv/route.ts').POST
  const call = (id = APP, intent = 'prepare-cv') => post(new Request('http://localhost/cv', {
    method: 'POST', headers: { 'x-recruiting-intent': intent },
  }), params({ applicationId: id }))
  try {
    testEnv.VERCEL_ENV = 'production'
    assert.equal((await call()).status, 404)
    testEnv.VERCEL_ENV = 'preview'
    state.guard = 'forbidden'
    assert.equal((await call()).status, 403)
    state.guard = 'ok'
    assert.equal((await call('bad-id')).status, 400)
    assert.equal((await call(APP, '')).status, 400)
    assert.deepEqual(state.calls, [])
    assert.equal((await call()).status, 200)
    assert.deepEqual(state.calls, [['prepare', APP]])
    assert.deepEqual(state.signed, [])
  } finally {
    delete testEnv.VERCEL_ENV
  }
})
