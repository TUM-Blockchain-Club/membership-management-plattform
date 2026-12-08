import assert from 'node:assert/strict'
import test, { describe } from 'node:test'
import {
  loadProvisioningModule,
  runAdapterContractTests,
} from './contract.helper.mjs'

const { createInMemorySecretProvider } = loadProvisioningModule('secrets.ts')

const {
  PLAUSIBLE_ADAPTER_ID,
  PLAUSIBLE_CE_PROVISIONING_NOTE,
  PLAUSIBLE_DEFAULT_OWNER_ROLE,
  PLAUSIBLE_DEFAULT_PROTECTED_IDENTIFIERS,
  PLAUSIBLE_DEFAULT_RUNBOOK_URL,
  PLAUSIBLE_DISPLAY_NAME,
  createPlausibleAdapter,
  plausibleAdapter,
} = loadProvisioningModule('adapters/plausible/index.ts')

runAdapterContractTests({
  name: 'plausibleAdapter (self-hosted CE manual task)',
  createAdapter: () => plausibleAdapter,
  createContext: ({ dryRun = true } = {}) => ({
    secrets: createInMemorySecretProvider(),
    dryRun,
  }),
  sampleDesired: [
    {
      memberId: 1,
      email: 'alice@tum-blockchain.com',
      targetRole: 'viewer',
    },
    {
      memberId: 2,
      email: 'bob@tum-blockchain.com',
      targetRole: 'admin',
    },
  ],
  sampleActual: [],
  expectManualOnly: true,
})

describe('Plausible Analytics (Self-Hosted CE) adapter', () => {
  test('exposes manual mode, expected metadata, and no required secrets', () => {
    assert.equal(plausibleAdapter.id, 'plausible')
    assert.equal(PLAUSIBLE_ADAPTER_ID, 'plausible')
    assert.equal(
      plausibleAdapter.displayName,
      'Plausible Analytics (Self-Hosted CE)',
    )
    assert.equal(PLAUSIBLE_DISPLAY_NAME, 'Plausible Analytics (Self-Hosted CE)')
    assert.equal(PLAUSIBLE_DEFAULT_OWNER_ROLE, 'Head of IT (Carle Server)')
    assert.equal(
      PLAUSIBLE_DEFAULT_RUNBOOK_URL,
      'https://plausible.rbg.tum-blockchain.com',
    )
    assert.deepEqual(PLAUSIBLE_DEFAULT_PROTECTED_IDENTIFIERS, [
      'it@tum-blockchain.com',
    ])

    assert.equal(plausibleAdapter.mode, 'manual')
    assert.equal(plausibleAdapter.identityKey, 'email')
    assert.deepEqual(plausibleAdapter.requiredSecrets, [])
    assert.deepEqual(plausibleAdapter.capabilities, {
      canList: false,
      canGrant: false,
      canRevoke: false,
      canUpdateRole: false,
      supportsDryRun: true,
    })
  })

  test('dryRunDiff emits manualTasks only and grant/revoke return queued_manual with CE instructions', async () => {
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

    assert.deepEqual(await plausibleAdapter.listAccess(ctx), [])

    const diff = await plausibleAdapter.dryRunDiff(
      [
        {
          memberId: 10,
          email: 'analytics@tum-blockchain.com',
          targetRole: 'viewer',
        },
      ],
      ctx,
    )

    assert.equal(diff.adapterId, 'plausible')
    assert.deepEqual(diff.toGrant, [])
    assert.deepEqual(diff.toRevoke, [])
    assert.deepEqual(diff.toUpdate, [])
    assert.equal(diff.manualTasks.length, 1)
    assert.equal(diff.manualTasks[0].action, 'manual_task')
    assert.equal(diff.manualTasks[0].identifier, 'analytics@tum-blockchain.com')
    assert.equal(diff.manualTasks[0].metadata?.originalAction, 'grant')

    const grantResults = await plausibleAdapter.grantAccess(diff.manualTasks, ctx)
    assert.equal(grantResults.length, 1)
    assert.equal(grantResults[0].adapterId, 'plausible')
    assert.equal(grantResults[0].outcome, 'queued_manual')
    assert.match(grantResults[0].details, /Head of IT \(Carle Server\)/)
    assert.match(
      grantResults[0].details,
      /https:\/\/plausible\.rbg\.tum-blockchain\.com/,
    )
    assert.match(grantResults[0].details, /\/api\/v1\/sites\/guests/)
    assert.match(grantResults[0].details, /DISABLE_REGISTRATION=invite_only/)

    const revokeResults = await plausibleAdapter.revokeAccess(
      [
        {
          action: 'manual_task',
          identifier: 'former@tum-blockchain.com',
          currentRole: 'viewer',
          reason: 'Member offboarded',
        },
      ],
      ctx,
    )
    assert.equal(revokeResults.length, 1)
    assert.equal(revokeResults[0].adapterId, 'plausible')
    assert.equal(revokeResults[0].outcome, 'queued_manual')
    assert.match(revokeResults[0].details, /Manually revoke role "viewer"/)
    assert.match(revokeResults[0].details, /Head of IT \(Carle Server\)/)
    assert.match(revokeResults[0].details, /\/api\/v1\/sites\/guests/)
    assert.match(revokeResults[0].details, /DISABLE_REGISTRATION=invite_only/)
    assert.equal(logs.length, 2)

    const health = await plausibleAdapter.healthCheck(ctx)
    assert.equal(health.ok, true)
    assert.match(health.details, /Head of IT \(Carle Server\)/)
    assert.match(health.details, /\/api\/v1\/sites\/guests/)
    assert.match(health.details, /DISABLE_REGISTRATION=invite_only/)
    assert.ok(PLAUSIBLE_CE_PROVISIONING_NOTE.includes('DISABLE_REGISTRATION=invite_only'))
  })

  test('protects it@tum-blockchain.com from removal when an optional read-only sync listAccessFn is supplied', async () => {
    const hybridPlausible = createPlausibleAdapter({
      listAccessFn: async () => [
        {
          externalId: 'pl-1',
          email: 'IT@tum-blockchain.com',
          role: 'owner',
          status: 'active',
        },
        {
          externalId: 'pl-2',
          email: 'keep@tum-blockchain.com',
          role: 'viewer',
          status: 'active',
        },
        {
          externalId: 'pl-3',
          email: 'stale@tum-blockchain.com',
          role: 'viewer',
          status: 'active',
        },
      ],
    })

    assert.equal(hybridPlausible.mode, 'hybrid')
    assert.equal(hybridPlausible.capabilities.canList, true)
    assert.equal(hybridPlausible.capabilities.canGrant, false)
    assert.equal(hybridPlausible.capabilities.canRevoke, false)

    const diff = await hybridPlausible.dryRunDiff(
      [
        {
          memberId: 1,
          email: 'keep@tum-blockchain.com',
          targetRole: 'viewer',
        },
      ],
      { secrets: createInMemorySecretProvider(), dryRun: true },
    )

    assert.equal(diff.unchangedCount, 1)
    assert.deepEqual(diff.protectedSkipped, ['it@tum-blockchain.com'])
    assert.deepEqual(diff.toGrant, [])
    assert.deepEqual(diff.toRevoke, [])
    assert.deepEqual(diff.toUpdate, [])
    assert.equal(diff.manualTasks.length, 1)
    assert.equal(diff.manualTasks[0].identifier, 'stale@tum-blockchain.com')
    assert.equal(diff.manualTasks[0].metadata?.originalAction, 'revoke')
  })

  test('supports custom ownerRole, runbookUrl, and protectedIdentifiers overrides', async () => {
    const customAdapter = createPlausibleAdapter({
      ownerRole: 'Carle Infrastructure Lead',
      runbookUrl: 'https://plausible.internal.tum-blockchain.com',
      protectedIdentifiers: ['it@tum-blockchain.com', 'admin@tum-blockchain.com'],
    })

    const results = await customAdapter.grantAccess(
      [
        {
          action: 'manual_task',
          identifier: 'member@tum-blockchain.com',
          desiredRole: 'viewer',
          reason: 'Grant analytics access',
        },
      ],
      { secrets: createInMemorySecretProvider() },
    )

    assert.equal(results.length, 1)
    assert.equal(results[0].outcome, 'queued_manual')
    assert.match(results[0].details, /Carle Infrastructure Lead/)
    assert.match(
      results[0].details,
      /https:\/\/plausible\.internal\.tum-blockchain\.com/,
    )
  })
})
