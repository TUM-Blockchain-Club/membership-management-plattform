import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import ts from 'typescript'

const require = createRequire(import.meta.url)

// Runs the real /api/recruiting/{templates,cycles} route handlers, the real access guard
// (lib/server/recruiting/access.ts) and the real RPC wrappers (lib/server/recruiting/db.ts). Only
// the signed-in member and the Supabase service client are replaced.

const MEMBERS = {
  1: { id: 1, Name: 'Pia President', Role: 'Board Member', Department: 'President' },
  2: { id: 2, Name: 'Vic Vice', Role: 'Board Member', Department: 'IT & Development, Vice President' },
  3: { id: 3, Name: 'Bo Board', Role: 'Board Member', Department: 'Marketing' },
  10: { id: 10, Name: 'Dee Delegate', Role: 'Core Member', Department: 'Research' },
  12: { id: 12, Name: 'Pat Passive', Role: 'Core Member', Department: 'Research' },
}
const SCOPES = new Set([10])

const WINTER = {
  id: 'wise-2026-27', name: 'Winter semester 2026/27', opens_at: '2026-10-01T07:00:00+00:00', closes_at: '2026-12-20T22:59:00+00:00',
  screening_due_at: '2027-01-10T22:59:00+00:00', form_version: 1, automation_enabled: true, created_by: 1, created_at: '2026-09-01T00:00:00+00:00', updated_at: '2026-09-01T00:00:00+00:00',
}
const TEMPLATE_KEYS = ['application_received', 'interview_invite', 'interview_invite_follow_up', 'acceptance', 'acceptance_follow_up', 'rejection', 'withdrawal_confirmed']

function setup({ memberId = 1, cycles = [WINTER], rpcResult } = {}) {
  const state = { memberId, rpcCalls: [] }
  const templates = TEMPLATE_KEYS.slice().reverse().map((key, index) => ({
    key, subject: `Subject ${key}`, body_md: key.startsWith('interview_invite') ? 'Book: {{booking_link}}' : key === 'application_received' ? '{{withdraw_link}}' : 'Hi',
    updated_by: index === 0 ? 3 : null, updated_at: '2026-12-01T10:00:00+00:00',
  }))
  const tables = {
    admin_assignments: () => [...SCOPES].map((member_id) => ({ member_id, scope: 'recruiting' })),
    members_main: () => Object.values(MEMBERS).map((member) => ({ ...member, booking_url: null })),
    recruiting_cycles: () => cycles,
    recruiting_email_templates: () => templates,
  }
  const db = {
    from(table) {
      const filters = []
      let ordered = null
      const rows = () => {
        let result = (tables[table]?.() ?? []).filter((row) => filters.every(([op, key, value]) => op === 'eq' ? row[key] === value : value.includes(row[key])))
        if (ordered) result = [...result].sort((a, b) => (Date.parse(b[ordered.key]) - Date.parse(a[ordered.key])) * (ordered.ascending ? -1 : 1))
        return result
      }
      const query = {
        select() { return query },
        eq(key, value) { filters.push(['eq', key, value]); return query },
        in(key, values) { filters.push(['in', key, values]); return query },
        order(key, options) { ordered = { key, ascending: options?.ascending !== false }; return query },
        maybeSingle() { return Promise.resolve({ data: rows()[0] ?? null, error: null }) },
        then(onFulfilled, onRejected) { return Promise.resolve({ data: rows(), error: null }).then(onFulfilled, onRejected) },
      }
      return query
    },
    async rpc(name, args) {
      state.rpcCalls.push({ name, args })
      if (rpcResult) return { data: rpcResult(name, args), error: null }
      if (name === 'recruiting_create_cycle' || name === 'recruiting_update_cycle_dates') {
        return { data: { ok: true, cycle: { ...WINTER, id: args.p_id, name: args.p_name ?? WINTER.name, opens_at: args.p_opens_at, closes_at: args.p_closes_at, screening_due_at: args.p_screening_due_at } }, error: null }
      }
      if (name === 'recruiting_update_template') {
        return { data: { ok: true, template: { key: args.p_key, subject: args.p_subject, body_md: args.p_body_md, updated_by: args.p_actor_member_id, updated_at: '2026-12-13T00:00:00+00:00' } }, error: null }
      }
      throw new Error(`unexpected rpc ${name}`)
    },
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
    const code = ts.transpileModule(readFileSync(resolve(path), 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
    }).outputText
    const localRequire = (id) => {
      if (id in stubs) return stubs[id]
      if (id.startsWith('@/') || id.startsWith('.')) {
        const base = id.startsWith('@/') ? id.slice(2) : resolve(path, '..', id)
        const file = [`${base}.ts`, `${base}.tsx`, `${base}/index.ts`].find((candidate) => existsSync(resolve(candidate)))
        if (!file) throw new Error(`Cannot resolve ${id} from ${path}`)
        return load(file)
      }
      return require(id)
    }
    new Function('require', 'module', 'exports', code)(localRequire, loaded, loaded.exports)
    cache.set(path, loaded.exports)
    return loaded.exports
  }

  const json = (method, body) => new Request('http://localhost/api/recruiting', {
    method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  })
  const params = (value) => ({ params: Promise.resolve(value) })
  const cyclesRoute = load('app/api/recruiting/cycles/route.ts')
  const cycleRoute = load('app/api/recruiting/cycles/[cycleId]/route.ts')
  const templatesRoute = load('app/api/recruiting/templates/route.ts')
  const templateRoute = load('app/api/recruiting/templates/[key]/route.ts')
  return {
    state,
    as(id) { state.memberId = id },
    listCycles: () => cyclesRoute.GET(),
    createCycle: (body) => cyclesRoute.POST(json('POST', body)),
    patchCycle: (id, body) => cycleRoute.PATCH(json('PATCH', body), params({ cycleId: id })),
    listTemplates: () => templatesRoute.GET(),
    saveTemplate: (key, body) => templateRoute.PUT(json('PUT', body), params({ key })),
    cycleForm: load('app/dashboard/tabs/recruiting/cycles/cycleForm.ts'),
  }
}

const SUMMER = {
  id: 'sose-2027', name: 'SoSe 27',
  opens_at: '2027-03-01T08:00:00Z', closes_at: '2027-04-20T21:59:00Z', screening_due_at: '2027-05-10T21:59:00Z',
}

test('cycles: list needs recruiting access; every Board Member creates and edits, the delegate does not', async () => {
  const api = setup({ memberId: null })
  assert.equal((await api.listCycles()).status, 401)
  api.as(12)
  assert.equal((await api.listCycles()).status, 403)
  api.as(10)
  const listed = await api.listCycles()
  assert.equal(listed.status, 200)
  const body = await listed.json()
  assert.equal(body.cycles[0].id, 'wise-2026-27')
  assert.ok(['upcoming', 'open', 'screening', 'closed'].includes(body.cycles[0].phase))

  // The non-board `recruiting` scope (10) and members without access (12) neither create nor edit.
  for (const id of [10, 12]) {
    api.as(id)
    const created = await api.createCycle(SUMMER)
    assert.equal(created.status, 403, `member ${id} must not create`)
    assert.equal((await created.json()).error, 'forbidden')
    assert.equal((await api.patchCycle('wise-2026-27', SUMMER)).status, 403, `member ${id} must not edit`)
  }
  assert.deepEqual(api.state.rpcCalls, [])
  api.as(3)
  assert.equal((await api.createCycle(SUMMER)).status, 201, 'a Board Member who is not President/VP may create')
  assert.equal(api.state.rpcCalls.at(-1).args.p_actor_member_id, 3)
  assert.equal((await api.patchCycle('wise-2026-27', { opens_at: '2026-10-02T07:00:00Z', closes_at: '2026-12-21T22:59:00Z', screening_due_at: '2027-01-10T22:59:00Z' })).status, 200, 'a Board Member who is not President/VP may edit')
  assert.equal(api.state.rpcCalls.at(-1).args.p_actor_member_id, 3)
  api.as(2)
  assert.equal((await api.createCycle({ ...SUMMER, id: 'wise-2027-28', opens_at: '2027-10-01T07:00:00Z', closes_at: '2027-10-31T22:59:00Z', screening_due_at: '2027-11-15T22:59:00Z' })).status, 201, 'the VP may create')
  assert.equal((await api.patchCycle('wise-2026-27', { opens_at: '2026-10-03T07:00:00Z', closes_at: '2026-12-21T22:59:00Z', screening_due_at: '2027-01-10T22:59:00Z' })).status, 200, 'the VP may edit')
})

test('cycles: create validates id, name, date order and overlap before calling the RPC', async () => {
  const api = setup()
  const expectError = async (body, status, error, field) => {
    const response = await api.createCycle(body)
    const result = await response.json()
    assert.equal(response.status, status, JSON.stringify(result))
    assert.equal(result.error, error)
    if (field) assert.equal(result.field, field)
    assert.equal(typeof result.message, 'string')
    return result
  }
  await expectError('not json', 400, 'invalid_payload')
  await expectError({ ...SUMMER, id: 'summer-2027' }, 400, 'invalid_payload', 'id')
  // Only canonical ids: the name is derived from them.
  await expectError({ ...SUMMER, id: 'sose-2027-28' }, 400, 'invalid_payload', 'id')
  await expectError({ ...SUMMER, id: 'wise-2027' }, 400, 'invalid_payload', 'id')
  await expectError({ ...SUMMER, id: 'wise-2027-29' }, 400, 'invalid_payload', 'id')
  await expectError({ ...SUMMER, opens_at: '2027-03-01' }, 400, 'invalid_payload', 'opens_at')
  await expectError({ ...SUMMER, closes_at: '2027-02-01T00:00:00Z' }, 400, 'invalid_payload', 'closes_at')
  await expectError({ ...SUMMER, screening_due_at: '2027-04-01T00:00:00Z' }, 400, 'invalid_payload', 'screening_due_at')
  await expectError({ ...SUMMER, automation_enabled: 'yes' }, 400, 'invalid_payload', 'automation_enabled')
  const overlap = await expectError({ ...SUMMER, opens_at: '2026-12-20T22:00:00Z' }, 409, 'overlap', 'opens_at')
  assert.match(overlap.message, /Winter semester 2026\/27/, 'existing rows keep their stored name')
  assert.match(overlap.message, /Only one semester/)
  const conflict = await expectError({ ...SUMMER, id: 'wise-2026-27' }, 409, 'conflict', 'id')
  assert.match(conflict.message, /already exists/)
  assert.deepEqual(api.state.rpcCalls, [])

  // Touching windows ([opens, closes)) do not overlap.
  const touching = await api.createCycle({ ...SUMMER, opens_at: '2026-12-20T22:59:00Z' })
  assert.equal(touching.status, 201)
})

test('cycles: create derives the name from the id, sends normalised UTC timestamps, the actor and automation (default on)', async () => {
  const api = setup()
  const response = await api.createCycle({ ...SUMMER, name: ' Summer semester 2027 ', opens_at: '2027-03-01T09:00:00+01:00', created_by: 99 })
  assert.equal(response.status, 201)
  const { cycle } = await response.json()
  assert.equal(cycle.id, 'sose-2027')
  assert.ok(cycle.phase)
  const call = api.state.rpcCalls[0]
  assert.equal(call.name, 'recruiting_create_cycle')
  assert.deepEqual(call.args, {
    p_actor_member_id: 1, p_id: 'sose-2027', p_name: 'SoSe 27', p_opens_at: '2027-03-01T08:00:00.000Z',
    p_closes_at: '2027-04-20T21:59:00.000Z', p_screening_due_at: '2027-05-10T21:59:00.000Z', p_automation_enabled: true,
  })
  await api.createCycle({ ...SUMMER, name: undefined, id: 'wise-2027-28', opens_at: '2027-10-01T07:00:00Z', closes_at: '2027-10-31T22:59:00Z', screening_due_at: '2027-11-15T22:59:00Z', automation_enabled: false })
  assert.equal(api.state.rpcCalls[1].args.p_automation_enabled, false)
  assert.equal(api.state.rpcCalls[1].args.p_name, 'WiSe 27/28', 'no name in the body is fine')
})

test('cycles: RPC errors become helpful messages (race on overlap, conflict, dates)', async () => {
  for (const [rpc, status, error, pattern] of [
    [{ ok: false, error: 'overlap', field: 'dates' }, 409, 'overlap', /overlaps another semester/],
    [{ ok: false, error: 'conflict', field: 'id' }, 409, 'conflict', /sose-2027 already exists/],
    [{ ok: false, error: 'invalid_payload', field: 'dates' }, 400, 'invalid_payload', /close after they open/],
    [{ ok: false, error: 'forbidden' }, 403, 'forbidden', /Only Board Members can create semesters/],
  ]) {
    const api = setup({ rpcResult: () => rpc })
    const response = await api.createCycle(SUMMER)
    const body = await response.json()
    assert.equal(response.status, status)
    assert.equal(body.error, error)
    assert.match(body.message, pattern)
  }
})

test('cycles: editing dates ignores the cycle\'s own window, checks others and passes name/automation', async () => {
  const api = setup({ cycles: [WINTER, { ...WINTER, ...SUMMER, opens_at: '2027-03-01T08:00:00+00:00', closes_at: '2027-04-20T21:59:00+00:00' }] })
  assert.equal((await api.patchCycle('sose-2099', SUMMER)).status, 404)

  const moved = await api.patchCycle('wise-2026-27', { opens_at: '2026-10-02T07:00:00Z', closes_at: '2026-12-21T22:59:00Z', screening_due_at: '2027-01-10T22:59:00Z' })
  assert.equal(moved.status, 200)
  assert.deepEqual(api.state.rpcCalls.at(-1).args, {
    p_actor_member_id: 1, p_id: 'wise-2026-27', p_opens_at: '2026-10-02T07:00:00.000Z', p_closes_at: '2026-12-21T22:59:00.000Z',
    p_screening_due_at: '2027-01-10T22:59:00.000Z', p_name: null, p_automation_enabled: null,
  })

  const overlapping = await api.patchCycle('wise-2026-27', { opens_at: '2026-10-02T07:00:00Z', closes_at: '2027-03-02T22:59:00Z', screening_due_at: '2027-03-10T22:59:00Z' })
  assert.equal(overlapping.status, 409)
  assert.match((await overlapping.json()).message, /SoSe 27/)

  const renamed = await api.patchCycle('sose-2027', { ...SUMMER, name: 'Summer 2027', automation_enabled: false })
  assert.equal(renamed.status, 200)
  assert.equal(api.state.rpcCalls.at(-1).args.p_name, 'Summer 2027')
  assert.equal(api.state.rpcCalls.at(-1).args.p_automation_enabled, false)
  assert.equal((await api.patchCycle('sose-2027', { ...SUMMER, name: '' })).status, 400)
})

test('templates: everyone with access reads all seven in order; only board members may edit', async () => {
  const api = setup({ memberId: 3 })
  const board = await (await api.listTemplates()).json()
  assert.equal(board.ok, true)
  assert.deepEqual(board.templates.map((row) => row.key), TEMPLATE_KEYS)
  assert.equal(board.can_edit, true)
  assert.deepEqual(board.editors, { 3: 'Bo Board' })

  api.as(10)
  const delegate = await (await api.listTemplates()).json()
  assert.equal(delegate.can_edit, false)
  const denied = await api.saveTemplate('rejection', { subject: 'Hi', body_md: 'Hello' })
  assert.equal(denied.status, 403)

  api.as(12)
  assert.equal((await api.listTemplates()).status, 403)
  api.as(null)
  assert.equal((await api.listTemplates()).status, 401)
  assert.deepEqual(api.state.rpcCalls, [])
})

test('templates: saving checks key, lengths and required variables, then calls the RPC', async () => {
  const api = setup({ memberId: 3 })
  assert.equal((await api.saveTemplate('welcome', { subject: 'Hi', body_md: 'x' })).status, 404)
  assert.equal((await api.saveTemplate('rejection', { subject: ' ', body_md: 'x' })).status, 400)
  assert.equal((await api.saveTemplate('rejection', { subject: 'x'.repeat(201), body_md: 'x' })).status, 400)
  assert.equal((await api.saveTemplate('rejection', { subject: 'Hi', body_md: '' })).status, 400)
  assert.equal((await api.saveTemplate('rejection', { subject: 'Hi', body_md: 'x'.repeat(20001) })).status, 400)

  const missing = await api.saveTemplate('interview_invite', { subject: 'Interview', body_md: 'Hi {{first_name}}, book a slot.' })
  const missingBody = await missing.json()
  assert.equal(missing.status, 400)
  assert.equal(missingBody.error, 'missing_variable')
  assert.equal(missingBody.field, 'booking_link')
  assert.match(missingBody.message, /\{\{booking_link\}\}/)
  assert.deepEqual(api.state.rpcCalls, [])

  // Spaces inside braces count, and the subject counts too.
  const ok = await api.saveTemplate('interview_invite', { subject: ' Book here: {{ booking_link }} ', body_md: 'Hi {{first_name}}' })
  assert.equal(ok.status, 200)
  const { template } = await ok.json()
  assert.equal(template.updated_by, 3)
  assert.deepEqual(api.state.rpcCalls[0], {
    name: 'recruiting_update_template',
    args: { p_actor_member_id: 3, p_key: 'interview_invite', p_subject: 'Book here: {{ booking_link }}', p_body_md: 'Hi {{first_name}}' },
  })
})

test('templates: RPC refusals are mapped to clear errors', async () => {
  const api = setup({ memberId: 3, rpcResult: () => ({ ok: false, error: 'missing_variable', field: 'withdraw_link' }) })
  const response = await api.saveTemplate('acceptance', { subject: 'Welcome', body_md: 'Hi' })
  const body = await response.json()
  assert.equal(response.status, 400)
  assert.equal(body.field, 'withdraw_link')
  assert.match(body.message, /\{\{withdraw_link\}\}/)
})

test('cycle form: ids, names, Berlin time and the next semester suggestion', () => {
  const { cycleForm: f } = setup()
  assert.equal(f.cycleIdFor('wise', 2027), 'wise-2027-28')
  assert.equal(f.cycleIdFor('wise', 2099), 'wise-2099-00')
  assert.equal(f.cycleIdFor('sose', 2027), 'sose-2027')
  // Names: SoSe 26, WiSe 26/27, SoSe 27, WiSe 27/28, … (two-digit years).
  assert.deepEqual([['sose', 2026], ['wise', 2026], ['sose', 2027], ['wise', 2027]].map(([season, year]) => f.cycleNameFor(season, year)),
    ['SoSe 26', 'WiSe 26/27', 'SoSe 27', 'WiSe 27/28'])
  assert.equal(f.cycleNameFor('wise', 2099), 'WiSe 99/00')
  assert.equal(f.cycleNameFor('sose', 2030), 'SoSe 30')
  assert.equal(f.cycleNameForId('wise-2026-27'), 'WiSe 26/27')
  assert.equal(f.cycleNameForId('sose-2027'), 'SoSe 27')
  for (const id of ['wise-2027', 'sose-2027-28', 'wise-2027-29', 'summer-2027', '']) assert.equal(f.cycleNameForId(id), null, id)
  assert.equal(f.validateCycleId('wise-2027-28'), null)
  assert.equal(f.validateCycleId('wise-2027')?.field, 'id')
  // Winter (UTC+1) and summer time (UTC+2), including the day clocks change.
  assert.equal(f.berlinLocalToIso('2027-01-15T09:00'), '2027-01-15T08:00:00.000Z')
  assert.equal(f.berlinLocalToIso('2027-07-15T09:00'), '2027-07-15T07:00:00.000Z')
  assert.equal(f.berlinLocalToIso('2027-03-28T23:59'), '2027-03-28T21:59:00.000Z')
  assert.equal(f.berlinLocalToIso('2026-10-25T23:59'), '2026-10-25T22:59:00.000Z')
  assert.equal(f.berlinLocalToIso(''), null)
  assert.equal(f.isoToBerlinLocal('2027-07-15T07:00:00Z'), '2027-07-15T09:00')
  assert.equal(f.isoToBerlinLocal('2026-12-20T22:59:00+00:00'), '2026-12-20T23:59')
  for (const local of ['2027-03-01T00:00', '2027-06-30T23:30', '2027-11-11T11:11']) assert.equal(f.isoToBerlinLocal(f.berlinLocalToIso(local)), local)
  assert.deepEqual({ ...f.suggestNextSeason(['wise-2026-27', 'sose-2026']) }, { season: 'sose', year: 2027 })
  assert.deepEqual({ ...f.suggestNextSeason(['sose-2027', 'wise-2026-27']) }, { season: 'wise', year: 2027 })
  assert.deepEqual({ ...f.suggestNextSeason([], new Date('2026-12-13T00:00:00Z')) }, { season: 'sose', year: 2027 })
  // The proposal is always the semester after the latest one, named by the pattern.
  const next = f.suggestNextSeason(['sose-2026', 'wise-2026-27', 'sose-2027'])
  assert.equal(f.cycleIdFor(next.season, next.year), 'wise-2027-28')
  assert.equal(f.cycleNameFor(next.season, next.year), 'WiSe 27/28')
})
