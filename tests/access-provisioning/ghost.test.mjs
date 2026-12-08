import assert from 'node:assert/strict'
import test, { describe } from 'node:test'
import {
  loadProvisioningModule,
  runAdapterContractTests,
} from './contract.helper.mjs'

const { createInMemorySecretProvider } = loadProvisioningModule('secrets.ts')

const {
  GHOST_ADAPTER_ID,
  GHOST_DEFAULT_OWNER_ROLE,
  GHOST_DEFAULT_PROTECTED_IDENTIFIERS,
  GHOST_DEFAULT_RUNBOOK_URL,
  GHOST_DISPLAY_NAME,
  GHOST_PROVISIONING_NOTE,
  createGhostAdapter,
  ghostAdapter,
} = loadProvisioningModule('adapters/ghost/index.ts')

runAdapterContractTests({
  name: 'ghostAdapter (blog.tum-blockchain.com manual staff checklist)',
  createAdapter: () => ghostAdapter,
  createContext: ({ dryRun = true } = {}) => ({
    secrets: createInMemorySecretProvider(),
    dryRun,
  }),
  sampleDesired: [
    {
      memberId: 1,
      email: 'head-of-it@tum-blockchain.com',
      targetRole: 'admin',
    },
    {
      memberId: 2,
      email: 'writer@tum-blockchain.com',
      targetRole: 'author',
    },
  ],
  sampleActual: [],
  expectManualOnly: true,
})

describe('Ghost Blog (blog.tum-blockchain.com) adapter', () => {
  test('exposes manual mode, expected metadata, runbookUrl, ownerRole, and no required secrets', () => {
    assert.equal(GHOST_ADAPTER_ID, 'ghost')
    assert.equal(ghostAdapter.id, 'ghost')
    assert.equal(GHOST_DISPLAY_NAME, 'Ghost Blog (blog.tum-blockchain.com)')
    assert.equal(
      ghostAdapter.displayName,
      'Ghost Blog (blog.tum-blockchain.com)',
    )
    assert.equal(GHOST_DEFAULT_OWNER_ROLE, 'Head of IT')
    assert.equal(GHOST_DEFAULT_RUNBOOK_URL, 'https://blog.tum-blockchain.com/ghost')
    assert.deepEqual(GHOST_DEFAULT_PROTECTED_IDENTIFIERS, [
      'it@tum-blockchain.com',
    ])

    assert.equal(ghostAdapter.mode, 'manual')
    assert.equal(ghostAdapter.identityKey, 'email')
    assert.deepEqual(ghostAdapter.requiredSecrets, [])
    assert.deepEqual(ghostAdapter.capabilities, {
      canList: false,
      canGrant: false,
      canRevoke: false,
      canUpdateRole: false,
      supportsDryRun: true,
    })
  })

  test('dryRunDiff emits manualTasks only and grant/revoke return Ghost Admin Settings -> Staff instructions', async () => {
    const logs = []
    const ctx = {
      secrets: createInMemorySecretProvider(),
      dryRun: true,
      logger: {
        info: (msg, meta) => logs.push({ level: 'info', msg, meta }),
        warn: (msg, meta) => logs.push({ level: 'warn', msg, meta }),
        error: (msg, meta) => logs.push({ level: 'error', msg, meta }),
      },
    }

    assert.deepEqual(await ghostAdapter.listAccess(ctx), [])

    const diff = await ghostAdapter.dryRunDiff(
      [
        {
          memberId: 10,
          email: 'author@tum-blockchain.com',
          targetRole: 'author',
        },
      ],
      ctx,
    )

    assert.equal(diff.adapterId, 'ghost')
    assert.deepEqual(diff.toGrant, [])
    assert.deepEqual(diff.toRevoke, [])
    assert.deepEqual(diff.toUpdate, [])
    assert.equal(diff.manualTasks.length, 1)
    assert.equal(diff.manualTasks[0].action, 'manual_task')
    assert.equal(diff.manualTasks[0].identifier, 'author@tum-blockchain.com')
    assert.equal(diff.manualTasks[0].metadata?.originalAction, 'grant')

    const grantResults = await ghostAdapter.grantAccess(
      [
        ...diff.manualTasks,
        {
          action: 'manual_task',
          identifier: 'editor@tum-blockchain.com',
          currentRole: 'author',
          desiredRole: 'editor',
          reason: 'Promote blog author to editor',
          metadata: { originalAction: 'update' },
        },
      ],
      ctx,
    )

    assert.equal(grantResults.length, 2)
    assert.equal(grantResults[0].adapterId, 'ghost')
    assert.equal(grantResults[0].outcome, 'queued_manual')
    assert.match(grantResults[0].details, /Head of IT/)
    assert.match(
      grantResults[0].details,
      /https:\/\/blog\.tum-blockchain\.com\/ghost/,
    )
    assert.match(grantResults[0].details, /Settings -> Staff/)
    assert.match(grantResults[0].details, /Invite people/)
    assert.match(grantResults[0].details, /opt-in only/)
    assert.match(grantResults[0].details, /periodic staff audits/)

    assert.equal(grantResults[1].outcome, 'queued_manual')
    assert.match(
      grantResults[1].details,
      /update editor@tum-blockchain\.com role from "author" to "editor"/,
    )

    const revokeResults = await ghostAdapter.revokeAccess(
      [
        {
          action: 'manual_task',
          identifier: 'former-writer@tum-blockchain.com',
          currentRole: 'author',
          reason: 'Member offboarded',
        },
      ],
      ctx,
    )

    assert.equal(revokeResults.length, 1)
    assert.equal(revokeResults[0].adapterId, 'ghost')
    assert.equal(revokeResults[0].outcome, 'queued_manual')
    assert.match(revokeResults[0].details, /Settings -> Staff/)
    assert.match(
      revokeResults[0].details,
      /suspend\/delete staff account former-writer@tum-blockchain\.com/,
    )
    assert.match(
      revokeResults[0].details,
      /https:\/\/blog\.tum-blockchain\.com\/ghost/,
    )
    assert.match(revokeResults[0].details, /periodic staff audits/)
    assert.match(revokeResults[0].details, /periodic staff audits/)
    assert.equal(logs.length, 3)

    const health = await ghostAdapter.healthCheck(ctx)
    assert.equal(health.ok, true)
    assert.match(health.details, /Head of IT/)
    assert.match(health.details, /Settings -> Staff/)
    assert.match(health.details, /periodic staff audits/)
    assert.ok(GHOST_PROVISIONING_NOTE.includes('periodic staff audits'))
  })

  test('protects it@tum-blockchain.com from removal when an optional listAccessFn is supplied', async () => {
    const hybridGhost = createGhostAdapter({
      listAccessFn: async () => [
        {
          externalId: 'ghost-it',
          email: 'IT@tum-blockchain.com',
          role: 'admin',
          status: 'active',
        },
        {
          externalId: 'ghost-keep',
          email: 'keep@tum-blockchain.com',
          role: 'editor',
          status: 'active',
        },
        {
          externalId: 'ghost-stale',
          email: 'stale@tum-blockchain.com',
          role: 'author',
          status: 'active',
        },
      ],
    })

    assert.equal(hybridGhost.mode, 'hybrid')
    assert.equal(hybridGhost.capabilities.canList, true)
    assert.equal(hybridGhost.capabilities.canGrant, false)
    assert.equal(hybridGhost.capabilities.canRevoke, false)

    const diff = await hybridGhost.dryRunDiff(
      [
        {
          memberId: 1,
          email: 'keep@tum-blockchain.com',
          targetRole: 'editor',
        },
      ],
      { secrets: createInMemorySecretProvider(), dryRun: true },
    )

    assert.equal(diff.unchangedCount, 1)
    assert.deepEqual(diff.protectedSkipped, ['it@tum-blockchain.com'])
    assert.equal(diff.manualTasks.length, 1)
    assert.equal(diff.manualTasks[0].identifier, 'stale@tum-blockchain.com')
    assert.equal(diff.manualTasks[0].metadata?.originalAction, 'revoke')
  })

  test('supports custom ownerRole, runbookUrl, and protectedIdentifiers overrides', async () => {
    const customAdapter = createGhostAdapter({
      ownerRole: 'Editorial Lead',
      runbookUrl: 'https://staging-blog.tum-blockchain.com/ghost',
      protectedIdentifiers: ['it@tum-blockchain.com', 'owner@tum-blockchain.com'],
    })

    const results = await customAdapter.grantAccess(
      [
        {
          action: 'manual_task',
          identifier: 'guest@tum-blockchain.com',
          desiredRole: 'author',
          reason: 'Opt-in blog writer',
        },
      ],
      { secrets: createInMemorySecretProvider() },
    )

    assert.equal(results.length, 1)
    assert.equal(results[0].outcome, 'queued_manual')
    assert.match(results[0].details, /Editorial Lead/)
    assert.match(
      results[0].details,
      /https:\/\/staging-blog\.tum-blockchain\.com\/ghost/,
    )
  })
})
