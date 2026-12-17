// The group and team list behind the Rules tab pickers. Fictional data; the database,
// the vault and the platform are fakes, and nothing is ever written to a platform.
import assert from 'node:assert/strict'
import test from 'node:test'
import { load } from './helpers/load-ts-module.mjs'

const platforms = load('lib/accessOverview.ts')
const accessRules = load('lib/accessRules.ts')
let session, db, writes, adapterCalls, adapterError

const SEEDED = ['members', 'board'].map((name) => ({
  platform_id: 'google-workspace',
  kind: 'group',
  resource_key: `${name}@tum-blockchain.com`,
  name: null,
  description: null,
  member_count: null,
  hidden: false,
  missing_since: null,
}))

function table(name) {
  const filters = []
  const builder = {
    select() {
      return builder
    },
    eq(column, value) {
      filters.push((row) => row[column] === value)
      return builder
    },
    not(column) {
      filters.push((row) => row[column] !== null && row[column] !== undefined)
      return builder
    },
    then(resolve, reject) {
      return Promise.resolve({
        data: (db[name] ?? []).filter((row) => filters.every((f) => f(row))).map((row) => ({ ...row })),
        error: null,
      }).then(resolve, reject)
    },
  }
  return builder
}

const sessionClient = {
  rpc: async (name) => {
    assert.equal(name, 'can_manage_access_provisioning')
    return { data: session.allowed, error: null }
  },
  from: (name) => table(name),
}

// The service-role client: records every write and applies it to the fake database.
const store = {
  from(name) {
    const filters = []
    const run = (op, apply) => {
      writes.push([op, name])
      apply()
      return Promise.resolve({ error: null })
    }
    const scoped = (op, apply) => {
      const chain = {
        eq(column, value) {
          filters.push([column, value])
          return chain
        },
        then(resolve, reject) {
          return run(op, apply).then(resolve, reject)
        },
      }
      return chain
    }
    const matches = (row) => filters.every(([column, value]) => row[column] === value)
    return {
      upsert(rows, { onConflict }) {
        const keys = onConflict.split(',')
        const list = Array.isArray(rows) ? rows : [rows]
        return run('upsert', () => {
          db[name] ??= []
          for (const row of list) {
            const index = db[name].findIndex((existing) => keys.every((key) => existing[key] === row[key]))
            if (index >= 0) db[name][index] = { ...db[name][index], ...row }
            else db[name].push({ ...row })
          }
        })
      },
      insert(rows) {
        return run('insert', () => {
          db[name] ??= []
          db[name].push(...rows)
        })
      },
      update(values) {
        return scoped('update', () => {
          db[name] = db[name].map((row) => (matches(row) ? { ...row, ...values } : row))
        })
      },
      delete() {
        return scoped('delete', () => {
          db[name] = (db[name] ?? []).filter((row) => !matches(row))
        })
      },
    }
  },
}

const google = {
  id: 'google-workspace',
  displayName: 'Google Workspace',
  ruleMetadataLists: ['groups'],
  async listResources(_ctx, options) {
    adapterCalls.push(options)
    if (adapterError) throw new Error('remote details')
    return {
      kind: 'group',
      resources: [
        {
          key: 'members@tum-blockchain.com',
          name: 'Members',
          members: [
            { identifier: 'ada@tum-blockchain.com', role: 'MEMBER' },
            { identifier: 'guest@example.org', role: 'MEMBER' },
          ],
        },
        { key: 'old-project@tum-blockchain.com', name: 'Old project', members: [] },
      ],
    }
  },
}

const provisioning = {
  canManageAccessProvisioning: () => false,
  getAccessVaultAdminClient: () => ({}),
  createSupabaseVaultSecretProvider: () => ({}),
  createInMemorySecretProvider: () => ({}),
  defaultAdapterRegistry: { require: (id) => (id === 'google-workspace' ? google : { id, ruleMetadataLists: [] }) },
}
const guard = load('lib/server/accessOverview.ts', {
  'server-only': {},
  '@/lib/server/requestMember': {
    getRequestMember: async () => ({
      user: session.user,
      member: null,
      isDevBypass: false,
      supabase: sessionClient,
      dataClient: sessionClient,
    }),
  },
  '@/lib/server/access-provisioning': provisioning,
  '@/lib/server/access-provisioning/desired': {
    loadDesiredAccessState: async () => ({}),
    platformsAffectedByRules: (id) => [id],
  },
  '@/lib/server/access-provisioning/overview': {},
  '@/lib/accessOverview': platforms,
})
const resources = load('lib/server/accessResources.ts', {
  'server-only': {},
  '@/lib/accessOverview': platforms,
  '@/lib/accessRules': accessRules,
  '@/lib/server/access-provisioning': provisioning,
  '@/lib/server/access-provisioning/policy': { normalizeGitHubHandle: (value) => value?.trim() || undefined },
  '@/lib/server/accessOverview': guard,
  '@/lib/server/supabaseAdmin': { getSupabaseAdminClient: () => store },
})
const route = load('app/api/access-resources/[platform]/route.ts', {
  'next/server': { NextResponse: { json: Response.json } },
  '@/lib/server/accessOverview': guard,
  '@/lib/server/accessResources': resources,
})
const call = (method, platform = 'google-workspace', body) =>
  route[method](
    new Request(`http://localhost/api/access-resources/${platform}`, {
      method,
      ...(body !== undefined ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
    }),
    { params: Promise.resolve({ platform }) },
  )

test.beforeEach(() => {
  session = { user: { id: 'u' }, allowed: true }
  writes = []
  adapterCalls = []
  adapterError = false
  db = {
    access_provisioning_resources: SEEDED.map((row) => ({ ...row })),
    access_provisioning_resource_settings: [{ platform_id: 'google-workspace', kind: 'group', baseline_read_at: null }],
    access_provisioning_resource_memberships: [],
    members_main: [{ id: 1, 'TBC Email': 'Ada@tum-blockchain.com', GitHub: null }],
  }
})

test('both methods reject signed-out and unauthorized users before reading anything', async () => {
  for (const method of ['GET', 'POST']) {
    session = { user: null }
    assert.equal((await call(method)).status, 401)
    session = { user: { id: 'u' }, allowed: false }
    assert.equal((await call(method)).status, 403)
  }
  assert.deepEqual(adapterCalls, [])
  assert.deepEqual(writes, [])
})

test('only platforms with a picker are served', async () => {
  assert.equal((await call('GET', 'tally')).status, 404)
  assert.equal((await call('GET', 'nope')).status, 404)
})

test('GET returns the stored list and never calls the platform', async () => {
  const response = await call('GET')
  assert.equal(response.status, 200)
  assert.match(response.headers.get('cache-control'), /private, no-store/)
  const body = await response.json()
  assert.deepEqual(
    body.resources.map((resource) => resource.key),
    ['board@tum-blockchain.com', 'members@tum-blockchain.com'],
  )
  assert.equal(body.readAt, null)
  assert.deepEqual(adapterCalls, [])
  assert.deepEqual(writes, [])
})

test('the first read hides groups that are not listed, and records who is in each', async () => {
  const body = await (await call('POST')).json()
  assert.deepEqual(JSON.parse(JSON.stringify(adapterCalls)), [{ includeMembers: true }])
  // old-project existed at the first read, so it is hidden; board@ was not found, so it is no longer offered.
  assert.deepEqual(
    body.resources.map((resource) => resource.key),
    ['members@tum-blockchain.com'],
  )
  assert.equal(
    db.access_provisioning_resources.find((row) => row.resource_key === 'old-project@tum-blockchain.com').hidden,
    true,
  )
  assert.ok(
    db.access_provisioning_resources.find((row) => row.resource_key === 'board@tum-blockchain.com').missing_since,
  )
  assert.deepEqual(
    db.access_provisioning_resource_memberships.map((row) => [row.resource_key, row.identifier, row.member_id]),
    [
      ['members@tum-blockchain.com', 'ada@tum-blockchain.com', 1],
      ['members@tum-blockchain.com', 'guest@example.org', null],
    ],
  )
  assert.deepEqual(body.memberships, { 1: ['members@tum-blockchain.com'] })
  assert.ok(body.readAt)
})

test('a group created after the first read is offered automatically', async () => {
  await call('POST')
  google.listResources = ((original) => async (ctx, options) => {
    const result = await original(ctx, options)
    return {
      ...result,
      resources: [...result.resources, { key: 'hackathon@tum-blockchain.com', name: 'Hackathon', members: [] }],
    }
  })(google.listResources)
  const body = await (await call('POST')).json()
  assert.deepEqual(
    body.resources.map((resource) => resource.key),
    ['hackathon@tum-blockchain.com', 'members@tum-blockchain.com'],
  )
})

test('a platform that cannot be read keeps the stored list and says so, without details', async () => {
  adapterError = true
  const body = await (await call('POST')).json()
  assert.match(body.error, /last one stored/)
  assert.doesNotMatch(JSON.stringify(body), /remote details/)
  assert.deepEqual(writes, [])
})

test('PATCH renames a stored resource and preserves the label when a later read returns no name', async () => {
  const renamed = await call('PATCH', 'google-workspace', { key: 'members@tum-blockchain.com', name: 'Club Members' })
  assert.equal(renamed.status, 200)
  const afterRename = await renamed.json()
  assert.equal(afterRename.resources.find((r) => r.key === 'members@tum-blockchain.com').name, 'Club Members')

  // Simulate a platform with encrypted names returning name: null on refresh.
  const original = google.listResources
  google.listResources = async () => ({
    kind: 'group',
    resources: [{ key: 'members@tum-blockchain.com', name: null, members: [] }],
  })
  try {
    const refreshed = await (await call('POST')).json()
    assert.equal(refreshed.resources.find((r) => r.key === 'members@tum-blockchain.com').name, 'Club Members')
  } finally {
    google.listResources = original
  }

  assert.equal((await call('PATCH', 'google-workspace', { key: '', name: 'x' })).status, 400)
  assert.equal((await call('PATCH', 'google-workspace', { key: 'missing@tum-blockchain.com', name: 'x' })).status, 404)
})
