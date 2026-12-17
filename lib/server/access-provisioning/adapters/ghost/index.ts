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

export const GHOST_ADAPTER_ID = "ghost"
export const GHOST_DISPLAY_NAME = "Ghost Blog (blog.tum-blockchain.com)"

// No API to check against: the rulebook lists Ghost's staff roles (owner excluded).
const GHOST_ROLES: readonly AdapterRole[] = [
  { id: "contributor", label: "Contributor", privileged: false },
  { id: "author", label: "Author", privileged: false },
  { id: "editor", label: "Editor", privileged: false },
  { id: "admin", label: "Administrator", privileged: true },
]

export const GHOST_DEFAULT_OWNER_ROLE = "Head of IT"
export const GHOST_DEFAULT_RUNBOOK_URL = "https://blog.tum-blockchain.com/ghost"
export const GHOST_DEFAULT_PROTECTED_IDENTIFIERS = [
  "it@tum-blockchain.com",
] as const

export const GHOST_PROVISIONING_NOTE =
  "Ghost Blog staff access is opt-in only and subject to periodic staff audits; manage staff invites, roles, and removals manually in Ghost Admin (Settings -> Staff)."

export interface GhostAdapterOptions {
  ownerRole?: string
  protectedIdentifiers?: readonly string[]
  protectedRoles?: readonly string[]
  runbookUrl?: string
  bulkRevokeApprovalThreshold?: number
  requiresApproval?: (item: AccessDiffItem) => boolean
  listAccessFn?: ManualTaskAdapterConfig["listAccessFn"]
}

function buildGhostChecklist(
  verb: "grant" | "revoke",
  item: AccessDiffItem,
  runbookUrl: string,
  baseDetails: string | undefined,
): string {
  const originalAction =
    typeof item.metadata?.originalAction === "string"
      ? item.metadata.originalAction
      : undefined
  const isRoleUpdate =
    verb === "grant" &&
    (originalAction === "update" ||
      (Boolean(item.currentRole) && Boolean(item.desiredRole)))

  let checklist: string
  if (verb === "revoke") {
    checklist = `Checklist: Open Ghost Admin (${runbookUrl}) -> Settings -> Staff; revoke any pending invite or suspend/delete staff account ${item.identifier} (re-assigning published posts if needed), and verify no stale staff accounts remain.`
  } else if (isRoleUpdate) {
    checklist = `Checklist: Open Ghost Admin (${runbookUrl}) -> Settings -> Staff; update ${item.identifier} role from "${item.currentRole ?? "existing"}" to "${item.desiredRole ?? "author"}".`
  } else {
    const roleLabel = item.desiredRole ?? "author"
    checklist = `Checklist: Open Ghost Admin (${runbookUrl}) -> Settings -> Staff -> Invite people; send an opt-in staff invite to ${item.identifier} with role "${roleLabel}".`
  }

  const prefix = baseDetails ? `${baseDetails} ` : ""
  return `${prefix}${checklist} Note: ${GHOST_PROVISIONING_NOTE}`
}

/**
 * Ghost Blog (`blog.tum-blockchain.com`) manual access provisioning adapter.
 *
 * Built on `createManualTaskAdapter`. Queues tracked manual tasks for the Head of IT
 * to invite, update, or revoke staff accounts in Ghost Admin (`Settings -> Staff`),
 * enforcing opt-in-only access and periodic staff audits.
 */
export function createGhostAdapter(
  options: GhostAdapterOptions = {},
): AccessAdapter {
  const runbookUrl = options.runbookUrl ?? GHOST_DEFAULT_RUNBOOK_URL
  const baseAdapter = createManualTaskAdapter({
    id: GHOST_ADAPTER_ID,
    displayName: GHOST_DISPLAY_NAME,
    ownerRole: options.ownerRole ?? GHOST_DEFAULT_OWNER_ROLE,
    identityKey: "email",
    roles: GHOST_ROLES,
    protectedIdentifiers: options.protectedIdentifiers
      ? [...options.protectedIdentifiers]
      : [...GHOST_DEFAULT_PROTECTED_IDENTIFIERS],
    protectedRoles: options.protectedRoles
      ? [...options.protectedRoles]
      : undefined,
    runbookUrl,
    bulkRevokeApprovalThreshold: options.bulkRevokeApprovalThreshold,
    requiresApproval: options.requiresApproval,
    listAccessFn: options.listAccessFn,
  })

  const enrichResults = (
    verb: "grant" | "revoke",
    items: AccessDiffItem[],
    results: ProvisioningResult[],
  ): ProvisioningResult[] => {
    return results.map((result, index) => {
      const item = items[index]
      return {
        ...result,
        details: item
          ? buildGhostChecklist(verb, item, runbookUrl, result.details)
          : result.details,
      }
    })
  }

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
      return enrichResults("grant", items, results)
    },
    revokeAccess: async (
      items: AccessDiffItem[],
      ctx: AdapterContext,
    ): Promise<ProvisioningResult[]> => {
      const results = await baseAdapter.revokeAccess(items, ctx)
      return enrichResults("revoke", items, results)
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
          ? `${baseHealth.details}. ${GHOST_PROVISIONING_NOTE}`
          : GHOST_PROVISIONING_NOTE,
      }
    },
  }
}

export const ghostAdapter: AccessAdapter = createGhostAdapter()
