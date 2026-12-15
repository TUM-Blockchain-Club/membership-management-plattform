// Reading the groups and teams rules can pick from, and the Google super admin task.
// Every platform call is a fake; nothing leaves the machine.
import assert from 'node:assert/strict'
import { generateKeyPairSync } from 'node:crypto'
import test, { describe } from 'node:test'
import { loadProvisioningModule } from './contract.helper.mjs'

const { createInMemorySecretProvider } = loadProvisioningModule('secrets.ts')
const { createGoogleWorkspaceAdapter } = loadProvisioningModule('adapters/google-workspace/index.ts')
const { createGitHubAdapter } = loadProvisioningModule('adapters/github/index.ts')

const { privateKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
})

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

describe('Google Workspace', () => {
  const ctx = {
    secrets: createInMemorySecretProvider({
      'google.service_account_email': 'provisioner@example.iam.gserviceaccount.com',
      'google.service_account_private_key': privateKey,
      'google.delegated_admin_email': 'admin@tum-blockchain.com',
      'google.managed_groups': JSON.stringify(['members@tum-blockchain.com']),
    }),
  }

  function fakeGoogle({ admins = [] } = {}) {
    const requests = []
    const fetchFn = async (url, init = {}) => {
      const method = (init.method ?? 'GET').toUpperCase()
      const parsed = new URL(url)
      requests.push(`${method} ${parsed.pathname}${parsed.search}`)
      if (parsed.hostname === 'oauth2.googleapis.com') return json({ access_token: 'token', expires_in: 3600 })
      if (parsed.pathname.endsWith('/groups') && method === 'GET') {
        if (!parsed.searchParams.get('pageToken')) {
          return json({ groups: [{ email: 'Members@tum-blockchain.com', name: 'Members', directMembersCount: '2' }], nextPageToken: 'p2' })
        }
        return json({ groups: [{ email: 'trading@tum-blockchain.com', name: 'Trading', description: ' Desk ' }] })
      }
      const members = parsed.pathname.match(/\/groups\/([^/]+)\/members$/)
      if (members) {
        const group = decodeURIComponent(members[1])
        return json({
          members: group.startsWith('members@')
            ? [{ email: 'Ada@tum-blockchain.com', role: 'MEMBER', type: 'USER' }, { email: 'ben@tum-blockchain.com', role: 'MANAGER', type: 'USER' }]
            : [{ email: 'ada@tum-blockchain.com', role: 'OWNER', type: 'USER' }],
        })
      }
      const user = parsed.pathname.match(/\/users\/([^/]+)$/)
      if (user) {
        const email = decodeURIComponent(user[1])
        if (email.startsWith('nobody@')) return json({ error: { code: 404 } }, 404)
        return json({ primaryEmail: email, isAdmin: admins.includes(email) })
      }
      throw new Error(`Unexpected request ${method} ${url}`)
    }
    return { requests, fetchFn }
  }

  test('lists every group of the domain, and who is in each when asked', async () => {
    const { requests, fetchFn } = fakeGoogle()
    const adapter = createGoogleWorkspaceAdapter({ fetchFn })
    const plain = await adapter.listResources(ctx)
    assert.equal(plain.kind, 'group')
    assert.deepEqual(plain.resources, [
      { key: 'members@tum-blockchain.com', name: 'Members', description: null, memberCount: 2 },
      { key: 'trading@tum-blockchain.com', name: 'Trading', description: 'Desk', memberCount: null },
    ])
    assert.ok(requests.every((request) => request.startsWith('GET ') || request.startsWith('POST /token')))

    const withMembers = await adapter.listResources(ctx, { includeMembers: true })
    assert.deepEqual(withMembers.resources[0].members, [
      { identifier: 'ada@tum-blockchain.com', role: 'MEMBER' },
      { identifier: 'ben@tum-blockchain.com', role: 'MANAGER' },
    ])
    assert.deepEqual(withMembers.resources[1].members, [{ identifier: 'ada@tum-blockchain.com', role: 'OWNER' }])
  })

  test('super admin keeps the groups as MEMBER and asks a person to grant the admin role', async () => {
    const { fetchFn } = fakeGoogle({ admins: ['boss@tum-blockchain.com'] })
    const adapter = createGoogleWorkspaceAdapter({ fetchFn })
    const diff = await adapter.dryRunDiff(
      [
        { memberId: 1, email: 'ada@tum-blockchain.com', targetRole: 'SUPER_ADMIN', metadata: { groups: ['members@tum-blockchain.com'] } },
        { memberId: 2, email: 'boss@tum-blockchain.com', targetRole: 'SUPER_ADMIN', metadata: { groups: ['members@tum-blockchain.com'] } },
        { memberId: 3, email: 'nobody@tum-blockchain.com', targetRole: 'SUPER_ADMIN', metadata: { groups: ['members@tum-blockchain.com'] } },
      ],
      ctx,
    )
    // Ada is already a MEMBER of members@: no group change, only the admin task.
    assert.ok(!diff.toUpdate.some((item) => item.identifier.startsWith('ada@')))
    assert.deepEqual(diff.manualTasks.map((task) => [task.identifier, task.desiredRole, task.requiresApproval]), [
      ['ada@tum-blockchain.com', 'SUPER_ADMIN', true],
      ['nobody@tum-blockchain.com', 'SUPER_ADMIN', true],
    ])
    assert.match(diff.manualTasks[1].reason, /Create/)
    assert.equal(adapter.isPrivilegedItem(diff.manualTasks[0]), true)
  })

  test('a group a rule names is compared too, so its members are not granted again', async () => {
    const { requests, fetchFn } = fakeGoogle()
    const adapter = createGoogleWorkspaceAdapter({ fetchFn })
    const diff = await adapter.dryRunDiff(
      [{ memberId: 1, email: 'ada@tum-blockchain.com', targetRole: 'MEMBER', metadata: { groups: ['trading@tum-blockchain.com'] } }],
      ctx,
    )
    assert.ok(requests.some((request) => request.includes('trading%40tum-blockchain.com/members')))
    assert.ok(!diff.toGrant.some((item) => item.identifier.includes('trading@')))
  })
})

describe('GitHub', () => {
  test('lists the organization teams and their members', async () => {
    const fetchFn = async (url, init = {}) => {
      const parsed = new URL(url)
      const method = (init.method ?? 'GET').toUpperCase()
      if (method === 'POST' && parsed.pathname.endsWith('/access_tokens')) {
        return json({ token: 'ghs', expires_at: new Date(Date.now() + 3600_000).toISOString() }, 201)
      }
      if (parsed.pathname === '/orgs/tbc/teams') {
        return json([
          { id: 1, slug: 'members', name: 'Members', description: '' },
          { id: 2, slug: 'board-members', name: 'Board members', description: 'Board' },
        ])
      }
      if (parsed.pathname === '/orgs/tbc/teams/members/members') return json([{ id: 9, login: 'Ada-Dev' }])
      if (parsed.pathname === '/orgs/tbc/teams/board-members/members') return json([])
      throw new Error(`Unexpected request ${method} ${url}`)
    }
    const adapter = createGitHubAdapter({ fetchFn })
    const ctx = {
      secrets: createInMemorySecretProvider({
        'github.app_id': '1',
        'github.app_installation_id': '2',
        'github.app_private_key': privateKey,
        'github.org': 'tbc',
      }),
    }
    const result = await adapter.listResources(ctx, { includeMembers: true })
    assert.deepEqual(result, {
      kind: 'team',
      resources: [
        { key: 'members', name: 'Members', description: null, memberCount: 1, members: [{ identifier: 'ada-dev' }] },
        { key: 'board-members', name: 'Board members', description: 'Board', memberCount: 0, members: [] },
      ],
    })
  })
})
