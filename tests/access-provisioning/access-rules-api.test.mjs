import assert from 'node:assert/strict'
import test, { describe } from 'node:test'
import { loadProvisioningModule } from './contract.helper.mjs'

// Fictional data. The routes, the permission helper, the rulebook and the adapters'
// role catalogs are the real modules; only the request session and database are fakes.
let session
let calls
let db

const MEMBERS = [
  { id: 1, Name: 'Ada', Status: 'Active', Role: 'Core Member', Department: 'Research' },
  { id: 2, Name: 'Ben', Status: 'Advisor', Role: 'Core Member', Department: 'Research' },
  { id: 3, Name: 'Eve', Status: 'Active', Role: 'Board Member', Department: 'IT & Development' },
]

const freshDb = () => ({
  members_main: MEMBERS.map((member) => ({ ...member })),
  access_provisioning_rules: [
    {
      id: 'r1',
      platform_id: 'google-workspace',
      subject_type: 'department',
      subject_value: 'Research',
      target_role: 'MEMBER',
      metadata: { groups: ['research@tum-blockchain.com'], preserveUserAccounts: true },
      enabled: false,
      version: 2,
      updated_at: '2026-12-08T20:13:01Z',
    },
    {
      id: 'r2',
      platform_id: 'github',
      subject_type: 'governance_role',
      subject_value: 'head_of_it',
      target_role: 'admin',
      metadata: {},
      enabled: true,
      version: 1,
      updated_at: null,
    },
    {
      id: 'r3',
      platform_id: 'strapi',
      subject_type: 'default',
      subject_value: '*',
      target_role: null,
      metadata: {},
      enabled: true,
      version: 1,
      updated_at: null,
    },
  ],
  access_provisioning_grants: [],
})

function query(table, columns) {
  calls.push(['select', table, columns])
  const filters = []
  const builder = {
    eq(column, value) {
      filters.push([column, value])
      return builder
    },
    then(resolve, reject) {
      const rows = db[table].filter((row) => filters.every(([column, value]) => row[column] === value))
      return Promise.resolve({ data: rows.map((row) => ({ ...row })), error: null }).then(resolve, reject)
    },
  }
  return builder
}

const client = {
  from: (table) => ({ select: (columns) => query(table, columns) }),
  rpc: async (name, args) => {
    calls.push(['rpc', name, args])
    if (name === 'can_manage_access_provisioning') return { data: session.allowed, error: null }
    if (name === 'access_management_allows') return { data: args.p_member_id === 3, error: null }
    if (name !== 'upsert_access_provisioning_rule') throw new Error(`unexpected rpc ${name}`)
    if (session.rpcError) return { data: null, error: session.rpcError }
    const existing = db.access_provisioning_rules.find(
      (rule) =>
        rule.platform_id === args.p_platform_id &&
        rule.subject_type === args.p_subject_type &&
        rule.subject_value === args.p_subject_value,
    )
    const saved = {
      ...(existing ?? {
        id: 'new',
        platform_id: args.p_platform_id,
        subject_type: args.p_subject_type,
        subject_value: args.p_subject_value,
        version: 0,
      }),
      target_role: args.p_target_role,
      metadata: args.p_metadata,
      enabled: args.p_enabled,
    }
    saved.version = (existing?.version ?? 0) + 1 + (session.concurrentWrite ? 1 : 0)
    return { data: saved, error: null }
  },
}

const mocks = {
  'server-only': {},
  'next/server': { NextResponse: { json: Response.json } },
  '@/lib/server/requestMember': {
    getRequestMember: async () => ({
      user: session.user,
      member: session.member ?? null,
      isDevBypass: session.bypass === true,
      supabase: client,
      dataClient: client,
    }),
  },
}
const rulesRoute = loadProvisioningModule('app/api/access-rules/route.ts', mocks)
const previewRoute = loadProvisioningModule('app/api/access-rules/preview/route.ts', mocks)

const json = (body) =>
  new Request('http://localhost/api/access-rules', {
    method: 'PUT',
    body: JSON.stringify(body),
    headers: { 'Content-Type': 'application/json' },
  })
const put = (body) => rulesRoute.PUT(json(body))
const post = (body) => previewRoute.POST(json(body))
const upserts = () => calls.filter(([kind, name]) => kind === 'rpc' && name === 'upsert_access_provisioning_rule')

const enableResearch = {
  platformId: 'google-workspace',
  subjectType: 'department',
  subjectValue: 'Research',
  targetRole: 'MEMBER',
  enabled: true,
  expectedVersion: 2,
  metadataPatch: { groups: ['research@tum-blockchain.com'] },
}

test.beforeEach(() => {
  session = { user: { id: 'u' }, allowed: true }
  calls = []
  db = freshDb()
})

describe('permission', () => {
  test('every route rejects signed-out and unauthorized users before reading data', async () => {
    for (const request of [() => rulesRoute.GET(), () => put(enableResearch), () => post(enableResearch)]) {
      session = { user: null }
      calls = []
      const signedOut = await request()
      assert.equal(signedOut.status, 401)
      assert.match(signedOut.headers.get('cache-control'), /private, no-store/)

      session = { user: { id: 'u' }, allowed: false }
      calls = []
      const denied = await request()
      assert.equal(denied.status, 403)
      assert.match(denied.headers.get('cache-control'), /private, no-store/)
      assert.deepEqual(
        calls.filter(([kind]) => kind === 'select'),
        [],
      )
      assert.deepEqual(upserts(), [])
    }
  })

  test('the local bypass may view the rules but cannot save them', async () => {
    session = {
      user: null,
      bypass: true,
      member: { id: 3, Status: 'Active', Role: 'Board Member', Department: 'IT & Development' },
    }
    assert.equal((await rulesRoute.GET()).status, 200)
    const response = await put(enableResearch)
    assert.equal(response.status, 403)
    assert.match((await response.json()).error, /signed-in session/)
    assert.deepEqual(upserts(), [])
  })
})

describe('GET /api/access-rules', () => {
  test('returns platforms with catalogs, rows with counts, and every rule of a known platform', async () => {
    const response = await rulesRoute.GET()
    assert.equal(response.status, 200)
    assert.match(response.headers.get('cache-control'), /private, no-store/)
    const body = await response.json()

    const github = body.platforms.find((platform) => platform.id === 'github')
    assert.equal(github.mode, 'automated')
    assert.ok(github.roles.some((role) => role.id === 'admin' && role.privileged))
    assert.deepEqual(
      body.rows.filter((row) => row.parentId === null).map((row) => row.subjectValue),
      [
        '*',
        'president',
        'vice_president',
        'board_member',
        'IT & Development',
        'Research',
        'Passive',
        'Honorary',
        'Alumni',
        'Advisor',
        'Left',
        'Kicked out',
      ],
    )
    assert.deepEqual(
      body.rows.find((row) => row.id === 'department:research'),
      {
        id: 'department:research',
        subjectKey: 'department:research',
        subjectType: 'department',
        subjectValue: 'Research',
        label: 'Research',
        group: 'departments',
        parentId: null,
        depth: 0,
        memberCount: 1,
        childCount: 1,
      },
    )
    // Members are rows of their own, so they can be set apart; only names are read, never addresses.
    assert.deepEqual(
      body.rows.filter((row) => row.parentId === 'status:Advisor').map((row) => [row.label, row.subjectKey]),
      [['Ben', 'member:2']],
    )
    const memberSelect = calls.find(([kind, table]) => kind === 'select' && table === 'members_main')
    assert.ok(!/Email|GitHub/.test(memberSelect[2]))
    // Disabled rules are included; rules of retired platforms are not.
    assert.deepEqual(
      body.rules.map((rule) => [rule.id, rule.enabled, rule.version]),
      [
        ['r1', false, 2],
        ['r2', true, 1],
      ],
    )
    // Every subject has a cell per platform.
    assert.equal(body.cells['member:3'].github.effective.role, 'admin')
    assert.equal(body.cells['member:3'].github.effective.source, 'Head of IT & Development')
  })
})

describe('POST /api/access-rules/preview', () => {
  test('computes gains and changes in memory without saving', async () => {
    const response = await post(enableResearch)
    assert.equal(response.status, 200)
    assert.match(response.headers.get('cache-control'), /private, no-store/)
    const body = await response.json()
    // This fake database has no Google Workspace "everyone" rule, so the active member gains access.
    // A department rule never reaches the advisor: advisors have their own row.
    assert.deepEqual(body.counts, { gain: 1, lose: 0, role: 0, details: 0 })
    assert.deepEqual(
      body.entries.map((entry) => [entry.name, entry.memberStatus, entry.afterRole, entry.added]),
      [['Ada', 'Active', 'MEMBER', ['research@tum-blockchain.com']]],
    )
    assert.deepEqual(upserts(), [])
  })

  test('rejects an outdated version before showing an impact', async () => {
    const response = await post({ ...enableResearch, expectedVersion: 1 })
    assert.equal(response.status, 409)
  })
})

describe('PUT /api/access-rules', () => {
  test('saves through the RPC with the session client and keeps untouched metadata', async () => {
    const response = await put({ ...enableResearch, metadataPatch: {} })
    assert.equal(response.status, 200)
    assert.match(response.headers.get('cache-control'), /private, no-store/)
    const [[, , args]] = upserts()
    assert.deepEqual(args, {
      p_platform_id: 'google-workspace',
      p_subject_type: 'department',
      p_subject_value: 'Research',
      p_target_role: 'MEMBER',
      p_metadata: { groups: ['research@tum-blockchain.com'], preserveUserAccounts: true },
      p_enabled: true,
    })
    const body = await response.json()
    assert.deepEqual([body.rule.version, body.rule.enabled, body.concurrentChange], [3, true, false])
  })

  test('rejects a role outside the catalog', async () => {
    const response = await put({ ...enableResearch, targetRole: 'OWNER' })
    assert.equal(response.status, 400)
    assert.match((await response.json()).error, /not a Google Workspace role/)
    assert.deepEqual(upserts(), [])
  })

  test('rejects a subject that is not a matrix row', async () => {
    const response = await put({ ...enableResearch, subjectValue: 'Sales', expectedVersion: null })
    assert.equal(response.status, 400)
    assert.match((await response.json()).error, /not in the rulebook/)
    assert.deepEqual(upserts(), [])
  })

  test('rejects a stale version with 409 and the reload message', async () => {
    const response = await put({ ...enableResearch, expectedVersion: 1 })
    assert.equal(response.status, 409)
    assert.equal((await response.json()).error, 'Someone else changed this rule. Reload to see the latest version.')
    assert.deepEqual(upserts(), [])
  })

  test('rejects an unknown platform, a malformed body and a database permission error', async () => {
    assert.equal((await put({ ...enableResearch, platformId: 'strapi' })).status, 400)
    assert.equal(
      (await rulesRoute.PUT(new Request('http://localhost', { method: 'PUT', body: 'not json' }))).status,
      400,
    )
    session.rpcError = { code: '42501', message: 'details that must not leak' }
    const denied = await put(enableResearch)
    assert.equal(denied.status, 403)
    assert.doesNotMatch((await denied.json()).error, /must not leak/)
  })

  test('skips the RPC when nothing changed and reports a write that landed concurrently', async () => {
    const unchanged = await put({ ...enableResearch, enabled: false })
    assert.equal(unchanged.status, 200)
    assert.deepEqual(upserts(), [])

    session.concurrentWrite = true
    const raced = await put(enableResearch)
    assert.equal((await raced.json()).concurrentChange, true)
  })

  test('creates a rule for a cell that has none', async () => {
    const response = await put({
      platformId: 'tally',
      subjectType: 'governance_role',
      subjectValue: 'board_member',
      targetRole: 'member',
      enabled: true,
      expectedVersion: null,
      metadataPatch: {},
    })
    assert.equal(response.status, 200)
    const [[, , args]] = upserts()
    assert.deepEqual(
      [args.p_platform_id, args.p_subject_value, args.p_target_role, args.p_metadata],
      ['tally', 'board_member', 'member', {}],
    )
  })

  test('saves No access for a member and refuses a role that is not available', async () => {
    const blocked = await put({
      platformId: 'github',
      subjectType: 'member',
      subjectValue: '1',
      targetRole: null,
      noAccess: true,
      enabled: true,
      expectedVersion: null,
    })
    assert.equal(blocked.status, 200)
    const [[, , args]] = upserts()
    assert.deepEqual(
      [args.p_subject_type, args.p_subject_value, args.p_target_role, args.p_metadata],
      ['member', '1', null, { noAccess: true }],
    )

    const owner = await put({
      platformId: 'tally',
      subjectType: 'status',
      subjectValue: 'Advisor',
      targetRole: 'owner',
      enabled: true,
      expectedVersion: null,
    })
    assert.equal(owner.status, 400)
    assert.match((await owner.json()).error, /not owned by the club/)
  })

  test('Access Management takes only its three seats or a single member', async () => {
    const department = await put({
      platformId: 'access-management',
      subjectType: 'department',
      subjectValue: 'Research',
      targetRole: 'manager',
      enabled: true,
      expectedVersion: null,
    })
    assert.equal(department.status, 400)
    assert.match((await department.json()).error, /only be set for its seats or a single member/)
    const board = await put({
      platformId: 'access-management',
      subjectType: 'governance_role',
      subjectValue: 'board_member',
      targetRole: 'manager',
      enabled: true,
      expectedVersion: null,
    })
    assert.equal(board.status, 400)
    assert.deepEqual(upserts(), [])
    const member = await put({
      platformId: 'access-management',
      subjectType: 'member',
      subjectValue: '1',
      targetRole: 'manager',
      enabled: true,
      expectedVersion: null,
    })
    assert.equal(member.status, 200)
    assert.equal(upserts().length, 1)
  })

  test('a change that would leave nobody with Access Management returns the database message', async () => {
    session.rpcError = {
      code: '23514',
      message: 'Nobody would be able to open Access Management. Give someone else access first.',
    }
    const response = await put({
      platformId: 'access-management',
      subjectType: 'governance_role',
      subjectValue: 'head_of_it',
      targetRole: null,
      noAccess: true,
      enabled: true,
      expectedVersion: null,
    })
    assert.equal(response.status, 409)
    assert.match((await response.json()).error, /Give someone else access first/)
  })

  test('Pitch has no rules of its own: saving one is refused, and its cells follow Google Workspace', async () => {
    const response = await put({
      platformId: 'pitch',
      subjectType: 'default',
      subjectValue: '*',
      targetRole: 'admin',
      enabled: true,
      expectedVersion: null,
    })
    assert.equal(response.status, 400)
    assert.match((await response.json()).error, /Pitch follows Google Workspace and has no rules of its own/)
    assert.deepEqual(upserts(), [])
    const body = await (await rulesRoute.GET()).json()
    const pitch = body.platforms.find((platform) => platform.id === 'pitch')
    assert.deepEqual(
      pitch.roles.map((role) => role.id),
      ['admin'],
    )
    assert.deepEqual(pitch.derivedFrom, { platformId: 'google-workspace', role: 'admin', exceptRoles: ['SUSPENDED'] })
    for (const [key, cells] of Object.entries(body.cells)) {
      const google = cells['google-workspace']?.effective.role ?? null
      assert.equal(cells.pitch?.effective.role ?? null, google ? 'admin' : null, key)
    }
  })
})
