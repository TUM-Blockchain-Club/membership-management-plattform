import assert from 'node:assert/strict'
import test, { describe } from 'node:test'
import {
  loadProvisioningModule,
  runAdapterContractTests,
} from './contract.helper.mjs'

const provisioning = loadProvisioningModule('index.ts')

const {
  ADAPTER_ID_PATTERN,
  DEFAULT_BULK_REVOKE_APPROVAL_THRESHOLD,
  MissingSecretError,
  SECRET_NAME_PATTERN,
  computeAccessDiff,
  createAdapterRegistry,
  createInMemorySecretProvider,
  createManualTaskAdapter,
  createSupabaseVaultSecretProvider,
  defaultAdapterRegistry,
  getAccessVaultAdminClient,
  isValidAdapterId,
  isValidSecretName,
  manualTaskAdapter,
  normalizeIdentifier,
  secretNameToEnvVar,
  validateAdapterSecrets,
} = provisioning

const { templateAdapter } = loadProvisioningModule('adapters/_template/index.ts')

describe('isValidAdapterId & isValidSecretName', () => {
  test('validates adapter slugs against ADAPTER_ID_PATTERN', () => {
    assert.ok(ADAPTER_ID_PATTERN instanceof RegExp)

    for (const valid of [
      'vercel',
      'github',
      'manual-task',
      'a1',
      'ghost-blog-v5',
      'a'.repeat(64),
    ]) {
      assert.equal(isValidAdapterId(valid), true, `expected valid: ${valid}`)
    }

    for (const invalid of [
      '',
      'a',
      'Vercel',
      '-vercel',
      'vercel_api',
      'vercel.api',
      'vercel api',
      'a'.repeat(65),
      null,
      undefined,
      123,
    ]) {
      assert.equal(
        isValidAdapterId(invalid),
        false,
        `expected invalid: ${String(invalid)}`,
      )
    }
  })

  test('validates secret names against SECRET_NAME_PATTERN and derives env var names', () => {
    assert.ok(SECRET_NAME_PATTERN instanceof RegExp)

    for (const valid of [
      'vercel.team.token',
      'github_org_pat',
      'mailgun-api-key',
      'ab',
      `a${'b'.repeat(127)}`,
    ]) {
      assert.equal(isValidSecretName(valid), true, `expected valid: ${valid}`)
    }

    for (const invalid of [
      '',
      'a',
      'VERCEL_TOKEN',
      '.vercel.token',
      '-vercel',
      '_vercel',
      'vercel/token',
      'vercel token',
      `a${'b'.repeat(128)}`,
      null,
      undefined,
    ]) {
      assert.equal(
        isValidSecretName(invalid),
        false,
        `expected invalid: ${String(invalid)}`,
      )
    }

    assert.equal(
      secretNameToEnvVar('vercel.team.token'),
      'ACCESS_PROVISIONING_SECRET_VERCEL_TEAM_TOKEN',
    )
    assert.equal(
      secretNameToEnvVar('github-org_pat.v2'),
      'ACCESS_PROVISIONING_SECRET_GITHUB_ORG_PAT_V2',
    )
    assert.equal(normalizeIdentifier('  Alice@TUM-Blockchain.COM '), 'alice@tum-blockchain.com')
  })
})

describe('computeAccessDiff', () => {
  const fixedNow = () => new Date('2026-12-08T12:00:00.000Z')

  test('computes grants, revokes, role updates, and unchanged active/pending invites', () => {
    const diff = computeAccessDiff({
      adapterId: 'vercel',
      identityKey: 'email',
      now: fixedNow,
      desired: [
        {
          memberId: 1,
          email: 'Alice@tum-blockchain.com ',
          targetRole: 'member',
        },
        {
          memberId: 2,
          email: 'pending@tum-blockchain.com',
          targetRole: 'developer',
        },
        {
          memberId: 3,
          email: 'upgrade@tum-blockchain.com',
          targetRole: 'admin',
          metadata: { source: 'board-role' },
        },
        {
          memberId: 4,
          email: 'newbie@tum-blockchain.com',
          targetRole: 'viewer',
          metadata: { department: 'IT' },
        },
      ],
      actual: [
        {
          externalId: 'u-1',
          email: '  alice@tum-blockchain.com',
          role: 'MEMBER',
          status: 'active',
        },
        {
          externalId: 'u-2',
          email: 'PENDING@tum-blockchain.com',
          role: 'developer',
          status: 'pending_invite',
        },
        {
          externalId: 'u-3',
          email: 'upgrade@tum-blockchain.com',
          role: 'member',
          status: 'active',
        },
        {
          externalId: 'u-5',
          email: 'former@tum-blockchain.com',
          role: 'member',
          status: 'active',
        },
        {
          externalId: 'u-6',
          email: 'inactive-user@tum-blockchain.com',
          role: 'member',
          status: 'inactive',
        },
      ],
    })

    assert.equal(diff.adapterId, 'vercel')
    assert.equal(diff.generatedAt, '2026-12-08T12:00:00.000Z')
    assert.equal(diff.unchangedCount, 2)
    assert.deepEqual(diff.unmappedIdentities, [])
    assert.deepEqual(diff.protectedSkipped, [])
    assert.deepEqual(diff.manualTasks, [])

    assert.equal(diff.toGrant.length, 1)
    assert.deepEqual(diff.toGrant[0], {
      action: 'grant',
      memberId: 4,
      identifier: 'newbie@tum-blockchain.com',
      desiredRole: 'viewer',
      reason: 'Grant viewer access',
      metadata: { department: 'IT' },
    })

    assert.equal(diff.toUpdate.length, 1)
    assert.deepEqual(diff.toUpdate[0], {
      action: 'update',
      memberId: 3,
      identifier: 'upgrade@tum-blockchain.com',
      externalId: 'u-3',
      currentRole: 'member',
      desiredRole: 'admin',
      reason: 'Update role from member to admin',
      metadata: { source: 'board-role' },
    })

    assert.equal(diff.toRevoke.length, 1)
    assert.deepEqual(diff.toRevoke[0], {
      action: 'revoke',
      identifier: 'former@tum-blockchain.com',
      externalId: 'u-5',
      currentRole: 'member',
      reason: 'Revoke member access (no longer entitled)',
    })
  })

  test('matches externalHandle case-insensitively and reports unmappedIdentities when handle is missing', () => {
    const diff = computeAccessDiff({
      adapterId: 'github',
      identityKey: 'externalHandle',
      now: fixedNow,
      desired: [
        {
          memberId: 10,
          email: 'alice@tum-blockchain.com',
          externalHandle: '  AliceDev ',
          targetRole: 'member',
        },
        {
          memberId: 11,
          email: 'no-handle@tum-blockchain.com',
          targetRole: 'member',
        },
        {
          memberId: 12,
          email: 'blank-handle@tum-blockchain.com',
          externalHandle: '   ',
          targetRole: 'admin',
        },
        {
          memberId: 13,
          email: 'bob@tum-blockchain.com',
          externalHandle: 'BobTBC',
          targetRole: 'maintainer',
        },
      ],
      actual: [
        {
          externalId: 'gh-1',
          externalHandle: 'alicedev',
          role: 'member',
          status: 'active',
        },
      ],
    })

    assert.equal(diff.unchangedCount, 1)
    assert.equal(diff.toGrant.length, 1)
    assert.equal(diff.toGrant[0].identifier, 'bobtbc')
    assert.equal(diff.unmappedIdentities.length, 2)
    assert.deepEqual(
      diff.unmappedIdentities.map((u) => ({
        memberId: u.memberId,
        email: u.email,
        missingField: u.missingField,
      })),
      [
        {
          memberId: 11,
          email: 'no-handle@tum-blockchain.com',
          missingField: 'externalHandle',
        },
        {
          memberId: 12,
          email: 'blank-handle@tum-blockchain.com',
          missingField: 'externalHandle',
        },
      ],
    )
  })

  test('never revokes protectedIdentifiers or protectedRoles and records protectedSkipped', () => {
    const diff = computeAccessDiff({
      adapterId: 'vercel',
      identityKey: 'email',
      now: fixedNow,
      desired: [],
      actual: [
        {
          externalId: 'u-it',
          email: 'IT@tum-blockchain.com',
          role: 'admin',
          status: 'active',
        },
        {
          externalId: 'u-owner',
          email: 'president@tum-blockchain.com',
          role: 'OWNER',
          status: 'active',
        },
        {
          externalId: 'u-bot',
          email: 'ci-bot@tum-blockchain.com',
          externalHandle: 'tbc-ci-bot',
          role: 'member',
          status: 'active',
        },
        {
          externalId: 'u-regular',
          email: 'regular@tum-blockchain.com',
          role: 'member',
          status: 'active',
        },
      ],
      protectedIdentifiers: ['it@tum-blockchain.com', 'TBC-CI-BOT'],
      protectedRoles: ['owner'],
    })

    assert.deepEqual(diff.protectedSkipped, [
      'it@tum-blockchain.com',
      'president@tum-blockchain.com',
      'ci-bot@tum-blockchain.com',
    ])
    assert.equal(diff.toRevoke.length, 1)
    assert.equal(diff.toRevoke[0].identifier, 'regular@tum-blockchain.com')
  })

  test('never plans a role change for a protected role or identifier; lists it as protected instead', () => {
    const diff = computeAccessDiff({
      adapterId: 'vercel',
      identityKey: 'email',
      now: fixedNow,
      desired: [
        { memberId: 1, email: 'president@tum-blockchain.com', targetRole: 'member' },
        { memberId: 2, email: 'it@tum-blockchain.com', targetRole: 'owner' },
        { memberId: 3, email: 'lead@tum-blockchain.com', targetRole: 'member' },
        { memberId: 4, email: 'steady@tum-blockchain.com', targetRole: 'OWNER' },
      ],
      actual: [
        { externalId: 'u-owner', email: 'president@tum-blockchain.com', role: 'OWNER', status: 'active' },
        { externalId: 'u-it', email: 'IT@tum-blockchain.com', role: 'admin', status: 'active' },
        { externalId: 'u-lead', email: 'lead@tum-blockchain.com', role: 'admin', status: 'active' },
        { externalId: 'u-steady', email: 'steady@tum-blockchain.com', role: 'owner', status: 'active' },
      ],
      protectedIdentifiers: ['it@tum-blockchain.com'],
      protectedRoles: ['owner'],
    })

    assert.deepEqual(diff.toUpdate.map((item) => item.identifier), ['lead@tum-blockchain.com'])
    assert.deepEqual(diff.protectedSkipped, ['president@tum-blockchain.com', 'it@tum-blockchain.com'])
    assert.equal(diff.unchangedCount, 1, 'an owner who keeps the owner role is simply correct')
    assert.deepEqual(diff.toRevoke, [])
    assert.deepEqual(diff.toGrant, [])
  })

  test('converts all actions to manualTasks when manualOnly is true while preserving originalAction and requiresApproval', () => {
    const diff = computeAccessDiff({
      adapterId: 'plausible',
      identityKey: 'email',
      now: fixedNow,
      manualOnly: true,
      requiresApproval: (item) =>
        item.desiredRole === 'admin' || item.action === 'revoke',
      desired: [
        {
          memberId: 1,
          email: 'new-admin@tum-blockchain.com',
          targetRole: 'admin',
          metadata: { note: 'board' },
        },
        {
          memberId: 2,
          email: 'editor@tum-blockchain.com',
          targetRole: 'admin',
        },
      ],
      actual: [
        {
          externalId: 'p-2',
          email: 'editor@tum-blockchain.com',
          role: 'viewer',
          status: 'active',
        },
        {
          externalId: 'p-3',
          email: 'old@tum-blockchain.com',
          role: 'viewer',
          status: 'active',
        },
      ],
    })

    assert.deepEqual(diff.toGrant, [])
    assert.deepEqual(diff.toUpdate, [])
    assert.deepEqual(diff.toRevoke, [])
    assert.equal(diff.manualTasks.length, 3)

    const [grantTask, updateTask, revokeTask] = diff.manualTasks
    assert.equal(grantTask.action, 'manual_task')
    assert.equal(grantTask.metadata?.originalAction, 'grant')
    assert.equal(grantTask.metadata?.note, 'board')
    assert.equal(grantTask.requiresApproval, true)

    assert.equal(updateTask.action, 'manual_task')
    assert.equal(updateTask.metadata?.originalAction, 'update')
    assert.equal(updateTask.requiresApproval, true)

    assert.equal(revokeTask.action, 'manual_task')
    assert.equal(revokeTask.metadata?.originalAction, 'revoke')
    assert.equal(revokeTask.requiresApproval, true)
  })

  test('applies requiresApproval hook and bulkRevokeApprovalThreshold accurately', () => {
    assert.equal(DEFAULT_BULK_REVOKE_APPROVAL_THRESHOLD, 5)

    const makeActual = (count) =>
      Array.from({ length: count }, (_, i) => ({
        externalId: `ext-${i + 1}`,
        email: `user${i + 1}@tum-blockchain.com`,
        role: 'member',
        status: 'active',
      }))

    const atThreshold = computeAccessDiff({
      adapterId: 'vercel',
      identityKey: 'email',
      now: fixedNow,
      desired: [],
      actual: makeActual(DEFAULT_BULK_REVOKE_APPROVAL_THRESHOLD),
    })
    assert.equal(atThreshold.toRevoke.length, 5)
    assert.ok(atThreshold.toRevoke.every((item) => !item.requiresApproval))

    const aboveThreshold = computeAccessDiff({
      adapterId: 'vercel',
      identityKey: 'email',
      now: fixedNow,
      desired: [],
      actual: makeActual(DEFAULT_BULK_REVOKE_APPROVAL_THRESHOLD + 1),
    })
    assert.equal(aboveThreshold.toRevoke.length, 6)
    assert.ok(
      aboveThreshold.toRevoke.every((item) => item.requiresApproval === true),
    )

    const customThresholdAndHook = computeAccessDiff({
      adapterId: 'vercel',
      identityKey: 'email',
      now: fixedNow,
      bulkRevokeApprovalThreshold: 2,
      requiresApproval: (item) =>
        item.action === 'grant' && item.desiredRole === 'owner',
      desired: [
        {
          memberId: 1,
          email: 'new-owner@tum-blockchain.com',
          targetRole: 'owner',
        },
        {
          memberId: 2,
          email: 'new-member@tum-blockchain.com',
          targetRole: 'member',
        },
      ],
      actual: makeActual(3),
    })

    const ownerGrant = customThresholdAndHook.toGrant.find(
      (i) => i.identifier === 'new-owner@tum-blockchain.com',
    )
    const memberGrant = customThresholdAndHook.toGrant.find(
      (i) => i.identifier === 'new-member@tum-blockchain.com',
    )
    assert.equal(ownerGrant.requiresApproval, true)
    assert.equal(memberGrant.requiresApproval, undefined)
    assert.ok(
      customThresholdAndHook.toRevoke.every(
        (item) => item.requiresApproval === true,
      ),
    )
  })
})

describe('Secret providers & validateAdapterSecrets', () => {
  test('createInMemorySecretProvider handles present, absent, whitespace, invalid names, and MissingSecretError', async () => {
    const provider = createInMemorySecretProvider({
      'vercel.team.token': 'tok_123',
      'blank.secret': '   ',
    })

    assert.equal(await provider.getSecret('vercel.team.token'), 'tok_123')
    assert.equal(await provider.hasSecret('vercel.team.token'), true)
    assert.equal(await provider.requireSecret('vercel.team.token'), 'tok_123')

    assert.equal(await provider.getSecret('blank.secret'), null)
    assert.equal(await provider.hasSecret('blank.secret'), false)
    assert.equal(await provider.getSecret('missing.secret'), null)

    await assert.rejects(
      () => provider.requireSecret('missing.secret', 'MISSING_ENV'),
      (err) => {
        assert.ok(err instanceof MissingSecretError)
        assert.equal(err.secretName, 'missing.secret')
        assert.equal(err.envVar, 'MISSING_ENV')
        assert.match(err.message, /missing\.secret/)
        assert.match(err.message, /MISSING_ENV/)
        return true
      },
    )

    assert.throws(
      () => createInMemorySecretProvider({ BAD_NAME: 'x' }),
      /Invalid provisioning secret name/,
    )
    await assert.rejects(
      () => provider.getSecret('INVALID'),
      /Invalid provisioning secret name/,
    )
  })

  test('createSupabaseVaultSecretProvider reads from Vault RPC get_provisioning_secret', async () => {
    const rpcCalls = []
    const rpcClient = {
      async rpc(fn, params) {
        rpcCalls.push({ fn, params })
        if (params?.p_name === 'vercel.team.token') {
          return { data: 'vault_secret_value', error: null }
        }
        return { data: null, error: null }
      },
    }

    const provider = createSupabaseVaultSecretProvider({
      rpcClient,
      allowEnvFallback: false,
    })

    assert.equal(await provider.getSecret('vercel.team.token'), 'vault_secret_value')
    assert.equal(await provider.hasSecret('vercel.team.token'), true)
    assert.equal(await provider.getSecret('unknown.secret'), null)
    assert.deepEqual(rpcCalls[0], {
      fn: 'get_provisioning_secret',
      params: { p_name: 'vercel.team.token' },
    })

    await assert.rejects(
      () => provider.requireSecret('unknown.secret', 'UNKNOWN_SECRET'),
      MissingSecretError,
    )
  })

  test('createSupabaseVaultSecretProvider supports non-prod env fallback (explicit envVar and derived key)', async () => {
    const env = {
      VERCEL_API_TOKEN: 'from_explicit_env',
      ACCESS_PROVISIONING_SECRET_GITHUB_ORG_PAT: 'from_derived_env',
    }

    const nullVaultProvider = createSupabaseVaultSecretProvider({
      rpcClient: {
        async rpc() {
          return { data: null, error: null }
        },
      },
      allowEnvFallback: true,
      env,
    })

    assert.equal(
      await nullVaultProvider.getSecret('vercel.team.token', 'VERCEL_API_TOKEN'),
      'from_explicit_env',
    )
    assert.equal(
      await nullVaultProvider.getSecret('github.org.pat'),
      'from_derived_env',
    )

    const errorVaultProvider = createSupabaseVaultSecretProvider({
      rpcClient: {
        async rpc() {
          return { data: null, error: { message: 'vault temporarily down' } }
        },
      },
      allowEnvFallback: true,
      env,
    })
    assert.equal(
      await errorVaultProvider.getSecret('vercel.team.token', 'VERCEL_API_TOKEN'),
      'from_explicit_env',
    )

    const noClientProvider = createSupabaseVaultSecretProvider({
      rpcClient: null,
      allowEnvFallback: true,
      env,
    })
    assert.equal(
      await noClientProvider.getSecret('github.org.pat'),
      'from_derived_env',
    )
  })

  test('createSupabaseVaultSecretProvider fails closed in production on Vault RPC error or unavailable client', async () => {
    const errorVaultProd = createSupabaseVaultSecretProvider({
      rpcClient: {
        async rpc() {
          return { data: null, error: { message: 'permission denied' } }
        },
      },
      allowEnvFallback: false,
      env: {
        VERCEL_API_TOKEN: 'must_not_be_used_in_prod',
      },
    })

    await assert.rejects(
      () => errorVaultProd.getSecret('vercel.team.token', 'VERCEL_API_TOKEN'),
      /Failed to fetch provisioning secret "vercel\.team\.token" from Supabase Vault: permission denied/,
    )

    const missingClientProd = createSupabaseVaultSecretProvider({
      rpcClient: null,
      allowEnvFallback: false,
      env: {
        VERCEL_API_TOKEN: 'must_not_be_used_in_prod',
      },
    })

    await assert.rejects(
      () => missingClientProd.getSecret('vercel.team.token', 'VERCEL_API_TOKEN'),
      /Supabase Vault client is unavailable/,
    )

    const nullResultProd = createSupabaseVaultSecretProvider({
      rpcClient: {
        async rpc() {
          return { data: null, error: null }
        },
      },
      allowEnvFallback: false,
      env: {
        VERCEL_API_TOKEN: 'must_not_be_used_in_prod',
      },
    })

    assert.equal(
      await nullResultProd.getSecret('vercel.team.token', 'VERCEL_API_TOKEN'),
      null,
    )
  })

  test('createSupabaseVaultSecretProvider respects cacheTtlMs and expires cached values', async () => {
    let calls = 0
    let currentTime = 1_000
    const provider = createSupabaseVaultSecretProvider({
      rpcClient: {
        async rpc() {
          calls += 1
          return { data: `secret-v${calls}`, error: null }
        },
      },
      allowEnvFallback: false,
      cacheTtlMs: 5_000,
      now: () => currentTime,
    })

    assert.equal(await provider.getSecret('vercel.team.token'), 'secret-v1')
    currentTime = 4_000
    assert.equal(await provider.getSecret('vercel.team.token'), 'secret-v1')
    assert.equal(calls, 1)

    currentTime = 6_000
    assert.equal(await provider.getSecret('vercel.team.token'), 'secret-v2')
    assert.equal(calls, 2)
  })

  test('getAccessVaultAdminClient uses isolated ACCESS_VAULT_* env vars and never falls back to main DB credentials', async () => {
    const createClientCalls = []
    const rpcCalls = []
    const mockedSecrets = loadProvisioningModule('secrets.ts', {
      '@supabase/supabase-js': {
        createClient(url, key, options) {
          createClientCalls.push({ url, key, options })
          return {
            async rpc(fn, params) {
              rpcCalls.push({ fn, params })
              return { data: 'isolated-vault-secret', error: null }
            },
          }
        },
      },
    })

    // Main membership DB credentials alone must NEVER be used for the isolated Vault
    const mainDbOnlyEnv = {
      NEXT_PUBLIC_SUPABASE_URL: 'https://main-db.supabase.co',
      SUPABASE_SERVICE_ROLE_KEY: 'main-db-service-role-key',
    }
    assert.equal(mockedSecrets.getAccessVaultAdminClient(mainDbOnlyEnv), null)
    assert.equal(getAccessVaultAdminClient(mainDbOnlyEnv), null)
    assert.equal(createClientCalls.length, 0)

    const prodMainDbOnlyProvider =
      mockedSecrets.createSupabaseVaultSecretProvider({
        allowEnvFallback: false,
        env: mainDbOnlyEnv,
      })
    await assert.rejects(
      () => prodMainDbOnlyProvider.getSecret('vercel.team.token'),
      /Supabase Vault client is unavailable/,
    )

    // Missing either Vault env var also returns null
    assert.equal(
      mockedSecrets.getAccessVaultAdminClient({
        ACCESS_VAULT_SUPABASE_URL: 'https://vault.supabase.co',
      }),
      null,
    )
    assert.equal(
      mockedSecrets.getAccessVaultAdminClient({
        ACCESS_VAULT_SUPABASE_SERVICE_ROLE_KEY: 'vault-service-role-key',
      }),
      null,
    )

    // With isolated Vault env vars configured, createClient receives them with auth disabled
    const vaultEnv = {
      ...mainDbOnlyEnv,
      ACCESS_VAULT_SUPABASE_URL: 'https://vault-isolated.supabase.co',
      ACCESS_VAULT_SUPABASE_SERVICE_ROLE_KEY: 'vault-isolated-service-key',
    }
    const provider = mockedSecrets.createSupabaseVaultSecretProvider({
      allowEnvFallback: false,
      env: vaultEnv,
    })

    assert.equal(
      await provider.getSecret('vercel.team.token'),
      'isolated-vault-secret',
    )
    assert.equal(createClientCalls.length, 1)
    assert.deepEqual(createClientCalls[0], {
      url: 'https://vault-isolated.supabase.co',
      key: 'vault-isolated-service-key',
      options: {
        auth: {
          autoRefreshToken: false,
          persistSession: false,
        },
      },
    })
    assert.deepEqual(rpcCalls[0], {
      fn: 'get_provisioning_secret',
      params: { p_name: 'vercel.team.token' },
    })
  })

  test('validateAdapterSecrets checks required secrets and ignores optional ones', async () => {
    const secrets = createInMemorySecretProvider({
      'vercel.team.token': 'tok_live',
    })

    const okResult = await validateAdapterSecrets(
      {
        requiredSecrets: [
          {
            name: 'vercel.team.token',
            description: 'Team API token',
            envVar: 'VERCEL_TEAM_TOKEN',
            required: true,
          },
          {
            name: 'vercel.team.slug',
            description: 'Optional team slug override',
            required: false,
          },
        ],
      },
      secrets,
    )
    assert.deepEqual(okResult, { ok: true, missing: [] })

    const missingResult = await validateAdapterSecrets(
      {
        requiredSecrets: [
          {
            name: 'vercel.team.token',
            description: 'Team API token',
          },
          {
            name: 'vercel.team.id',
            description: 'Team ID',
            envVar: 'VERCEL_TEAM_ID',
          },
        ],
      },
      secrets,
    )
    assert.equal(missingResult.ok, false)
    assert.equal(missingResult.missing.length, 1)
    assert.equal(missingResult.missing[0].name, 'vercel.team.id')
  })
})

describe('createAdapterRegistry & defaultAdapterRegistry', () => {
  test('registers, retrieves, requires, lists, and exports defensive metadata copies', () => {
    const registry = createAdapterRegistry()
    const customAdapter = createManualTaskAdapter({
      id: 'plausible-analytics',
      displayName: 'Plausible Analytics',
      ownerRole: 'Head of IT',
      requiredSecrets: [
        {
          name: 'plausible.stats.key',
          description: 'Read-only stats API key',
          required: false,
        },
      ],
    })

    assert.equal(registry.has('plausible-analytics'), false)
    assert.equal(registry.get('plausible-analytics'), undefined)
    assert.throws(
      () => registry.require('plausible-analytics'),
      /is not registered/,
    )

    registry.register(customAdapter)

    assert.equal(registry.has('plausible-analytics'), true)
    assert.equal(registry.get('plausible-analytics'), customAdapter)
    assert.equal(registry.require('plausible-analytics'), customAdapter)
    assert.deepEqual(registry.list(), [customAdapter])

    const metadata = registry.listMetadata()
    assert.equal(metadata.length, 1)
    assert.equal(metadata[0].id, 'plausible-analytics')
    assert.equal(metadata[0].displayName, 'Plausible Analytics')
    assert.equal(metadata[0].mode, 'manual')
    assert.equal(metadata[0].identityKey, 'email')
    assert.equal(metadata[0].requiredSecrets.length, 1)

    // Mutating returned metadata must not mutate adapter internals
    metadata[0].capabilities.canGrant = true
    metadata[0].requiredSecrets.pop()
    assert.equal(customAdapter.capabilities.canGrant, false)
    assert.equal(customAdapter.requiredSecrets.length, 1)
  })

  test('rejects duplicate IDs and invalid adapter slugs', () => {
    const registry = createAdapterRegistry()
    registry.register(manualTaskAdapter)

    assert.throws(
      () => registry.register(manualTaskAdapter),
      /already registered/,
    )

    assert.throws(
      () =>
        registry.register({
          ...manualTaskAdapter,
          id: 'Invalid_ID',
        }),
      /Invalid adapter id/,
    )
  })

  test('defaultAdapterRegistry comes pre-populated with manual-task and all 13 platform adapters (14 total)', () => {
    const expectedIds = [
      'manual-task',
      'github',
      'vercel',
      'vaultwarden',
      'supabase',
      'mailgun',
      'plausible',
      'google-workspace',
      'tally',
      'notion',
      'whatsapp',
      'ghost',
      'pitch',
      'access-management',
    ]
    assert.equal(defaultAdapterRegistry.list().length, expectedIds.length)
    for (const id of expectedIds) {
      assert.equal(defaultAdapterRegistry.has(id), true, `expected ${id} registered`)
      assert.equal(defaultAdapterRegistry.require(id).id, id)
    }
  })
})

describe('createManualTaskAdapter', () => {
  test('validates required config fields', () => {
    assert.throws(
      () =>
        createManualTaskAdapter({
          id: 'BAD',
          displayName: 'Valid',
          ownerRole: 'Head of IT',
        }),
      /Invalid manual-task adapter id/,
    )
    assert.throws(
      () =>
        createManualTaskAdapter({
          id: 'valid-slug',
          displayName: '   ',
          ownerRole: 'Head of IT',
        }),
      /displayName must be non-empty/,
    )
    assert.throws(
      () =>
        createManualTaskAdapter({
          id: 'valid-slug',
          displayName: 'Valid',
          ownerRole: '',
        }),
      /ownerRole must be non-empty/,
    )
  })

  test('pure manual adapter queues actionable grant/revoke tasks and logs to ctx.logger', async () => {
    const adapter = createManualTaskAdapter({
      id: 'notion-workspace',
      displayName: 'Notion Workspace',
      ownerRole: 'Head of Operations',
      runbookUrl: 'https://wiki.tum-blockchain.com/runbooks/notion',
    })

    assert.equal(adapter.mode, 'manual')
    assert.equal(adapter.capabilities.canList, false)
    assert.equal(adapter.capabilities.canGrant, false)
    assert.equal(adapter.capabilities.canRevoke, false)

    const logs = []
    const ctx = {
      secrets: createInMemorySecretProvider(),
      logger: {
        info: (msg, meta) => logs.push({ level: 'info', msg, meta }),
        warn: (msg, meta) => logs.push({ level: 'warn', msg, meta }),
        error: (msg, meta) => logs.push({ level: 'error', msg, meta }),
      },
    }

    assert.deepEqual(await adapter.listAccess(ctx), [])

    const diff = await adapter.dryRunDiff(
      [
        {
          memberId: 1,
          email: 'alice@tum-blockchain.com',
          targetRole: 'member',
        },
      ],
      ctx,
    )
    assert.equal(diff.manualTasks.length, 1)
    assert.equal(diff.toGrant.length, 0)

    const grantResults = await adapter.grantAccess(diff.manualTasks, ctx)
    assert.equal(grantResults.length, 1)
    assert.equal(grantResults[0].outcome, 'queued_manual')
    assert.match(grantResults[0].details, /Manually grant role "member"/)
    assert.match(grantResults[0].details, /Head of Operations/)
    assert.match(
      grantResults[0].details,
      /https:\/\/wiki\.tum-blockchain\.com\/runbooks\/notion/,
    )

    const revokeResults = await adapter.revokeAccess(
      [
        {
          action: 'manual_task',
          identifier: 'former@tum-blockchain.com',
          currentRole: 'admin',
          reason: 'Offboarded',
        },
      ],
      ctx,
    )
    assert.equal(revokeResults[0].outcome, 'queued_manual')
    assert.match(revokeResults[0].details, /Manually revoke role "admin"/)
    assert.equal(logs.length, 2)

    const health = await adapter.healthCheck(ctx)
    assert.equal(health.ok, true)
  })

  test('hybrid manual adapter uses listAccessFn and protects configured accounts', async () => {
    const actualRecords = [
      {
        externalId: 's-1',
        email: 'it@tum-blockchain.com',
        role: 'owner',
        status: 'active',
      },
      {
        externalId: 's-2',
        email: 'keep@tum-blockchain.com',
        role: 'editor',
        status: 'active',
      },
      {
        externalId: 's-3',
        email: 'remove@tum-blockchain.com',
        role: 'editor',
        status: 'active',
      },
    ]

    const adapter = createManualTaskAdapter({
      id: 'supabase-org',
      displayName: 'Supabase Organization',
      ownerRole: 'Head of IT',
      protectedIdentifiers: ['it@tum-blockchain.com'],
      protectedRoles: ['owner'],
      listAccessFn: async () => actualRecords,
    })

    assert.equal(adapter.mode, 'hybrid')
    assert.equal(adapter.capabilities.canList, true)

    const ctx = { secrets: createInMemorySecretProvider(), dryRun: true }
    const diff = await adapter.dryRunDiff(
      [
        {
          memberId: 1,
          email: 'keep@tum-blockchain.com',
          targetRole: 'editor',
        },
        {
          memberId: 2,
          email: 'invite@tum-blockchain.com',
          targetRole: 'developer',
        },
      ],
      ctx,
    )

    assert.equal(diff.unchangedCount, 1)
    assert.deepEqual(diff.protectedSkipped, ['it@tum-blockchain.com'])
    assert.deepEqual(diff.toGrant, [])
    assert.deepEqual(diff.toRevoke, [])
    assert.deepEqual(
      diff.manualTasks.map((t) => ({
        identifier: t.identifier,
        originalAction: t.metadata?.originalAction,
      })),
      [
        { identifier: 'invite@tum-blockchain.com', originalAction: 'grant' },
        { identifier: 'remove@tum-blockchain.com', originalAction: 'revoke' },
      ],
    )
  })
})

// --- Contract test harness verification against built-in, hybrid, template, and custom automated adapters ---

runAdapterContractTests({
  name: 'manualTaskAdapter (pure manual)',
  createAdapter: () => manualTaskAdapter,
  createContext: () => ({
    secrets: createInMemorySecretProvider(),
    dryRun: true,
  }),
  sampleDesired: [
    {
      memberId: 1,
      email: 'alice@tum-blockchain.com',
      targetRole: 'member',
    },
  ],
  sampleActual: [],
  expectManualOnly: true,
})

const hybridSampleActual = [
  {
    externalId: 'hyb-1',
    email: 'alice@tum-blockchain.com',
    role: 'member',
    status: 'active',
  },
  {
    externalId: 'hyb-2',
    email: 'bob@tum-blockchain.com',
    role: 'viewer',
    status: 'active',
  },
]

runAdapterContractTests({
  name: 'createManualTaskAdapter (hybrid)',
  createAdapter: () =>
    createManualTaskAdapter({
      id: 'hybrid-tool',
      displayName: 'Hybrid Tool',
      ownerRole: 'Head of IT',
      listAccessFn: async () => hybridSampleActual.map((r) => ({ ...r })),
    }),
  createContext: () => ({
    secrets: createInMemorySecretProvider(),
    dryRun: true,
  }),
  sampleDesired: [
    {
      memberId: 1,
      email: 'alice@tum-blockchain.com',
      targetRole: 'member',
    },
    {
      memberId: 2,
      email: 'carol@tum-blockchain.com',
      targetRole: 'admin',
    },
  ],
  sampleActual: hybridSampleActual,
  expectManualOnly: true,
})

function createMockAutomatedAdapter(initialRecords) {
  const store = initialRecords.map((r) => ({ ...r }))
  let mutations = 0

  return {
    getMutationCount: () => mutations,
    adapter: {
      id: 'mock-automated',
      displayName: 'Mock Automated Service',
      mode: 'automated',
      identityKey: 'email',
      requiredSecrets: [
        {
          name: 'mock-automated.api.token',
          description: 'API token for mock automated service',
          envVar: 'MOCK_AUTOMATED_API_TOKEN',
          required: true,
        },
      ],
      roles: [
        { id: 'member', label: 'Member', privileged: false },
        { id: 'admin', label: 'Admin', privileged: true },
      ],
      capabilities: {
        canList: true,
        canGrant: true,
        canRevoke: true,
        canUpdateRole: true,
        supportsDryRun: true,
      },

      async listAccess(ctx) {
        await ctx.secrets.requireSecret(
          'mock-automated.api.token',
          'MOCK_AUTOMATED_API_TOKEN',
        )
        return store.map((r) => ({ ...r }))
      },

      async dryRunDiff(desired, ctx) {
        const actual = await this.listAccess(ctx)
        return computeAccessDiff({
          adapterId: this.id,
          identityKey: this.identityKey,
          desired,
          actual,
          protectedIdentifiers: ['it@tum-blockchain.com'],
          protectedRoles: ['owner'],
        })
      },

      async grantAccess(items, ctx) {
        if (items.length === 0) return []
        await ctx.secrets.requireSecret(
          'mock-automated.api.token',
          'MOCK_AUTOMATED_API_TOKEN',
        )
        return items.map((item) => {
          if (ctx.dryRun) {
            return {
              adapterId: this.id,
              action: item.action,
              identifier: item.identifier,
              outcome: 'skipped',
            }
          }
          mutations += 1
          store.push({
            externalId: `ext-${store.length + 1}`,
            email: item.identifier,
            role: item.desiredRole ?? 'member',
            status: 'active',
          })
          return {
            adapterId: this.id,
            action: item.action,
            identifier: item.identifier,
            outcome: 'applied',
          }
        })
      },

      async revokeAccess(items, ctx) {
        if (items.length === 0) return []
        await ctx.secrets.requireSecret(
          'mock-automated.api.token',
          'MOCK_AUTOMATED_API_TOKEN',
        )
        return items.map((item) => {
          if (ctx.dryRun) {
            return {
              adapterId: this.id,
              action: item.action,
              identifier: item.identifier,
              outcome: 'skipped',
            }
          }
          mutations += 1
          const idx = store.findIndex(
            (r) => normalizeIdentifier(r.email ?? '') === item.identifier,
          )
          if (idx >= 0) store.splice(idx, 1)
          return {
            adapterId: this.id,
            action: item.action,
            identifier: item.identifier,
            outcome: 'applied',
          }
        })
      },
    },
  }
}

const automatedSampleActual = [
  {
    externalId: 'auto-1',
    email: 'it@tum-blockchain.com',
    role: 'owner',
    status: 'active',
  },
  {
    externalId: 'auto-2',
    email: 'alice@tum-blockchain.com',
    role: 'member',
    status: 'active',
  },
  {
    externalId: 'auto-3',
    email: 'former@tum-blockchain.com',
    role: 'member',
    status: 'active',
  },
]

let lastAutomatedHarness = null

runAdapterContractTests({
  name: 'mockAutomatedAdapter (automated)',
  createAdapter: () => {
    lastAutomatedHarness = createMockAutomatedAdapter(automatedSampleActual)
    return lastAutomatedHarness.adapter
  },
  createContext: ({ dryRun = true } = {}) => ({
    secrets: createInMemorySecretProvider({
      'mock-automated.api.token': 'mock_secret_token',
    }),
    dryRun,
  }),
  sampleDesired: [
    {
      memberId: 1,
      email: 'alice@tum-blockchain.com',
      targetRole: 'admin',
    },
    {
      memberId: 2,
      email: 'new-member@tum-blockchain.com',
      targetRole: 'member',
    },
  ],
  sampleActual: automatedSampleActual,
  assertNoMutations: () => {
    assert.equal(lastAutomatedHarness.getMutationCount(), 0)
  },
})

runAdapterContractTests({
  name: 'templateAdapter (_template blueprint)',
  createAdapter: () => templateAdapter,
  createContext: ({ dryRun = true } = {}) => ({
    secrets: createInMemorySecretProvider({
      'example-tool.api.token': 'template_test_token',
    }),
    dryRun,
  }),
  sampleDesired: [
    {
      memberId: 1,
      email: 'alice@tum-blockchain.com',
      targetRole: 'member',
    },
  ],
  sampleActual: [],
})
