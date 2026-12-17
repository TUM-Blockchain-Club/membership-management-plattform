import 'server-only'

import {
  createManualTaskAdapter,
  type ManualTaskAdapterConfig,
} from "../manual-task"
import type {
  AccessAdapter,
  AdapterRole,
  AccessDiffItem,
  AdapterContext,
  AdapterHealthCheckResult,
  DesiredEntitlement,
  ProvisioningResult,
} from "../../types"

export const PLAUSIBLE_ADAPTER_ID = "plausible"
export const PLAUSIBLE_DISPLAY_NAME = "Plausible Analytics (Self-Hosted CE)"

// No API to check against: the rulebook lists Plausible's site roles (owner excluded).
const PLAUSIBLE_ROLES: readonly AdapterRole[] = [
  { id: "viewer", label: "Viewer", privileged: false },
  { id: "editor", label: "Editor", privileged: false },
  { id: "admin", label: "Admin", privileged: true },
]

export const PLAUSIBLE_DEFAULT_OWNER_ROLE = "Head of IT (Carle Server)"
export const PLAUSIBLE_DEFAULT_RUNBOOK_URL =
  "https://plausible.rbg.tum-blockchain.com"
export const PLAUSIBLE_DEFAULT_PROTECTED_IDENTIFIERS = [
  "it@tum-blockchain.com",
] as const

export const PLAUSIBLE_CE_PROVISIONING_NOTE =
  "Self-hosted Plausible CE lacks the /api/v1/sites/guests HTTP provisioning API and runs with DISABLE_REGISTRATION=invite_only; manage invites and site/team memberships manually in the Plausible UI."

export interface PlausibleAdapterOptions {
  ownerRole?: string
  protectedIdentifiers?: readonly string[]
  protectedRoles?: readonly string[]
  runbookUrl?: string
  bulkRevokeApprovalThreshold?: number
  requiresApproval?: (item: AccessDiffItem) => boolean
  listAccessFn?: ManualTaskAdapterConfig["listAccessFn"]
}

function appendPlausibleNote(
  results: ProvisioningResult[],
): ProvisioningResult[] {
  return results.map((result) => ({
    ...result,
    details: result.details
      ? `${result.details} Note: ${PLAUSIBLE_CE_PROVISIONING_NOTE}`
      : PLAUSIBLE_CE_PROVISIONING_NOTE,
  }))
}

/**
 * Self-hosted Plausible Analytics Community Edition (CE) access provisioning adapter.
 *
 * Self-hosted Plausible CE does not expose the Enterprise/Cloud `/api/v1/sites/guests`
 * HTTP provisioning API and operates on TBC's Carle server with
 * `DISABLE_REGISTRATION=invite_only`, so membership changes are queued as tracked
 * manual tasks for the Head of IT (Carle Server).
 */
export function createPlausibleAdapter(
  options: PlausibleAdapterOptions = {},
): AccessAdapter {
  const baseAdapter = createManualTaskAdapter({
    id: PLAUSIBLE_ADAPTER_ID,
    displayName: PLAUSIBLE_DISPLAY_NAME,
    ownerRole: options.ownerRole ?? PLAUSIBLE_DEFAULT_OWNER_ROLE,
    identityKey: "email",
    roles: PLAUSIBLE_ROLES,
    protectedIdentifiers: options.protectedIdentifiers
      ? [...options.protectedIdentifiers]
      : [...PLAUSIBLE_DEFAULT_PROTECTED_IDENTIFIERS],
    protectedRoles: options.protectedRoles
      ? [...options.protectedRoles]
      : undefined,
    runbookUrl: options.runbookUrl ?? PLAUSIBLE_DEFAULT_RUNBOOK_URL,
    bulkRevokeApprovalThreshold: options.bulkRevokeApprovalThreshold,
    requiresApproval: options.requiresApproval,
    listAccessFn: options.listAccessFn,
  })

  return {
    id: baseAdapter.id,
    displayName: baseAdapter.displayName,
    mode: baseAdapter.mode,
    identityKey: baseAdapter.identityKey,
    requiredSecrets: baseAdapter.requiredSecrets,
    capabilities: baseAdapter.capabilities,
    roles: baseAdapter.roles,
    ruleMetadataLists: baseAdapter.ruleMetadataLists,
    listAccess: (ctx: AdapterContext) => baseAdapter.listAccess(ctx),
    dryRunDiff: (desired: DesiredEntitlement[], ctx: AdapterContext) =>
      baseAdapter.dryRunDiff(desired, ctx),
    grantAccess: async (
      items: AccessDiffItem[],
      ctx: AdapterContext,
    ): Promise<ProvisioningResult[]> => {
      const results = await baseAdapter.grantAccess(items, ctx)
      return appendPlausibleNote(results)
    },
    revokeAccess: async (
      items: AccessDiffItem[],
      ctx: AdapterContext,
    ): Promise<ProvisioningResult[]> => {
      const results = await baseAdapter.revokeAccess(items, ctx)
      return appendPlausibleNote(results)
    },
    healthCheck: async (
      ctx: AdapterContext,
    ): Promise<AdapterHealthCheckResult> => {
      const baseHealth = baseAdapter.healthCheck
        ? await baseAdapter.healthCheck(ctx)
        : { ok: true }
      return {
        ok: baseHealth.ok,
        details: baseHealth.details
          ? `${baseHealth.details}. ${PLAUSIBLE_CE_PROVISIONING_NOTE}`
          : PLAUSIBLE_CE_PROVISIONING_NOTE,
      }
    },
  }
}

export const plausibleAdapter: AccessAdapter = createPlausibleAdapter()
