import 'server-only'

import type {
  AdapterRole,
  AccessAdapter,
  AccessDiff,
  AccessDiffItem,
  ActualAccessRecord,
  AdapterCapabilities,
  AdapterHealthCheckResult,
  ProvisioningResult,
} from '../../types'

export const ACCESS_MANAGEMENT_ADAPTER_ID = 'access-management'
export const ACCESS_MANAGEMENT_MANAGER_ROLE = 'manager'

/**
 * The seats whose rule may give Access Management. Everyone else gets it only through a
 * member rule. Keep in step with public.access_management_allows() in
 * supabase/migrations/2026-12-16_09_access_management_permission.sql, which decides who can open the page.
 */
export const ACCESS_MANAGEMENT_SEATS = ['president', 'vice_president', 'head_of_it'] as const

const ACCESS_MANAGEMENT_ROLES: readonly AdapterRole[] = [
  { id: ACCESS_MANAGEMENT_MANAGER_ROLE, label: 'Manager', privileged: true },
]

const CAPABILITIES: AdapterCapabilities = {
  canList: false,
  canGrant: false,
  canRevoke: false,
  canUpdateRole: false,
  supportsDryRun: true,
}

const NOTE =
  'Access Management is this page. A rule takes effect as soon as it is saved: the database decides who can open the page from these rules, so there is nothing to provision.'

/**
 * The Access Management page itself. Its rules decide who can open the page and manage
 * every other platform's rules (public.can_manage_access_provisioning()), so it has no
 * external account to compare or change.
 */
export function createAccessManagementAdapter(): AccessAdapter {
  const skip = (items: AccessDiffItem[]): ProvisioningResult[] =>
    items.map((item) => ({
      adapterId: ACCESS_MANAGEMENT_ADAPTER_ID,
      action: item.action,
      identifier: item.identifier,
      outcome: 'skipped',
      details: NOTE,
    }))

  return {
    id: ACCESS_MANAGEMENT_ADAPTER_ID,
    displayName: 'Access Management',
    mode: 'automated',
    identityKey: 'email',
    requiredSecrets: [],
    roles: ACCESS_MANAGEMENT_ROLES,
    ruleSeats: ACCESS_MANAGEMENT_SEATS,
    capabilities: { ...CAPABILITIES },

    async listAccess(): Promise<ActualAccessRecord[]> {
      return []
    },

    async dryRunDiff(): Promise<AccessDiff> {
      return {
        adapterId: ACCESS_MANAGEMENT_ADAPTER_ID,
        generatedAt: new Date().toISOString(),
        toGrant: [],
        toRevoke: [],
        toUpdate: [],
        manualTasks: [],
        unchangedCount: 0,
        unmappedIdentities: [],
        protectedSkipped: [],
      }
    },

    async grantAccess(items: AccessDiffItem[]): Promise<ProvisioningResult[]> {
      return skip(items)
    },

    async revokeAccess(items: AccessDiffItem[]): Promise<ProvisioningResult[]> {
      return skip(items)
    },

    async healthCheck(): Promise<AdapterHealthCheckResult> {
      return { ok: true, details: NOTE }
    },
  }
}

export const accessManagementAdapter: AccessAdapter = createAccessManagementAdapter()
