// Route tests for the screening API (E3): GET /api/recruiting/review-queue, GET and PUT
// /api/recruiting/reviews/[applicationId]. The real routes, access guard, db wrappers, scoring and
// knockout modules run; only the request member and the Supabase service client are replaced by an
// in-memory fake. All data is synthetic.
import assert from 'node:assert/strict'
import test from 'node:test'
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import vm from 'node:vm'

const require = createRequire(import.meta.url)
const ts = require('typescript')

const CYCLE = 'wise-2026-27'
const OLD_CYCLE = 'sose-2026'
const BOARD = 1, OTHER_BOARD = 2, THIRD_BOARD = 3, DELEGATE = 10, MEMBER = 11
const A = '00000000-0000-4000-8000-00000000000a' // 1 submitted review (by OTHER_BOARD), 1 skip
const B = '00000000-0000-4000-8000-00000000000b' // no reviews, newest
const C = '00000000-0000-4000-8000-00000000000c' // no reviews, oldest
const D = '00000000-0000-4000-8000-00000000000d' // reviewed by BOARD already
const E = '00000000-0000-4000-8000-00000000000e' // rejected
const F = '00000000-0000-4000-8000-00000000000f' // 2 reviews, oldest of all
const SECRET_COMMENT = 'Synthetic colleague comment that must stay hidden'
const scores = (value) => ({ motivation: value, blockchain: value, proof_of_work: value, initiative: value, department_fit: value })

function makeState() {
  const app = (id, submitted_at, extra = {}) => ({
    cycle_id: CYCLE, id, reference: `TBC-W26-${id.slice(-1).toUpperCase()}`, submitted_at, source: 'website',
    full_name: `Applicant ${id.slice(-1).toUpperCase()}`, email: `${id.slice(-1)}@example.invalid`, linkedin_url: null, github_url: null,
    in_munich: true, motivation_remote: null, university: 'TUM', university_other: null, subject: 'Informatics', degree: 'Bachelor',
    degree_other: null, semester: '3', hours_per_week: 10, hackathon_before: false, onboarding_available: true,
    department_ratings: { Marketing: 3 }, cv_status: 'ok', cv_path: `${CYCLE}/${id}.pdf`, stage: 'applied', outcome: null, outcome_at: null,
    final_department: null, owner_member_id: null, co_interviewer_member_ids: [], interview_at: null, gmail_thread_id: null,
    last_outbound_at: null, last_inbound_at: null, follow_up_count: 0, next_follow_up_at: null, unresponsive_at: null,
    updated_at: submitted_at, answers: { blockchain_connection: `Synthetic essay ${id.slice(-1)}` }, ...extra,
  })
  const review = (application_id, reviewer_member_id, state, extra = {}) => ({
    id: `r-${application_id.slice(-1)}-${reviewer_member_id}`, cycle_id: CYCLE, application_id, reviewer_member_id, kind: 'board', state,
    scores: state === 'submitted' ? scores(3) : {}, recommendation: state === 'submitted' ? 'yes' : null, comment: null,
    submitted_at: '2026-11-02T10:00:00+00:00', created_at: '2026-11-02T10:00:00+00:00', updated_at: '2026-11-02T10:00:00+00:00', ...extra,
  })
  return {
    members_main: [
      { id: BOARD, Name: 'Alex Example', Role: 'Board Member', Department: 'President', Picture: null, booking_url: null },
      { id: OTHER_BOARD, Name: 'Bianca Beispiel', Role: 'Board Member', Department: 'Marketing', Picture: 'https://example.invalid/b.jpg', booking_url: null },
      { id: THIRD_BOARD, Name: 'Chris Muster', Role: 'Board Member', Department: 'Research', Picture: null, booking_url: null },
      { id: DELEGATE, Name: 'Jule Exempel', Role: 'Core Member', Department: 'IT & Development', Picture: null, booking_url: null },
      { id: MEMBER, Name: 'Kai Mockup', Role: 'Core Member', Department: 'Marketing', Picture: null, booking_url: null },
    ],
    admin_assignments: [{ member_id: DELEGATE, scope: 'recruiting' }],
    recruiting_cycles: [
      { id: CYCLE, name: 'Winter 2026/27', opens_at: '2026-10-01T08:00:00+00:00', closes_at: '2099-12-20T22:59:00+00:00', screening_due_at: '2099-12-31T22:59:00+00:00', form_version: 1, automation_enabled: false, created_by: 1, created_at: '2026-09-01T00:00:00+00:00', updated_at: '2026-09-01T00:00:00+00:00' },
      { id: OLD_CYCLE, name: 'Summer 2026', opens_at: '2026-03-01T08:00:00+00:00', closes_at: '2026-04-01T22:59:00+00:00', screening_due_at: '2026-04-15T22:59:00+00:00', form_version: 1, automation_enabled: false, created_by: 1, created_at: '2026-02-01T00:00:00+00:00', updated_at: '2026-02-01T00:00:00+00:00' },
    ],
    recruiting_applications: [
      app(A, '2026-10-03T10:00:00+00:00'),
      app(B, '2026-10-09T10:00:00+00:00', { full_name: 'Applicant C' }),
      app(C, '2026-10-02T10:00:00+00:00'),
      app(D, '2026-10-02T09:00:00+00:00'),
      app(E, '2026-10-01T09:00:00+00:00', { outcome: 'rejected' }),
      app(F, '2026-10-01T10:00:00+00:00'),
    ],
    recruiting_reviews: [
      review(A, OTHER_BOARD, 'submitted', { comment: SECRET_COMMENT, scores: scores(4), recommendation: 'strong_yes' }),
      review(A, THIRD_BOARD, 'skipped'),
      review(D, BOARD, 'submitted'),
      review(F, OTHER_BOARD, 'submitted', { scores: scores(1), recommendation: 'strong_no' }),
      review(F, THIRD_BOARD, 'submitted', { scores: scores(4), recommendation: 'strong_yes' }),
    ],
    recruiting_potential_marks: [{ cycle_id: CYCLE, application_id: B, member_id: OTHER_BOARD }],
    recruiting_messages: [{ cycle_id: CYCLE, application_id: C, direction: 'out', state: 'failed', created_at: '2026-10-05T10:00:00+00:00' }],
  }
}

function fakeDb(state, calls) {
  return {
    from(table) {
      const filters = []
      let order = null
      const run = () => {
        if (!(table in state)) return { data: null, error: { code: 'PGRST205', message: `missing ${table}` } }
        let rows = state[table].filter((row) => filters.every((filter) => filter(row)))
        if (order) rows = [...rows].sort((a, b) => (a[order.column] < b[order.column] ? -1 : a[order.column] > b[order.column] ? 1 : 0) * (order.ascending ? 1 : -1))
        return { data: structuredClone(rows), error: null }
      }
      const query = {
        select() { return query },
        eq(column, value) { filters.push((row) => row[column] === value); return query },
        in(column, values) { filters.push((row) => values.includes(row[column])); return query },
        is(column, value) { filters.push((row) => row[column] === value); return query },
        order(column, options = {}) { order = { column, ascending: options.ascending !== false }; return query },
        maybeSingle() { const { data, error } = run(); return Promise.resolve({ data: data?.[0] ?? null, error }) },
        then(onFulfilled, onRejected) { return Promise.resolve(run()).then(onFulfilled, onRejected) },
      }
      return query
    },
    async rpc(name, args) {
      calls.push({ name, args: JSON.parse(JSON.stringify(args)) })
      assert.equal(name, 'recruiting_submit_review')
      const actor = state.members_main.find((member) => member.id === args.p_actor_member_id)
      const scoped = state.admin_assignments.some((row) => row.member_id === args.p_actor_member_id)
      if (!actor || (actor.Role !== 'Board Member' && !scoped)) return { data: { ok: false, error: 'forbidden' }, error: null }
      const application = state.recruiting_applications.find((row) => row.id === args.p_application_id)
      if (!application) return { data: { ok: false, error: 'not_found' }, error: null }
      const skipped = args.p_state === 'skipped'
      const existing = state.recruiting_reviews.find((row) => row.application_id === application.id && row.reviewer_member_id === actor.id && row.kind === 'board')
      const now = '2026-12-12T10:00:00+00:00'
      const row = {
        id: existing?.id ?? `r-new-${actor.id}`, cycle_id: application.cycle_id, application_id: application.id, reviewer_member_id: actor.id,
        kind: 'board', state: args.p_state, scores: skipped ? {} : args.p_scores, recommendation: skipped ? null : args.p_recommendation,
        comment: args.p_comment, submitted_at: now, created_at: existing?.created_at ?? now, updated_at: now,
      }
      if (existing) Object.assign(existing, row)
      else state.recruiting_reviews.push(row)
      return { data: { ok: true, review: structuredClone(row) }, error: null }
    },
  }
}

function setup({ viewer = BOARD } = {}) {
  const state = makeState()
  const calls = []
  const db = fakeDb(state, calls)
  const context = { viewer }
  const overrides = {
    'server-only': {},
    react: { cache: (fn) => fn },
    'next/server': { NextResponse: { json: (body, init) => Response.json(body, init) } },
    '@/lib/server/supabaseAdmin': { getSupabaseAdminClient: () => db },
    '@/lib/server/requestMember': {
      getRequestMember: async () => {
        const member = state.members_main.find((row) => row.id === context.viewer) ?? null
        return { member: member && { ...member, 'TBC Email': `${member.id}@example.invalid` } }
      },
    },
  }
  const cache = new Map()
  const load = (file) => {
    const path = resolve(file)
    if (cache.has(path)) return cache.get(path).exports
    const loaded = { exports: {} }
    cache.set(path, loaded)
    const code = ts.transpileModule(readFileSync(path, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, resolveJsonModule: true },
    }).outputText
    const localRequire = (id) => {
      if (id in overrides) return overrides[id]
      const base = id.startsWith('@/') ? resolve(id.slice(2)) : id.startsWith('.') ? resolve(dirname(path), id) : null
      if (!base) throw new Error(`Unexpected dependency: ${id} (from ${file})`)
      if (base.endsWith('.json')) return JSON.parse(readFileSync(base, 'utf8'))
      const candidate = [`${base}.ts`, `${base}.tsx`, `${base}/index.ts`].find((name) => existsSync(name))
      if (!candidate) throw new Error(`Cannot resolve ${id}`)
      return load(candidate)
    }
    vm.runInNewContext(code, { module: loaded, exports: loaded.exports, require: localRequire, Response, Request, URL, URLSearchParams, console, process, structuredClone })
    return loaded.exports
  }
  const queueRoute = load('app/api/recruiting/review-queue/route.ts')
  const reviewsRoute = load('app/api/recruiting/reviews/[applicationId]/route.ts')
  const params = (applicationId) => ({ params: Promise.resolve({ applicationId }) })
  const call = async (promise) => {
    const response = await promise
    return { status: response.status, body: await response.json() }
  }
  return {
    state, calls, context,
    queue: (cycle) => call(queueRoute.GET(new Request(`http://localhost/api/recruiting/review-queue${cycle ? `?cycle=${cycle}` : ''}`))),
    get: (id) => call(reviewsRoute.GET(new Request(`http://localhost/api/recruiting/reviews/${id}`), params(id))),
    put: (id, body) => call(reviewsRoute.PUT(new Request(`http://localhost/api/recruiting/reviews/${id}`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: typeof body === 'string' ? body : JSON.stringify(body),
    }), params(id))),
  }
}

test('signed-out and members without recruiting access are refused before any read or write', async () => {
  const f = setup({ viewer: 999 })
  assert.equal((await f.queue()).status, 401)
  assert.equal((await f.get(A)).status, 401)
  assert.equal((await f.put(A, { state: 'skipped' })).status, 401)
  f.context.viewer = MEMBER
  const forbidden = await f.put(A, { state: 'skipped' })
  assert.equal(forbidden.status, 403)
  assert.equal(forbidden.body.error, 'forbidden')
  assert.equal((await f.queue()).status, 403)
  assert.equal((await f.get(A)).status, 403)
  assert.deepEqual(f.calls, [])
})

test('colleagues\' reviews are hidden until the viewer reviewed or skipped; only the count is shown', async () => {
  const f = setup()
  const { status, body } = await f.get(A)
  assert.equal(status, 200)
  assert.equal(body.review_count, 1)
  assert.equal(body.required_reviews, 2)
  assert.equal(body.my_review, null)
  assert.equal(body.reviews, null)
  assert.equal(body.summary, null)
  const raw = JSON.stringify(body)
  assert.ok(!raw.includes(SECRET_COMMENT))
  assert.ok(!raw.includes('strong_yes'))
  assert.ok(!raw.includes('Bianca'))
})

test('skip and show reviews stores a skip and returns every review with reviewer names', async () => {
  const f = setup()
  const { status, body } = await f.put(A, { state: 'skipped', scores: { motivation: 4 }, recommendation: 'yes', comment: 'ignored' })
  assert.equal(status, 200)
  assert.deepEqual(f.calls.map((c) => c.args), [{ p_actor_member_id: BOARD, p_application_id: A, p_state: 'skipped', p_scores: {}, p_recommendation: null, p_comment: null }])
  assert.equal(body.review.state, 'skipped')
  assert.equal(body.my_review.state, 'skipped')
  assert.equal(body.reviews.length, 3)
  const colleague = body.reviews.find((review) => review.reviewer_member_id === OTHER_BOARD)
  assert.equal(colleague.comment, SECRET_COMMENT)
  assert.deepEqual(colleague.reviewer, { id: OTHER_BOARD, name: 'Bianca Beispiel', department: 'Marketing', picture_url: 'https://example.invalid/b.jpg' })
  assert.equal(body.summary.mean, 4)
  assert.equal(body.summary.submittedCount, 1)
  assert.equal(body.summary.skippedCount, 2)
  // Afterwards a plain GET shows them too.
  assert.equal((await f.get(A)).body.reviews.length, 3)
})

test('a submitted review is validated, trimmed and saved; the aggregate flags disagreement', async () => {
  const f = setup()
  const invalid = [
    [null, undefined],
    ['not json', undefined],
    [{ state: 'draft' }, 'state'],
    [{ state: 'submitted', recommendation: 'yes' }, 'scores'],
    [{ state: 'submitted', scores: { ...scores(3), motivation: 5 }, recommendation: 'yes' }, 'scores'],
    [{ state: 'submitted', scores: { ...scores(3), extra: 1 }, recommendation: 'yes' }, 'scores'],
    [{ state: 'submitted', scores: scores(3), recommendation: 'maybe' }, 'recommendation'],
    [{ state: 'submitted', scores: scores(3) }, 'recommendation'],
    [{ state: 'submitted', scores: scores(3), recommendation: 'yes', comment: 42 }, 'comment'],
    [{ state: 'submitted', scores: scores(3), recommendation: 'yes', comment: 'x'.repeat(2001) }, 'comment'],
  ]
  for (const [body, field] of invalid) {
    const response = await f.put(A, body)
    assert.equal(response.status, 400, JSON.stringify(body)?.slice(0, 80))
    assert.equal(response.body.error, 'invalid_payload')
    assert.equal(response.body.field, field)
  }
  assert.deepEqual(f.calls, [])

  const { status, body } = await f.put(A, { state: 'submitted', scores: scores(1), recommendation: 'strong_no', comment: '  Not convinced.  ', reviewer_member_id: 2 })
  assert.equal(status, 200)
  assert.deepEqual(f.calls[0].args, {
    p_actor_member_id: BOARD, p_application_id: A, p_state: 'submitted', p_scores: scores(1), p_recommendation: 'strong_no', p_comment: 'Not convinced.',
  })
  assert.equal(body.review.reviewer_member_id, BOARD)
  assert.equal(body.review_count, 2)
  assert.equal(body.summary.mean, 2.5)
  assert.equal(body.summary.spread, 1.5)
  assert.equal(body.summary.needsDiscussion, true)
  assert.deepEqual(body.summary.discussionReasons, ['spread', 'recommendation_split'])
})

test('a delegate with the recruiting scope can review; RPC errors map to their HTTP status', async () => {
  const f = setup({ viewer: DELEGATE })
  assert.equal((await f.put(C, { state: 'submitted', scores: scores(2), recommendation: 'no' })).status, 200)
  const missing = '00000000-0000-4000-8000-000000000099'
  const notFound = await f.put(missing, { state: 'skipped' })
  assert.equal(notFound.status, 404)
  assert.equal(notFound.body.error, 'not_found')
  assert.equal((await f.get(missing)).status, 404)
  const before = f.calls.length
  assert.equal((await f.put('not-a-uuid', { state: 'skipped' })).status, 404)
  assert.equal((await f.get('not-a-uuid')).status, 404)
  assert.equal(f.calls.length, before)
})

test('the queue lists unreviewed active applications, fewest reviews first, then oldest, with counts', async () => {
  const f = setup()
  const { status, body } = await f.queue(CYCLE)
  assert.equal(status, 200)
  assert.equal(body.cycle.id, CYCLE)
  assert.deepEqual(body.items.map((item) => item.id), [C, B, A, F])
  assert.deepEqual(body.counts, { total_active: 5, needing_reviews: 4, missing_reviews: 6, reviewed_by_me: 1, skipped_by_me: 0, in_queue: 4 })
  const a = body.items.find((item) => item.id === A)
  assert.equal(a.review_count, 1)
  assert.equal(a.my_review_state, null)
  // Hidden until the viewer reviews: no aggregates in the queue.
  assert.ok(body.items.every((item) => item.average_score === null && item.recommendation_tally === null))
  assert.ok(!JSON.stringify(body).includes(SECRET_COMMENT))
  assert.equal(a.answers.blockchain_connection, 'Synthetic essay a')
  assert.equal(a.has_cv, true)
  assert.deepEqual(body.items.find((item) => item.id === B).potential_mark_member_ids, [OTHER_BOARD])
  assert.equal(body.items.find((item) => item.id === C).pending_message_state, 'failed')
  // "Applicant C" appears twice (B and C).
  assert.deepEqual(body.items.filter((item) => item.duplicate_name).map((item) => item.id).sort(), [B, C])

  // After skipping A it leaves the queue.
  await f.put(A, { state: 'skipped' })
  const next = await f.queue(CYCLE)
  assert.deepEqual(next.body.items.map((item) => item.id), [C, B, F])
  assert.equal(next.body.counts.skipped_by_me, 1)
})

test('the queue defaults to the open cycle, refuses unknown cycles and is empty for other cycles', async () => {
  const f = setup()
  assert.equal((await f.queue()).body.cycle.id, CYCLE)
  const unknown = await f.queue('wise-2030-31')
  assert.equal(unknown.status, 404)
  assert.equal(unknown.body.field, 'cycle')
  const old = await f.queue(OLD_CYCLE)
  assert.equal(old.status, 200)
  assert.deepEqual(old.body.items, [])
  assert.equal(old.body.counts.total_active, 0)
})

test('a missing recruiting schema answers 503 setup_required', async () => {
  const f = setup()
  delete f.state.recruiting_reviews
  const response = await f.get(A)
  assert.equal(response.status, 503)
  assert.equal(response.body.error, 'setup_required')
})

test('reviews are closed (409 reviews_closed) once an application is decided or withdrawn', async () => {
  const f = setup()
  const response = await f.put(E, { state: 'submitted', scores: scores(3), recommendation: 'yes' })
  assert.equal(response.status, 409)
  assert.equal(response.body.error, 'reviews_closed')
  assert.match(response.body.message, /Reviews are closed/)
  assert.deepEqual(f.calls, [])
})
