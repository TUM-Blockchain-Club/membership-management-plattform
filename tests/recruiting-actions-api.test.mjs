import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import ts from 'typescript'

const require = createRequire(import.meta.url)

// Runs the real /api/recruiting/applications/[id]/actions{,/preview} and /bulk route handlers, the
// real access guard and RPC wrappers, and the real E6 server module. Replaced: the signed-in
// member, the Supabase service client, and the email engine's dispatchMessage/getMessageState.

const MEMBERS = {
  1: { id: 1, Name: 'Pia President', Role: 'Board Member', Department: 'President', booking_url: 'https://cal.example.invalid/pia' },
  2: { id: 2, Name: 'Vic Vice', Role: 'Board Member', Department: 'IT & Development, Vice President', booking_url: null },
  3: { id: 3, Name: 'Bo Board', Role: 'Board Member', Department: '  ', booking_url: 'https://cal.example.invalid/bo' },
  10: { id: 10, Name: 'Dee Delegate', Role: 'Core Member', Department: 'Research', booking_url: null },
  12: { id: 12, Name: 'Pat Passive', Role: 'Core Member', Department: 'Research', booking_url: null },
}
const SCOPES = new Set([10])
const APP_ID = '11111111-2222-4333-8444-555555555555'
const APP_2 = '11111111-2222-4333-8444-666666666666'
const APP_3 = '11111111-2222-4333-8444-777777777777'
const UPDATED = '2026-12-10T09:00:00.123456+00:00'

const application = (id, overrides = {}) => ({
  id, cycle_id: 'wise-2026-27', full_name: '  Alex  Example', email: `${id.slice(-4)}@example.invalid`, stage: 'applied', outcome: null,
  owner_member_id: 3, co_interviewer_member_ids: [10], updated_at: UPDATED, ...overrides,
})

function setup({ memberId = 1, automation = true, transition, dispatch, messageState = 'queued', marks = [], messages = [] } = {}) {
  const state = { memberId, rpcCalls: [], dispatched: [], marks: new Set(marks), messages: structuredClone(messages) }
  const tables = {
    admin_assignments: () => [...SCOPES].map((member_id) => ({ member_id, scope: 'recruiting' })),
    members_main: () => Object.values(MEMBERS),
    recruiting_cycles: () => [{ id: 'wise-2026-27', name: 'Winter semester 2026/27', automation_enabled: automation }],
    recruiting_applications: () => [application(APP_ID), application(APP_2), application(APP_3)],
    recruiting_email_templates: () => [
      { key: 'acceptance', subject: 'Welcome, {{first_name}}!', body_md: 'Hi {{first_name}} ({{full_name}}), welcome to {{cycle_name}}.\nBook: {{booking_link}}\n{{sender_name}}, {{sender_role}}' },
      { key: 'rejection', subject: 'Your application', body_md: 'Hi {{first_name}}, sorry. {{sender_name}}' },
      { key: 'interview_invite', subject: 'Interview', body_md: '{{booking_link}}' },
    ],
    recruiting_potential_marks: () => [...state.marks].map((key) => { const [application_id, member_id] = key.split('|'); return { application_id, member_id: Number(member_id) } }),
    recruiting_messages: () => state.messages,
  }
  const db = {
    from(table) {
      const filters = []
      let updatePatch = null
      const rows = () => (tables[table]?.() ?? []).filter((row) => filters.every(([op, key, value]) => op === 'eq' ? row[key] === value : value.includes(row[key])))
      const execute = () => {
        const matched = rows()
        if (updatePatch) {
          for (const row of matched) Object.assign(row, updatePatch)
        }
        return { data: matched, error: null }
      }
      const query = {
        select() { return query },
        update(patch) { updatePatch = patch; return query },
        eq(key, value) { filters.push(['eq', key, value]); return query },
        in(key, values) { filters.push(['in', key, values]); return query },
        order() { return query },
        maybeSingle() { return Promise.resolve({ data: rows()[0] ?? null, error: null }) },
        then(onFulfilled, onRejected) { return Promise.resolve(execute()).then(onFulfilled, onRejected) },
      }
      return query
    },
    async rpc(name, args) {
      state.rpcCalls.push({ name, args })
      if (name === 'recruiting_transition') {
        const result = transition?.(args) ?? { ok: true, application: { ...application(args.p_application_id), updated_at: '2026-12-13T10:00:00+00:00' }, message_id: ['accept', 'reject', 'invite'].includes(args.p_action) ? `msg-${args.p_application_id.slice(-4)}` : null }
        return { data: result, error: null }
      }
      if (name === 'recruiting_toggle_potential') {
        const key = `${args.p_application_id}|${args.p_actor_member_id}`
        if (state.marks.has(key)) { state.marks.delete(key); return { data: { ok: true, marked: false }, error: null } }
        state.marks.add(key)
        return { data: { ok: true, marked: true }, error: null }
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
    '@/lib/server/recruiting/mail/dispatch': {
      dispatchMessage: async (id) => { state.dispatched.push(id); return dispatch ? dispatch(id) : { ok: true } },
    },
    '@/lib/server/recruiting/mail/store': { getMessageState: async () => messageState },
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

  const post = (body) => new Request('http://localhost/api/recruiting', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: typeof body === 'string' ? body : JSON.stringify(body),
  })
  const params = (applicationId) => ({ params: Promise.resolve({ applicationId }) })
  const actionsRoute = load('app/api/recruiting/applications/[applicationId]/actions/route.ts')
  const previewRoute = load('app/api/recruiting/applications/[applicationId]/actions/preview/route.ts')
  const bulkRoute = load('app/api/recruiting/applications/bulk/route.ts')
  const call = async (promise) => { const response = await promise; return { status: response.status, body: await response.json() } }
  return {
    state,
    load,
    as(id) { state.memberId = id },
    transitions: () => state.rpcCalls.filter((entry) => entry.name === 'recruiting_transition'),
    act: (body, id = APP_ID) => call(actionsRoute.POST(post(body), params(id))),
    context: (id = APP_ID) => call(actionsRoute.GET(new Request('http://localhost'), params(id))),
    preview: (body, id = APP_ID) => call(previewRoute.POST(post(body), params(id))),
    bulk: (body) => call(bulkRoute.POST(post(body))),
    model: load('app/dashboard/tabs/recruiting/actions/actionModel.ts'),
  }
}

const act = (action, payload, extra = {}) => ({ action, payload, expected_updated_at: UPDATED, ...extra })

test('actions: signed out 401, no access 403, delegates may act', async () => {
  const api = setup({ memberId: null })
  assert.equal((await api.act(act('withdraw'))).status, 401)
  api.as(12)
  assert.equal((await api.act(act('withdraw'))).status, 403)
  assert.equal((await api.preview({ action: 'reject' })).status, 403)
  assert.equal((await api.bulk({ action: 'reject', items: [{ id: APP_ID, expected_updated_at: UPDATED }] })).status, 403)
  assert.equal(api.transitions().length, 0)
  api.as(10)
  const done = await api.act(act('withdraw'))
  assert.equal(done.status, 200)
  assert.equal(api.transitions()[0].args.p_actor_member_id, 10)
})

test('actions: validates the action, token and every payload before calling the RPC', async () => {
  const api = setup()
  const expect400 = async (body, field) => {
    const result = await api.act(body)
    assert.equal(result.status, 400, JSON.stringify(result.body))
    assert.equal(result.body.error, 'invalid_payload')
    assert.equal(result.body.field, field)
    assert.equal(typeof result.body.message, 'string')
  }
  await expect400('not json', 'body')
  await expect400(act('promote'), 'action')
  await expect400({ action: 'withdraw' }, 'expected_updated_at')
  await expect400(act('withdraw', undefined, { expected_updated_at: 'yesterday' }), 'expected_updated_at')
  await expect400(act('withdraw', 'x'), 'payload')
  await expect400(act('schedule', {}), 'interview_at')
  await expect400(act('schedule', { interview_at: '2027-01-12T10:00' }), 'interview_at') // no offset: ambiguous
  await expect400(act('schedule', { interview_at: '2027-02-30T10:00:00Z' }), 'interview_at')
  await expect400(act('schedule', { interview_at: '2027-01-12T10:00:00Z', co_interviewer_member_ids: '3' }), 'co_interviewer_member_ids')
  await expect400(act('schedule', { interview_at: '2027-01-12T10:00:00Z', co_interviewer_member_ids: [3, -1] }), 'co_interviewer_member_ids')
  await expect400(act('schedule', { interview_at: '2027-01-12T10:00:00Z', co_interviewer_member_ids: [1, 2, 3, 10, 11, 13] }), 'co_interviewer_member_ids')
  await expect400(act('schedule', { interview_at: '2027-01-12T10:00:00Z', co_interviewer_member_ids: [3, 12] }), 'co_interviewer_member_ids') // 12 has no access
  await expect400(act('accept', { final_department: 'Sales' }), 'final_department')
  await expect400(act('reject', { reason: 'x'.repeat(501) }), 'reason')
  await expect400(act('reject', { reason: 42 }), 'reason')
  assert.equal(api.transitions().length, 0)
  assert.equal((await api.act(act('withdraw'), 'not-a-uuid')).status, 404)
})

test('actions: sends normalised payloads, drops unknown keys, passes the token unchanged', async () => {
  const api = setup()
  await api.act(act('schedule', { interview_at: '2027-01-12T11:00:00+01:00', co_interviewer_member_ids: [10, 3, 10], extra: true }))
  await api.act(act('accept', { final_department: 'Web3 Talents', reason: 'ignored' }))
  await api.act(act('accept', { final_department: null }))
  await api.act(act('reject', { reason: '  Not in Munich  ' }))
  await api.act(act('reject', { reason: '   ' }))
  await api.act(act('invite', { interview_at: 'ignored' }))
  const calls = api.transitions().map((entry) => entry.args)
  assert.deepEqual(calls[0], {
    p_actor_member_id: 1, p_application_id: APP_ID, p_action: 'schedule',
    p_payload: { interview_at: '2027-01-12T10:00:00.000Z', co_interviewer_member_ids: [10, 3] }, p_expected_updated_at: UPDATED,
  })
  assert.deepEqual(calls[1].p_payload, { final_department: 'Web3 Talents' })
  assert.deepEqual(calls[2].p_payload, {})
  assert.deepEqual(calls[3].p_payload, { reason: 'Not in Munich' })
  assert.deepEqual(calls[4].p_payload, {})
  assert.deepEqual(calls[5].p_payload, {})
})

test('actions: reopen needs a Board Member; everything else only access', async () => {
  const api = setup({ memberId: 10 })
  const denied = await api.act(act('reopen'))
  assert.equal(denied.status, 403)
  assert.match(denied.body.message, /Only Board Members can reopen a decision/)
  api.as(12)
  assert.equal((await api.act(act('reopen'))).status, 403)
  assert.equal(api.transitions().length, 0)
  api.as(3)
  assert.equal((await api.act(act('reopen'))).status, 200, 'a Board Member who is not President/VP may reopen')
  assert.equal(api.transitions()[0].args.p_action, 'reopen')
  assert.equal(api.transitions()[0].args.p_actor_member_id, 3)
})

test('actions: RPC errors map to statuses and friendly messages', async () => {
  for (const [rpc, status, pattern] of [
    [{ ok: false, error: 'conflict', application: {} }, 409, /^Someone else just updated this application\. Reload to see the latest state\.$/],
    [{ ok: false, error: 'missing_booking_link' }, 409, /booking link/],
    [{ ok: false, error: 'invalid_transition' }, 409, /moved on/],
    [{ ok: false, error: 'not_found' }, 404, /does not exist/],
    [{ ok: false, error: 'forbidden' }, 403, /permission/],
    [{ ok: false, error: 'invalid_payload', field: 'interview_at' }, 400, /interview at/],
  ]) {
    const api = setup({ transition: () => rpc })
    const result = await api.act(act('invite'))
    assert.equal(result.status, status, rpc.error)
    assert.equal(result.body.ok, false)
    assert.equal(result.body.error, rpc.error)
    assert.match(result.body.message, pattern)
    assert.deepEqual(api.state.dispatched, [], 'nothing is sent after a failed transition')
  }
})

test('actions: the queued email is dispatched at once and its outcome reported', async () => {
  const sent = setup()
  const invite = await sent.act(act('invite'))
  assert.equal(invite.status, 200)
  assert.deepEqual(sent.state.dispatched, [`msg-${APP_ID.slice(-4)}`])
  assert.deepEqual(invite.body.message, { id: `msg-${APP_ID.slice(-4)}`, state: 'sent' })
  assert.equal(invite.body.application.id, APP_ID)

  const notConfigured = await setup({ dispatch: () => ({ ok: false, error: 'not_configured' }) }).act(act('reject'))
  assert.deepEqual(notConfigured.body.message, { id: `msg-${APP_ID.slice(-4)}`, state: 'queued', error: 'not_configured' })

  const transient = await setup({ dispatch: () => ({ ok: false, error: 'Gmail 503' }), messageState: 'queued' }).act(act('accept'))
  assert.deepEqual(transient.body.message, { id: `msg-${APP_ID.slice(-4)}`, state: 'queued', error: 'Gmail 503' })

  const permanent = await setup({ dispatch: () => ({ ok: false, error: 'invalid_recipient' }), messageState: 'failed' }).act(act('accept'))
  assert.equal(permanent.status, 200, 'the transition itself succeeded')
  assert.deepEqual(permanent.body.message, { id: `msg-${APP_ID.slice(-4)}`, state: 'failed', error: 'invalid_recipient' })

  const quiet = setup()
  const withdrawn = await quiet.act(act('withdraw'))
  assert.equal(withdrawn.body.message, null)
  assert.deepEqual(quiet.state.dispatched, [])
})

test('preview: renders the DB template with the variables recruiting_transition snapshots', async () => {
  const api = setup({ memberId: 2 })
  const result = await api.preview({ action: 'accept' })
  assert.equal(result.status, 200)
  assert.equal(result.body.automation_enabled, true)
  assert.equal(result.body.email.to, application(APP_ID).email)
  assert.equal(result.body.to, result.body.email.to, 'flat fields mirror the email')
  assert.equal(result.body.email.subject, 'Welcome, Alex!')
  assert.match(result.body.email.text, /Hi Alex \( {2}Alex {2}Example\), welcome to Winter semester 2026\/27\./)
  assert.match(result.body.email.text, /Vic Vice, IT & Development, Vice President/)
  assert.match(result.body.email.html, /<!DOCTYPE html>/)
  assert.deepEqual(result.body.email.missing_variables, ['booking_link'], 'VP has no booking link')

  api.as(3) // blank Department falls back to Role
  const board = await api.preview({ action: 'accept' })
  assert.match(board.body.email.text, /Bo Board, Board Member/)
  assert.match(board.body.email.text, /Book: https:\/\/cal\.example\.invalid\/bo/)
  assert.deepEqual(board.body.email.missing_variables, [])

  assert.deepEqual((await api.preview({ action: 'withdraw' })).body, { ok: true, action: 'withdraw', automation_enabled: true, email: null })
  assert.equal((await api.preview({ action: 'nope' })).status, 400)
  assert.equal((await api.preview({ action: 'reject' }, '00000000-0000-4000-8000-000000000000')).status, 404)

  const off = await setup({ automation: false }).preview({ action: 'reject' })
  assert.deepEqual(off.body, { ok: true, action: 'reject', automation_enabled: false, email: null })
})

test('preview: the TypeScript variable builder mirrors the SQL snapshot', () => {
  const { model } = setup()
  const sql = readFileSync('supabase/recruiting.sql', 'utf8')
  // If one of these changes, update buildTransitionEmailVariables in actionModel.ts.
  assert.match(sql, /'first_name', public\.recruiting_first_name\(p_app\.full_name\)/)
  assert.match(sql, /select split_part\(public\.recruiting_trim\(coalesce\(p_full_name,''\)\), ' ', 1\)/)
  assert.match(sql, /'full_name', p_app\.full_name,/)
  assert.match(sql, /'cycle_name', coalesce\(\(select c\.name from public\.recruiting_cycles c where c\.id = p_app\.cycle_id\), ''\)/)
  assert.match(sql, /'sender_name', coalesce\(v_actor\."Name", ''\),/)
  assert.match(sql, /'sender_role', coalesce\(nullif\(btrim\(coalesce\(v_actor\."Department", ''\)\), ''\), btrim\(coalesce\(v_actor\."Role", ''\)\)\),/)
  assert.match(sql, /'booking_link', coalesce\(v_actor\.booking_url, ''\)\),/)
  assert.deepEqual(model.buildTransitionEmailVariables({
    fullName: '\t Maria  de la Cruz ', cycleName: null, actor: { Name: null, Department: null, Role: ' Board Member ', booking_url: null },
  }), { first_name: 'Maria', full_name: '\t Maria  de la Cruz ', cycle_name: '', sender_name: '', sender_role: 'Board Member', booking_link: '' })
})

test('context: viewer, automation and co-interviewer choices (board + delegates)', async () => {
  const api = setup({ memberId: 10 })
  const result = await api.context()
  assert.equal(result.status, 200)
  assert.deepEqual(result.body.viewer, { member_id: 10, capabilities: { access: true, edit_templates: false, manage_cycles: false }, booking_url: null })
  assert.deepEqual(result.body.cycle, { id: 'wise-2026-27', name: 'Winter semester 2026/27', automation_enabled: true })
  assert.deepEqual(result.body.interviewers.map((member) => member.id), [3, 10, 1, 2])
  assert.equal(result.body.members[3].name, 'Bo Board')
  assert.equal((await api.context('00000000-0000-4000-8000-000000000000')).status, 404)
})

test('bulk: validates, caps at 100 and reports per item', async () => {
  const api = setup({ transition: (args) => args.p_application_id === APP_2
    ? { ok: false, error: 'conflict', application: {} }
    : { ok: true, application: application(args.p_application_id), message_id: `msg-${args.p_application_id.slice(-4)}` } })
  const items = [APP_ID, APP_2, APP_3].map((id) => ({ id, expected_updated_at: UPDATED }))
  for (const [body, field] of [
    [{ action: 'accept', items }, 'action'],
    [{ action: 'reject', items: [] }, 'items'],
    [{ action: 'reject', items: Array.from({ length: 101 }, (_, index) => ({ id: `11111111-2222-4333-8444-${String(index).padStart(12, '0')}`, expected_updated_at: UPDATED })) }, 'items'],
    [{ action: 'reject', items: [{ id: APP_ID }] }, 'items'],
    [{ action: 'reject', items: [{ id: 'x', expected_updated_at: UPDATED }] }, 'items'],
    [{ action: 'reject', items, payload: { reason: 'y'.repeat(501) } }, 'reason'],
  ]) {
    const result = await api.bulk(body)
    assert.equal(result.status, 400, field)
    assert.equal(result.body.field, field)
  }
  assert.equal(api.transitions().length, 0)

  const result = await api.bulk({ action: 'reject', items: [...items, items[0]], payload: { reason: ' Too far ' } })
  assert.equal(result.status, 200)
  assert.equal(result.body.succeeded, 2)
  assert.equal(result.body.failed, 1)
  assert.deepEqual(result.body.results.map((item) => [item.id, item.ok, item.error ?? null]), [[APP_ID, true, null], [APP_2, false, 'conflict'], [APP_3, true, null]])
  assert.match(result.body.results[1].message, /Someone else just updated/)
  assert.deepEqual(result.body.results[0].email, { id: `msg-${APP_ID.slice(-4)}`, state: 'sent' })
  assert.deepEqual(api.state.dispatched, [`msg-${APP_ID.slice(-4)}`, `msg-${APP_3.slice(-4)}`], 'emails go out one by one')
  assert.ok(api.transitions().every((entry) => entry.args.p_action === 'reject' && entry.args.p_payload.reason === 'Too far'))
})

test('bulk: mark potential only adds marks (never toggles one off)', async () => {
  const api = setup({ memberId: 3, marks: [`${APP_2}|3`] })
  const result = await api.bulk({ action: 'mark_potential', items: [{ id: APP_ID }, { id: APP_2 }] })
  assert.equal(result.status, 200)
  assert.deepEqual(result.body.results, [{ id: APP_ID, ok: true, changed: true }, { id: APP_2, ok: true, changed: false }])
  assert.ok(api.state.marks.has(`${APP_ID}|3`) && api.state.marks.has(`${APP_2}|3`))
})

test('model: action bar buttons and disabled reasons', () => {
  const { model } = setup()
  const board = { access: true, edit_templates: true, manage_cycles: true }
  const delegate = { access: true, edit_templates: false, manage_cycles: false }
  const summary = (buttons) => buttons.map((button) => `${button.action}:${button.kind}:${button.enabled ? 'on' : button.disabledReason}`)
  assert.deepEqual(summary(model.getActionButtons({ stage: 'applied', outcome: null }, board, { hasBookingLink: true })),
    ['invite:primary:on', 'accept:secondary:on', 'reject:secondary:on', 'withdraw:menu:on'])
  const noLink = model.getActionButtons({ stage: 'applied', outcome: null }, board, { hasBookingLink: false })
  assert.match(noLink[0].disabledReason, /Add your booking link first/)
  assert.equal(noLink[1].enabled, false, 'accept needs the link too')
  assert.equal(noLink[2].enabled, true, 'reject does not')
  assert.deepEqual(summary(model.getActionButtons({ stage: 'scheduled', outcome: null }, board, { hasBookingLink: true })).slice(0, 2),
    ['mark_interviewed:primary:on', 'schedule:secondary:on'])
  assert.deepEqual(summary(model.getActionButtons({ stage: 'interviewed', outcome: 'rejected' }, delegate, { hasBookingLink: true })),
    ['accept:secondary:Already decided.', 'reject:secondary:Already decided.', 'reopen:primary:Only Board Members can reopen a decision.'])
  assert.deepEqual(summary(model.getActionButtons({ stage: 'invited', outcome: 'accepted' }, board, { hasBookingLink: true })),
    ['accept:secondary:Already decided. Reopen it first.', 'reject:secondary:Already decided. Reopen it first.', 'reopen:primary:on'])
  assert.deepEqual(model.getActionButtons({ stage: 'applied', outcome: null }, { access: false, edit_templates: false, manage_cycles: false }, { hasBookingLink: true }), [])
  assert.equal(model.topRatedDepartment({ Marketing: 3, Research: 5, Industry: 5 }), null, 'ties return null')
  assert.deepEqual(model.topRatedDepartments({ Marketing: 3, Research: 5, Industry: 5 }), ['Industry', 'Research'])
  assert.equal(model.topRatedDepartment({ Marketing: 3, Industry: 5 }), 'Industry')
  assert.equal(model.topRatedDepartment({ 'External Affairs': 5, Marketing: 2 }), 'External Relations')
  assert.equal(model.topRatedDepartment({}), null)
})

test('actions: accept override_reason, mark_interviewed interviewed_at, and obsolete message cancellation', async () => {
  const api = setup({
    messages: [
      { id: 'm1', application_id: APP_ID, direction: 'out', state: 'queued', template_key: 'interview_invite', last_error: null },
      { id: 'm2', application_id: APP_ID, direction: 'out', state: 'queued', template_key: 'acceptance', last_error: null },
      { id: 'm3', application_id: APP_ID, direction: 'out', state: 'sent', template_key: 'interview_invite', last_error: null },
    ],
  })
  assert.equal((await api.act(act('accept', { override_reason: 'x'.repeat(501) }))).status, 400)
  assert.equal((await api.act(act('accept', { override_reason: 123 }))).status, 400)
  assert.equal((await api.act(act('mark_interviewed', { interviewed_at: '2027-01-12T10:00' }))).status, 400)

  const accepted = await api.act(act('accept', { final_department: 'External Affairs', override_reason: '  Strong referral  ' }))
  assert.equal(accepted.status, 200)
  assert.deepEqual(api.transitions()[0].args.p_payload, { final_department: 'External Relations', override_reason: 'Strong referral' })
  // Obsolete queued interview_invite was cancelled, while acceptance & already-sent invite stayed untouched.
  assert.equal(api.state.messages[0].state, 'failed')
  assert.equal(api.state.messages[0].last_error, 'superseded_by_transition')
  assert.equal(api.state.messages[1].state, 'queued')
  assert.equal(api.state.messages[2].state, 'sent')

  const interviewed = await api.act(act('mark_interviewed', { interviewed_at: '2027-01-12T11:00:00+01:00' }))
  assert.equal(interviewed.status, 200)
  assert.deepEqual(api.transitions()[1].args.p_payload, { interviewed_at: '2027-01-12T10:00:00.000Z' })

  const interviewedDefault = await api.act(act('mark_interviewed', {}))
  assert.equal(interviewedDefault.status, 200)
  assert.deepEqual(api.transitions()[2].args.p_payload, {})
})

test('mail delivery status, template eligibility, and follow-up visibility in history', async () => {
  const api = setup()
  const ctx = await api.context()
  assert.equal(ctx.status, 200)
  assert.deepEqual(ctx.body.mail_delivery, { mode: 'disabled', configured: false, preview_recipient: null })

  const mailConfig = api.load('lib/server/recruiting/mail/config.ts')
  assert.deepEqual(mailConfig.getMailDeliveryStatus({}), { mode: 'disabled', configured: false, preview_recipient: null })
  assert.deepEqual(
    mailConfig.getMailDeliveryStatus({
      VERCEL_ENV: 'preview',
      VERCEL_GIT_COMMIT_REF: 'feat/recruiting',
      RECRUITING_PREVIEW_RECIPIENT: 'Test@Example.Invalid',
      RECRUITING_PREVIEW_GMAIL_JSON: JSON.stringify({ client_id: 'c', client_secret: 's', refresh_token: 'r' }),
    }),
    { mode: 'preview', configured: true, preview_recipient: 'test@example.invalid' },
  )
  assert.deepEqual(
    mailConfig.getMailDeliveryStatus({
      VERCEL_ENV: 'production',
      RECRUITING_GMAIL_OAUTH_JSON: JSON.stringify({ client_id: 'c', client_secret: 's', refresh_token: 'r' }),
    }),
    { mode: 'live', configured: true, preview_recipient: null },
  )

  const history = api.load('lib/server/recruiting/mail/history.ts')
  const makeHistoryDb = (messageState) => ({
    from(table) {
      const q = {
        select() { return q },
        eq() { return q },
        order() { return q },
        maybeSingle() {
          if (table === 'recruiting_applications') {
            return Promise.resolve({
              data: {
                id: APP_ID, cycle_id: 'wise-2026-27', email: 'a@example.invalid', stage: 'invited', outcome: null,
                submitted_at: '2026-12-01T10:00:00Z', interview_at: null, last_outbound_at: null, last_inbound_at: null,
                unresponsive_at: null, gmail_thread_id: null, follow_up_count: 0, next_follow_up_at: '2026-12-10T10:00:00Z',
              },
              error: null,
            })
          }
          return Promise.resolve({ data: { automation_enabled: true }, error: null })
        },
        then(onFulfilled, onRejected) {
          if (table === 'recruiting_messages') {
            return Promise.resolve({
              data: [{
                id: 'm-1', cycle_id: 'wise-2026-27', application_id: APP_ID, direction: 'out', template_key: 'interview_invite',
                variables: {}, subject: 'Invite', triggered_by_member_id: 1, state: messageState, attempts: 0,
                next_attempt_at: '2026-12-01T10:00:00Z', claimed_at: null, last_error: null, gmail_message_id: null,
                gmail_thread_id: null, sent_at: messageState === 'sent' ? '2026-12-01T10:05:00Z' : null,
                received_at: null, created_at: '2026-12-01T10:00:00Z', updated_at: '2026-12-01T10:00:00Z',
              }],
              error: null,
            }).then(onFulfilled, onRejected)
          }
          return Promise.resolve({ count: 0, error: null }).then(onFulfilled, onRejected)
        },
      }
      return q
    },
  })

  const queuedHistory = await history.listApplicationMessages(makeHistoryDb('queued'), APP_ID)
  assert.equal(queuedHistory.application.next_follow_up_at, null, 'unsent invite hides pending follow-up due date')
  assert.deepEqual(queuedHistory.mail_delivery, { mode: 'disabled', configured: false, preview_recipient: null })

  const sentHistory = await history.listApplicationMessages(makeHistoryDb('sent'), APP_ID)
  assert.equal(sentHistory.application.next_follow_up_at, '2026-12-10T10:00:00Z', 'sent invite exposes follow-up due date')
})
