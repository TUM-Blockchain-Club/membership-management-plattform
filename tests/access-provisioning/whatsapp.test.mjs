import assert from 'node:assert/strict'
import test, { describe } from 'node:test'
import {
  loadProvisioningModule,
  runAdapterContractTests,
} from './contract.helper.mjs'

const { createInMemorySecretProvider } = loadProvisioningModule('secrets.ts')

const {
  WHATSAPP_ADAPTER_ID,
  WHATSAPP_DEFAULT_OWNER_ROLE,
  WHATSAPP_DEFAULT_PROTECTED_IDENTIFIERS,
  WHATSAPP_DISPLAY_NAME,
  WHATSAPP_PROVISIONING_NOTE,
  createWhatsAppAdapter,
  whatsappAdapter,
} = loadProvisioningModule('adapters/whatsapp/index.ts')

runAdapterContractTests({
  name: 'whatsappAdapter (manual community & groups checklist)',
  createAdapter: () => whatsappAdapter,
  createContext: ({ dryRun = true } = {}) => ({
    secrets: createInMemorySecretProvider(),
    dryRun,
  }),
  sampleDesired: [
    {
      memberId: 1,
      email: 'alice@tum-blockchain.com',
      targetRole: 'community_member',
      metadata: { department: 'IT & Dev' },
    },
    {
      memberId: 2,
      email: 'president@tum-blockchain.com',
      targetRole: 'admin',
    },
  ],
  sampleActual: [],
  expectManualOnly: true,
})

describe('WhatsApp Community & Groups adapter', () => {
  test('exposes manual mode, expected metadata, ownerRole, protectedIdentifiers, and no required secrets', () => {
    assert.equal(WHATSAPP_ADAPTER_ID, 'whatsapp')
    assert.equal(whatsappAdapter.id, 'whatsapp')
    assert.equal(WHATSAPP_DISPLAY_NAME, 'WhatsApp Community & Groups')
    assert.equal(whatsappAdapter.displayName, 'WhatsApp Community & Groups')
    assert.equal(WHATSAPP_DEFAULT_OWNER_ROLE, 'Board / Department Heads')
    assert.deepEqual(WHATSAPP_DEFAULT_PROTECTED_IDENTIFIERS, [
      'it@tum-blockchain.com',
    ])

    assert.equal(whatsappAdapter.mode, 'manual')
    assert.equal(whatsappAdapter.identityKey, 'email')
    assert.deepEqual(whatsappAdapter.requiredSecrets, [])
    assert.deepEqual(whatsappAdapter.capabilities, {
      canList: false,
      canGrant: false,
      canRevoke: false,
      canUpdateRole: false,
      supportsDryRun: true,
    })
  })

  test('dryRunDiff emits manualTasks only and grant/revoke produce actionable Community & department group checklists', async () => {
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

    assert.deepEqual(await whatsappAdapter.listAccess(ctx), [])

    const diff = await whatsappAdapter.dryRunDiff(
      [
        {
          memberId: 10,
          email: 'member@tum-blockchain.com',
          targetRole: 'community_member',
          metadata: { groups: ['TBC Community', 'IT & Dev'] },
        },
        {
          memberId: 11,
          email: 'lead@tum-blockchain.com',
          targetRole: 'admin',
          metadata: { department: 'Marketing' },
        },
      ],
      ctx,
    )

    assert.equal(diff.adapterId, 'whatsapp')
    assert.deepEqual(diff.toGrant, [])
    assert.deepEqual(diff.toRevoke, [])
    assert.deepEqual(diff.toUpdate, [])
    assert.equal(diff.manualTasks.length, 2)
    assert.equal(diff.manualTasks[0].action, 'manual_task')
    assert.equal(diff.manualTasks[0].identifier, 'member@tum-blockchain.com')
    assert.equal(diff.manualTasks[0].metadata?.originalAction, 'grant')

    const grantResults = await whatsappAdapter.grantAccess(diff.manualTasks, ctx)
    assert.equal(grantResults.length, 2)
    assert.equal(grantResults[0].adapterId, 'whatsapp')
    assert.equal(grantResults[0].outcome, 'queued_manual')
    assert.match(grantResults[0].details, /Board \/ Department Heads/)
    assert.match(grantResults[0].details, /TBC WhatsApp Community/)
    assert.match(grantResults[0].details, /TBC Community, IT & Dev/)
    assert.match(grantResults[0].details, /no official group-management API/)

    assert.equal(grantResults[1].outcome, 'queued_manual')
    assert.match(grantResults[1].details, /promote to Community\/Group Admin/)
    assert.match(grantResults[1].details, /Marketing department group/)

    const revokeResults = await whatsappAdapter.revokeAccess(
      [
        {
          action: 'manual_task',
          identifier: 'former@tum-blockchain.com',
          currentRole: 'community_member',
          reason: 'Member offboarded',
          metadata: { groups: ['TBC Community', 'Events'] },
        },
      ],
      ctx,
    )

    assert.equal(revokeResults.length, 1)
    assert.equal(revokeResults[0].adapterId, 'whatsapp')
    assert.equal(revokeResults[0].outcome, 'queued_manual')
    assert.match(revokeResults[0].details, /Offboarding removal checklist/)
    assert.match(revokeResults[0].details, /Remove former@tum-blockchain\.com from the TBC WhatsApp Community/)
    assert.match(revokeResults[0].details, /TBC Community, Events/)
    assert.match(revokeResults[0].details, /Board \/ Department Heads/)
    assert.equal(logs.length, 3)

    const health = await whatsappAdapter.healthCheck(ctx)
    assert.equal(health.ok, true)
    assert.match(health.details, /Board \/ Department Heads/)
    assert.match(health.details, /no official group-management API/)
    assert.ok(WHATSAPP_PROVISIONING_NOTE.includes('group-management API'))
  })

  test('protects it@tum-blockchain.com from removal when an optional listAccessFn is supplied', async () => {
    const hybridWhatsApp = createWhatsAppAdapter({
      listAccessFn: async () => [
        {
          externalId: 'wa-it',
          email: 'IT@tum-blockchain.com',
          role: 'admin',
          status: 'active',
        },
        {
          externalId: 'wa-keep',
          email: 'keep@tum-blockchain.com',
          role: 'community_member',
          status: 'active',
        },
        {
          externalId: 'wa-stale',
          email: 'stale@tum-blockchain.com',
          role: 'community_member',
          status: 'active',
        },
      ],
    })

    assert.equal(hybridWhatsApp.mode, 'hybrid')
    assert.equal(hybridWhatsApp.capabilities.canList, true)
    assert.equal(hybridWhatsApp.capabilities.canGrant, false)
    assert.equal(hybridWhatsApp.capabilities.canRevoke, false)

    const diff = await hybridWhatsApp.dryRunDiff(
      [
        {
          memberId: 1,
          email: 'keep@tum-blockchain.com',
          targetRole: 'community_member',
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

  test('supports custom ownerRole and runbookUrl overrides', async () => {
    const customAdapter = createWhatsAppAdapter({
      ownerRole: 'Community Operations Lead',
      runbookUrl: 'https://docs.tum-blockchain.com/runbooks/whatsapp',
    })

    const results = await customAdapter.grantAccess(
      [
        {
          action: 'manual_task',
          identifier: 'new@tum-blockchain.com',
          desiredRole: 'community_member',
          reason: 'Onboarding',
        },
      ],
      { secrets: createInMemorySecretProvider() },
    )

    assert.equal(results.length, 1)
    assert.equal(results[0].outcome, 'queued_manual')
    assert.match(results[0].details, /Community Operations Lead/)
    assert.match(
      results[0].details,
      /https:\/\/docs\.tum-blockchain\.com\/runbooks\/whatsapp/,
    )
  })
})
