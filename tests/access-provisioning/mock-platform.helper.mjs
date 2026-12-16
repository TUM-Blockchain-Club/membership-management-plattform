// Mock platforms for orchestrator and lifecycle tests. Nothing here reaches a real platform.
import assert from 'node:assert/strict'

import { loadProvisioningModule } from './contract.helper.mjs'

const { WRITES_ENABLED_ENV, WRITE_PLATFORMS_ENV } = loadProvisioningModule('orchestrator.ts')
const { computeAccessDiff } = loadProvisioningModule('diff.ts')

export const plain = (value) => JSON.parse(JSON.stringify(value))
export const ON = (...platforms) => ({ [WRITES_ENABLED_ENV]: 'true', [WRITE_PLATFORMS_ENV]: platforms.join(',') })

export const member = (id, extra = {}) => ({
  id,
  Name: `Member ${id}`,
  'TBC Email': `m${id}@tum-blockchain.com`,
  'University Email': `m${id}@tum.de`,
  GitHub: `m${id}-gh`,
  Status: 'Active',
  Role: 'Core Member',
  Department: 'Research',
  ...extra,
})

export const rule = (platform_id, subject_type, subject_value, target_role) => ({
  id: `${platform_id}-${subject_type}-${subject_value}`,
  platform_id,
  subject_type,
  subject_value,
  target_role,
  metadata: {},
  enabled: true,
  version: 1,
})

/** A platform held in memory. Its diff is the real computeAccessDiff; writes change its accounts. */
export function mockPlatform({
  id = 'mock',
  mode = 'automated',
  identityKey = 'email',
  roles = [
    { id: 'member', label: 'Member', privileged: false },
    { id: 'admin', label: 'Admin', privileged: true },
  ],
  accounts = [],
  failReads = false,
} = {}) {
  const state = { accounts: accounts.map((a) => ({ ...a })), writes: [], reads: 0, failReads }
  const keyOf = (item) => item.identifier.toLowerCase()
  const adapter = {
    id,
    displayName: id,
    mode,
    identityKey,
    requiredSecrets: [],
    capabilities: {},
    roles,
    async listAccess() {
      if (state.failReads) throw new Error('platform unavailable')
      return state.accounts.map((a) => ({
        externalId: a.account,
        [identityKey === 'email' ? 'email' : 'externalHandle']: a.account,
        role: a.role,
        status: 'active',
      }))
    },
    async dryRunDiff(desired, ctx) {
      assert.equal(ctx.dryRun, true, 'plans read only')
      state.reads += 1
      return computeAccessDiff({ adapterId: id, identityKey, desired, actual: await adapter.listAccess(), manualOnly: mode === 'manual' })
    },
    async grantAccess(items, ctx) {
      assert.notEqual(ctx.dryRun, true)
      assert.ok(ctx.signal instanceof AbortSignal)
      return items.map((item) => {
        state.writes.push({ kind: item.action, identifier: item.identifier, role: item.desiredRole })
        const existing = state.accounts.find((a) => a.account.toLowerCase() === keyOf(item))
        if (existing) existing.role = item.desiredRole
        else state.accounts.push({ account: item.identifier, role: item.desiredRole })
        return { adapterId: id, action: item.action, identifier: item.identifier, outcome: 'applied' }
      })
    },
    async revokeAccess(items, ctx) {
      assert.notEqual(ctx.dryRun, true)
      assert.ok(ctx.signal instanceof AbortSignal)
      return items.map((item) => {
        state.writes.push({ kind: 'revoke', identifier: item.identifier })
        state.accounts = state.accounts.filter((a) => a.account.toLowerCase() !== keyOf(item))
        return { adapterId: id, action: item.action, identifier: item.identifier, outcome: 'applied' }
      })
    },
  }
  return { adapter, state }
}
