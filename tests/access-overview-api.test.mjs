import assert from 'node:assert/strict'
import test from 'node:test'
import { load } from './helpers/load-ts-module.mjs'

const platforms = load('lib/accessOverview.ts')
let session, vaultTouched, checks, stateError

const client = {
  rpc: async (name) => {
    assert.equal(name, 'can_manage_access_provisioning')
    return { data: session.allowed, error: session.rpcError ?? null }
  },
  from: () => ({ select: async () => ({ data: [{ id: 1, Name: 'Ada' }], error: null }) }),
}
const provisioning = {
  canManageAccessProvisioning: (member) => member?.leader === true,
  getAccessVaultAdminClient: () => { vaultTouched = true; return session.noVault ? null : {} },
  createSupabaseVaultSecretProvider: (options) => {
    assert.equal(options.allowEnvFallback, false)
    return {}
  },
  loadAccessProvisioningState: async () => { if (stateError) throw new Error('relation details'); return { rules: [], grants: [] } },
  defaultAdapterRegistry: { require: (id) => ({ id }) },
}
const guard = load('lib/server/accessOverview.ts', {
  'server-only': {},
  '@/lib/server/requestMember': { getRequestMember: async () => ({ user: session.user, member: session.member ?? null, isDevBypass: session.bypass === true, supabase: client, dataClient: client }) },
  '@/lib/server/access-provisioning': provisioning,
  '@/lib/server/access-provisioning/overview': { checkPlatformAccess: async ({ adapter }) => { checks.push(adapter.id); return { status: 'checked' } }, checkPlatformConnection: async ({ adapter }) => { checks.push(adapter.id); return adapter.mode === 'manual' ? 'manual' : 'connected' } },
  '@/lib/accessOverview': platforms,
})
const route = load('app/api/access-overview/[platform]/route.ts', {
  'next/server': { NextResponse: { json: Response.json } },
  '@/lib/accessOverview': platforms,
  '@/lib/server/accessOverview': guard,
})
const connections = load('app/api/access-overview/connections/route.ts', {
  'next/server': { NextResponse: { json: Response.json } },
  '@/lib/server/accessOverview': guard,
})
const get = (platform = 'notion') => route.GET(new Request('http://localhost'), { params: Promise.resolve({ platform }) })

test.beforeEach(() => { session = { user: { id: 'u' }, allowed: true }; vaultTouched = false; checks = []; stateError = false })

test('rejects signed-out, unauthorized and unverifiable users before touching the vault', async () => {
  session = { user: null }
  assert.equal((await get()).status, 401)
  session = { user: { id: 'u' }, allowed: false }
  assert.equal((await get()).status, 403)
  session = { user: { id: 'u' }, allowed: true, rpcError: { message: 'down' } }
  assert.equal((await get()).status, 503)
  session = { user: null, bypass: true, member: { leader: false } }
  assert.equal((await get()).status, 403)
  assert.equal(vaultTouched, false)
  assert.deepEqual(checks, [])
})

test('checks exactly the requested platform and is never cached', async () => {
  const response = await get('github')
  assert.equal(response.status, 200)
  assert.match(response.headers.get('cache-control'), /no-store/)
  assert.deepEqual(checks, ['github'])
})

test('only the supported platforms can be checked', async () => {
  for (const platform of ['tally', 'mailgun', 'manual-task', '__proto__']) assert.equal((await get(platform)).status, 404)
  assert.equal(vaultTouched, false)
})

test('vaultwarden and vercel are supported checked platforms', async () => {
  const vwResponse = await get('vaultwarden')
  assert.equal(vwResponse.status, 200)
  const vercelResponse = await get('vercel')
  assert.equal(vercelResponse.status, 200)
  assert.deepEqual(checks, ['vaultwarden', 'vercel'])
})

test('reports not connected when the vault is not configured', async () => {
  session.noVault = true
  assert.deepEqual(await (await get()).json(), { status: 'not_connected' })
  assert.deepEqual(checks, [])
})

test('does not expose database error details', async () => {
  stateError = true
  const response = await get()
  assert.equal(response.status, 500)
  assert.doesNotMatch(await response.text(), /relation details/)
})

test('the route offers no way to change access', () => {
  assert.deepEqual(['POST', 'PUT', 'PATCH', 'DELETE'].filter((method) => method in route), [])
})

test('connection status has the same guard and covers every platform', async () => {
  session = { user: { id: 'u' }, allowed: false }
  assert.equal((await connections.GET()).status, 403)
  assert.equal(vaultTouched, false)
  session = { user: { id: 'u' }, allowed: true }
  const response = await connections.GET()
  assert.match(response.headers.get('cache-control'), /no-store/)
  const body = await response.json()
  assert.deepEqual(Object.keys(body.statuses), [...platforms.PLATFORMS].map((platform) => platform.id))
  assert.ok(body.checkedAt)
  assert.deepEqual(Object.keys(connections).filter((key) => /^(POST|PUT|PATCH|DELETE)$/.test(key)), [])
})
