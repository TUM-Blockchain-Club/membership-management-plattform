import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import ts from 'typescript'
import { buildRecruitingFixture, FIXTURE_MEMBERS } from './fixtures/recruiting.mjs'

const require = createRequire(import.meta.url)

// Runs the real GET /api/recruiting/dashboard handler, the real access guard
// (lib/server/recruiting/access.ts), cycle selection (lib/server/recruiting/db.ts) and the dashboard
// loader against the synthetic fixture. Only the signed-in member and the Supabase service client
// are replaced by an in-memory table reader.

const MEMBERS = {
  1: { id: 1, Name: 'Pia President', Role: 'Board Member', Department: 'President' },
  10: { id: 10, Name: 'Dee Delegate', Role: 'Core Member', Department: 'Research' },
  12: { id: 12, Name: 'Pat Passive', Role: 'Core Member', Department: 'Research' },
  ...Object.fromEntries(FIXTURE_MEMBERS.map((member) => [member.id, { ...member, Picture: null }])),
}
const SCOPES = new Set([10])

const fixture = buildRecruitingFixture({ seed: 5, count: 30, cycleId: 'sose-2027' })
const EMPTY_CYCLE = {
  id: 'wise-2027-28', name: 'Winter semester 2027/28', opens_at: '2027-10-01T07:00:00Z', closes_at: '2027-10-31T22:59:00Z',
  screening_due_at: '2027-11-15T22:59:00Z', form_version: 1, automation_enabled: false, created_by: 1,
}
const stamp = (cycle) => ({ ...cycle, created_at: '2027-01-01T00:00:00Z', updated_at: '2027-01-01T00:00:00Z' })

function setup({
  memberId = 1,
  cycles = [stamp(fixture.cycle), stamp(EMPTY_CYCLE)],
  applications = fixture.applications,
  reviews = fixture.reviews,
  messages = fixture.messages,
  failTable = null,
  failCode = 'XX000',
  missingIsTestColumn = false,
} = {}) {
  const state = { memberId, queries: [] }
  const tables = {
    admin_assignments: () => [...SCOPES].map((member_id) => ({ member_id, scope: 'recruiting' })),
    members_main: () => Object.values(MEMBERS).map((member) => ({ booking_url: null, ...member })),
    recruiting_cycles: () => cycles,
    recruiting_applications: () => applications,
    recruiting_reviews: () => reviews,
    recruiting_potential_marks: () => fixture.potentialMarks,
    recruiting_messages: () => messages,
    recruiting_events: () => fixture.events,
  }
  const db = {
    from(table) {
      const filters = []
      let ordered = null
      let columns = '*'
      const rows = () => {
        let result = (tables[table]?.() ?? []).filter((row) => filters.every(([op, key, value]) =>
          op === 'eq' ? row[key] === value : op === 'is' ? row[key] === value : value.includes(row[key])))
        if (ordered) result = [...result].sort((a, b) => (Date.parse(b[ordered.key]) - Date.parse(a[ordered.key])) * (ordered.ascending ? -1 : 1))
        if (columns !== '*') {
          const keys = columns.split(',').map((key) => key.trim())
          result = result.map((row) => Object.fromEntries(keys.map((key) => [key, row[key] ?? null])))
        }
        return result
      }
      const settle = () => {
        state.queries.push({ table, columns, filters: [...filters] })
        if (missingIsTestColumn && table === 'recruiting_applications' && columns.includes('is_test')) {
          return { data: null, error: { code: '42703', message: 'column recruiting_applications.is_test does not exist' } }
        }
        if (failTable === table) return { data: null, error: { code: failCode, message: 'boom' } }
        return { data: rows(), error: null }
      }
      const query = {
        select(value) { columns = value ?? '*'; return query },
        eq(key, value) { filters.push(['eq', key, value]); return query },
        in(key, values) { filters.push(['in', key, values]); return query },
        is(key, value) { filters.push(['is', key, value]); return query },
        order(key, options) { ordered = { key, ascending: options?.ascending !== false }; return query },
        maybeSingle() { const result = settle(); return Promise.resolve({ ...result, data: result.data?.[0] ?? null }) },
        then(onFulfilled, onRejected) { return Promise.resolve(settle()).then(onFulfilled, onRejected) },
      }
      return query
    },
    async rpc(name) { throw new Error(`unexpected rpc ${name}`) },
  }

  const cache = new Map()
  const stubs = {
    'server-only': {},
    react: { cache: (fn) => fn },
    'next/server': { NextResponse: { json: (body, init) => Response.json(body, init) } },
    '@/lib/server/requestMember': { getRequestMember: async () => ({ member: state.memberId ? MEMBERS[state.memberId] : null }) },
    '@/lib/server/supabaseAdmin': { getSupabaseAdminClient: () => db },
  }
  function load(path) {
    if (cache.has(path)) return cache.get(path)
    const loaded = { exports: {} }
    cache.set(path, loaded.exports)
    const source = readFileSync(resolve(path), 'utf8')
    const code = path.endsWith('.json')
      ? `module.exports = ${source}`
      : ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } }).outputText
    const localRequire = (id) => {
      if (id in stubs) return stubs[id]
      if (id.startsWith('@/') || id.startsWith('.')) {
        const base = id.startsWith('@/') ? id.slice(2) : resolve(path, '..', id)
        const file = [base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`].find((candidate) => /\.(json|ts|tsx)$/.test(candidate) && existsSync(resolve(candidate)))
        if (!file) throw new Error(`Cannot resolve ${id} from ${path}`)
        return load(file)
      }
      return require(id)
    }
    new Function('require', 'module', 'exports', code)(localRequire, loaded, loaded.exports)
    cache.set(path, loaded.exports)
    return loaded.exports
  }

  const route = load('app/api/recruiting/dashboard/route.ts')
  return {
    state,
    as(id) { state.memberId = id },
    get: (query = '') => route.GET(new Request(`http://localhost/api/recruiting/dashboard${query}`)),
  }
}

test('dashboard: 401 signed out, 403 without access, 200 for board members and delegates with the scope', async () => {
  const api = setup({ memberId: null })
  assert.equal((await api.get()).status, 401)
  api.as(12)
  const forbidden = await api.get()
  assert.equal(forbidden.status, 403)
  assert.equal((await forbidden.json()).error, 'forbidden')
  for (const id of [1, 10]) {
    api.as(id)
    const response = await api.get('?cycle=sose-2027')
    assert.equal(response.status, 200, `member ${id}`)
    assert.equal(response.headers.get('Cache-Control'), 'private, no-store')
  }
})

test('dashboard: metrics for the requested cycle match the fixture', async () => {
  const api = setup()
  const body = await (await api.get('?cycle=sose-2027')).json()
  assert.equal(body.ok, true)
  assert.equal(body.cycle.id, 'sose-2027')
  assert.ok(['upcoming', 'open', 'screening', 'closed'].includes(body.cycle.phase))
  const { metrics } = body
  assert.equal(metrics.totals.applications, 30)
  assert.equal(metrics.totals.accepted, fixture.applications.filter((app) => app.outcome === 'accepted').length)
  assert.equal(metrics.funnel.reduce((sum, step) => sum + step.count, 0), 30)
  assert.equal(metrics.timeline.days.at(-1).cumulative, 30)
  assert.equal(metrics.departments.length, 7)
  // Reviewer and owner names come from members_main.
  const names = new Set(FIXTURE_MEMBERS.map((member) => member.Name))
  for (const row of [...metrics.coverage.reviewers, ...metrics.owners]) assert.ok(names.has(row.name), row.name)
  // The fixture's one failed send shows up.
  assert.equal(metrics.attention.find((group) => group.key === 'failed_emails').count, 1)
  // No review content (scores, recommendations, comments) and no message bodies leave the server.
  const json = JSON.stringify(body)
  for (const forbiddenKey of ['"scores"', '"recommendation"', '"comment"', '"body_html"', '"email"', 'Synthetic answer']) {
    assert.ok(!json.includes(forbiddenKey), `response must not contain ${forbiddenKey}`)
  }
})

test('dashboard: reads only the light columns it needs, scoped to the cycle', async () => {
  const api = setup()
  await api.get('?cycle=sose-2027')
  const recruiting = api.state.queries.filter((query) => query.table.startsWith('recruiting_') && query.table !== 'recruiting_cycles')
  assert.deepEqual(recruiting.map((query) => query.table).sort(), [
    'recruiting_applications', 'recruiting_events', 'recruiting_messages', 'recruiting_potential_marks', 'recruiting_reviews',
  ])
  for (const query of recruiting) {
    assert.ok(query.filters.some(([op, key, value]) => op === 'eq' && key === 'cycle_id' && value === 'sose-2027'), query.table)
    assert.ok(!query.columns.includes('answers') && !query.columns.includes('body_'), query.columns)
  }
})

test('dashboard: empty cycle, default cycle, no cycle and unknown cycle', async () => {
  const api = setup()
  const empty = await (await api.get('?cycle=wise-2027-28')).json()
  assert.equal(empty.cycle.id, 'wise-2027-28')
  assert.equal(empty.metrics.totals.applications, 0)

  const fallback = await (await api.get()).json()
  assert.equal(fallback.ok, true)
  assert.ok(['sose-2027', 'wise-2027-28'].includes(fallback.cycle.id))

  const unknown = await api.get('?cycle=sose-2099')
  assert.equal(unknown.status, 404)
  assert.equal((await unknown.json()).field, 'cycle')

  const none = await (await setup({ cycles: [] }).get()).json()
  assert.deepEqual(none, { ok: true, cycle: null, metrics: null })
})

test('dashboard: database errors become a 500 without details, missing tables a 503', async () => {
  const failing = await setup({ failTable: 'recruiting_reviews' }).get('?cycle=sose-2027')
  assert.equal(failing.status, 500)
  const body = await failing.json()
  assert.equal(body.error, 'server_error')
  assert.ok(!body.message.includes('boom'))
  const missing = await setup({ failTable: 'recruiting_events', failCode: 'PGRST205' }).get('?cycle=sose-2027')
  assert.equal(missing.status, 503)
  assert.equal((await missing.json()).error, 'setup_required')
})

test('dashboard: excludes is_test rows, normalizes legacy department names, and falls back on 42703', async () => {
  const testApp = {
    ...fixture.applications[0],
    id: 'test-app-excluded',
    full_name: 'Test Applicant',
    is_test: true,
    outcome: 'accepted',
    final_department: 'Marketing',
  }
  const legacyApp = {
    ...fixture.applications[0],
    id: 'legacy-dept-app',
    full_name: 'Legacy Dept Applicant',
    is_test: false,
    stage: 'interviewed',
    outcome: 'accepted',
    final_department: 'External Affairs',
    department_ratings: { 'External Affairs': 5 },
  }
  const api = setup({
    applications: [legacyApp, testApp],
    reviews: [
      { cycle_id: 'sose-2027', application_id: testApp.id, reviewer_member_id: 1, kind: 'board', state: 'submitted' },
    ],
    messages: [
      { cycle_id: 'sose-2027', application_id: testApp.id, direction: 'out', template_key: 'acceptance', state: 'failed', created_at: '2027-04-14T10:00:00Z' },
    ],
  })
  const body = await (await api.get('?cycle=sose-2027')).json()
  assert.equal(body.ok, true)
  assert.equal(body.excluded_test_count, 1)
  assert.equal(body.metrics.totals.applications, 1)
  assert.equal(body.metrics.coverage.reviewers.length, 0)
  assert.equal(body.metrics.attention.find((g) => g.key === 'failed_emails').count, 0)
  const extRel = body.metrics.departments.find((row) => row.department === 'External Relations')
  assert.equal(extRel.accepted, 1)
  assert.equal(extRel.top_choice, 1)

  const fallbackApi = setup({ missingIsTestColumn: true })
  const fallbackRes = await fallbackApi.get('?cycle=sose-2027')
  assert.equal(fallbackRes.status, 200)
  const fallbackBody = await fallbackRes.json()
  assert.equal(fallbackBody.metrics.totals.applications, 30)
  assert.equal(fallbackBody.excluded_test_count, 0)
})
