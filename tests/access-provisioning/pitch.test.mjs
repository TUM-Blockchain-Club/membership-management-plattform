import assert from 'node:assert/strict'
import test, { describe } from 'node:test'
import {
  loadProvisioningModule,
  runAdapterContractTests,
} from './contract.helper.mjs'

const { createInMemorySecretProvider } = loadProvisioningModule('secrets.ts')

const {
  PITCH_ADAPTER_ID,
  PITCH_DEFAULT_DOMAIN,
  PITCH_DEFAULT_RUNBOOK_URL,
  PITCH_DISPLAY_NAME,
  PITCH_PROVISIONING_NOTE,
  createPitchAdapter,
  pitchAdapter,
} = loadProvisioningModule('adapters/pitch/index.ts')

runAdapterContractTests({
  name: 'pitchAdapter (Pitch Google sign-in informational adapter)',
  createAdapter: () => pitchAdapter,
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
      email: 'member@tum-blockchain.com',
      targetRole: 'member',
    },
  ],
  sampleActual: [],
  expectManualOnly: true,
})

describe('Pitch (pitch.com) adapter', () => {
  test('exposes expected metadata and requires no secrets or provisioning capabilities', () => {
    assert.equal(PITCH_ADAPTER_ID, 'pitch')
    assert.equal(pitchAdapter.id, 'pitch')
    assert.equal(PITCH_DISPLAY_NAME, 'Pitch (pitch.com)')
    assert.equal(pitchAdapter.displayName, 'Pitch (pitch.com)')
    assert.equal(PITCH_DEFAULT_DOMAIN, 'tum-blockchain.com')
    assert.equal(PITCH_DEFAULT_RUNBOOK_URL, 'https://app.pitch.com')
    assert.equal(pitchAdapter.mode, 'manual')
    assert.equal(pitchAdapter.identityKey, 'email')
    assert.deepEqual(pitchAdapter.requiredSecrets, [])
    assert.deepEqual(pitchAdapter.capabilities, {
      canList: false,
      canGrant: false,
      canRevoke: false,
      canUpdateRole: false,
      supportsDryRun: true,
    })
  })

  test('dryRunDiff produces zero tasks for valid emails and flags missing emails as unmapped', async () => {
    const ctx = {
      secrets: createInMemorySecretProvider(),
      dryRun: true,
    }

    assert.deepEqual(await pitchAdapter.listAccess(ctx), [])

    const diff = await pitchAdapter.dryRunDiff(
      [
        {
          memberId: 1,
          email: 'Alice@tum-blockchain.com ',
          targetRole: 'member',
        },
        {
          memberId: 2,
          email: 'alice@tum-blockchain.com',
          targetRole: 'admin',
        },
        {
          memberId: 3,
          email: '  ',
          targetRole: 'member',
        },
      ],
      ctx,
    )

    assert.equal(diff.adapterId, 'pitch')
    assert.deepEqual(diff.toGrant, [])
    assert.deepEqual(diff.toRevoke, [])
    assert.deepEqual(diff.toUpdate, [])
    assert.deepEqual(diff.manualTasks, [])
    assert.equal(diff.unchangedCount, 1)
    assert.equal(diff.unmappedIdentities.length, 1)
    assert.equal(diff.unmappedIdentities[0].memberId, 3)
    assert.equal(diff.unmappedIdentities[0].missingField, 'email')
  })

  test('grantAccess and revokeAccess skip mutations and explain automatic Google sign-in', async () => {
    const logs = []
    const ctx = {
      secrets: createInMemorySecretProvider(),
      logger: {
        info: (msg, meta) => logs.push({ level: 'info', msg, meta }),
        warn: (msg, meta) => logs.push({ level: 'warn', msg, meta }),
        error: (msg, meta) => logs.push({ level: 'error', msg, meta }),
      },
    }

    const grantResults = await pitchAdapter.grantAccess(
      [
        {
          action: 'manual_task',
          identifier: 'member@tum-blockchain.com',
          desiredRole: 'member',
          reason: 'Active member',
        },
      ],
      ctx,
    )
    assert.equal(grantResults.length, 1)
    assert.equal(grantResults[0].outcome, 'skipped')
    assert.match(grantResults[0].details, /@tum-blockchain\.com Google sign-in/)

    const revokeResults = await pitchAdapter.revokeAccess(
      [
        {
          action: 'manual_task',
          identifier: 'former@tum-blockchain.com',
          currentRole: 'member',
          reason: 'Offboarded',
        },
      ],
      ctx,
    )
    assert.equal(revokeResults.length, 1)
    assert.equal(revokeResults[0].outcome, 'skipped')
    assert.match(revokeResults[0].details, /@tum-blockchain\.com Google sign-in/)
    assert.equal(logs.length, 2)

    const health = await pitchAdapter.healthCheck(ctx)
    assert.equal(health.ok, true)
    assert.match(health.details, /Google sign-in/)
    assert.ok(PITCH_PROVISIONING_NOTE.includes('@tum-blockchain.com'))
  })

  test('supports custom domain and runbookUrl options', async () => {
    const custom = createPitchAdapter({
      domain: 'example.org',
      runbookUrl: 'https://pitch.example.org',
    })
    const health = await custom.healthCheck({
      secrets: createInMemorySecretProvider(),
    })
    assert.equal(health.ok, true)
    assert.match(health.details, /@example\.org/)
    assert.match(health.details, /https:\/\/pitch\.example\.org/)
  })
})
