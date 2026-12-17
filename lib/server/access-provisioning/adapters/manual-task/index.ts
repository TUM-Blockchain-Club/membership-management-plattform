import 'server-only'

import { computeAccessDiff } from "../../diff"
import {
  ADAPTER_ID_PATTERN,
  isValidAdapterId,
  type AccessAdapter,
  type AccessDiff,
  type AccessDiffItem,
  type ActualAccessRecord,
  type AdapterCapabilities,
  type AdapterContext,
  type AdapterHealthCheckResult,
  type AdapterId,
  type AdapterMode,
  type AdapterRole,
  type DesiredEntitlement,
  type IdentityKey,
  type ProvisioningResult,
  type RuleMetadataListKey,
  type SecretRequirement,
} from "../../types"

export interface ManualTaskAdapterConfig {
  id: AdapterId
  displayName: string
  ownerRole: string
  identityKey?: IdentityKey
  /** Roles rules may assign. Manual platforms accept free text, so this is the rulebook's list. */
  roles?: readonly AdapterRole[]
  ruleMetadataLists?: readonly RuleMetadataListKey[]
  protectedIdentifiers?: readonly string[]
  protectedRoles?: readonly string[]
  runbookUrl?: string
  requiredSecrets?: readonly SecretRequirement[]
  bulkRevokeApprovalThreshold?: number
  requiresApproval?: (item: AccessDiffItem) => boolean
  listAccessFn?: (ctx: AdapterContext) => Promise<ActualAccessRecord[]>
}

function buildManualInstructions(
  verb: "grant" | "revoke",
  item: AccessDiffItem,
  config: ManualTaskAdapterConfig,
): string {
  const roleDetail =
    verb === "grant"
      ? item.desiredRole
        ? ` role "${item.desiredRole}"`
        : ""
      : item.currentRole
        ? ` role "${item.currentRole}"`
        : ""
  const actionSummary =
    verb === "grant"
      ? `Manually grant${roleDetail} in ${config.displayName} for ${item.identifier}`
      : `Manually revoke${roleDetail} in ${config.displayName} for ${item.identifier}`
  const ownerNote = `Assign to ${config.ownerRole}.`
  const runbookNote = config.runbookUrl ? ` Runbook: ${config.runbookUrl}` : ""

  return `${actionSummary}. ${ownerNote}${runbookNote}`
}

export function createManualTaskAdapter(
  config: ManualTaskAdapterConfig,
): AccessAdapter {
  if (!isValidAdapterId(config.id)) {
    throw new Error(
      `Invalid manual-task adapter id "${config.id}": must match ${ADAPTER_ID_PATTERN.source}`,
    )
  }
  if (!config.displayName.trim()) {
    throw new Error("Manual-task adapter displayName must be non-empty")
  }
  if (!config.ownerRole.trim()) {
    throw new Error("Manual-task adapter ownerRole must be non-empty")
  }

  const hasListFn = typeof config.listAccessFn === "function"
  const mode: AdapterMode = hasListFn ? "hybrid" : "manual"
  const identityKey: IdentityKey = config.identityKey ?? "email"
  const requiredSecrets: readonly SecretRequirement[] = config.requiredSecrets
    ? [...config.requiredSecrets]
    : []
  const capabilities: AdapterCapabilities = {
    canList: hasListFn,
    canGrant: false,
    canRevoke: false,
    canUpdateRole: false,
    supportsDryRun: true,
  }

  const listAccess = async (
    ctx: AdapterContext,
  ): Promise<ActualAccessRecord[]> => {
    if (!config.listAccessFn) {
      return []
    }
    return config.listAccessFn(ctx)
  }

  const dryRunDiff = async (
    desired: DesiredEntitlement[],
    ctx: AdapterContext,
  ): Promise<AccessDiff> => {
    const actual = await listAccess(ctx)
    return computeAccessDiff({
      adapterId: config.id,
      identityKey,
      desired,
      actual,
      protectedIdentifiers: config.protectedIdentifiers,
      protectedRoles: config.protectedRoles,
      manualOnly: true,
      bulkRevokeApprovalThreshold: config.bulkRevokeApprovalThreshold,
      requiresApproval: config.requiresApproval,
    })
  }

  const queueItems = async (
    verb: "grant" | "revoke",
    items: AccessDiffItem[],
    ctx: AdapterContext,
  ): Promise<ProvisioningResult[]> => {
    return items.map((item) => {
      const details = buildManualInstructions(verb, item, config)
      ctx.logger?.info("Queued manual access provisioning task", {
        adapterId: config.id,
        verb,
        identifier: item.identifier,
        ownerRole: config.ownerRole,
      })
      return {
        adapterId: config.id,
        action: item.action,
        identifier: item.identifier,
        outcome: "queued_manual",
        details,
      }
    })
  }

  const grantAccess = async (
    items: AccessDiffItem[],
    ctx: AdapterContext,
  ): Promise<ProvisioningResult[]> => {
    return queueItems("grant", items, ctx)
  }

  const revokeAccess = async (
    items: AccessDiffItem[],
    ctx: AdapterContext,
  ): Promise<ProvisioningResult[]> => {
    return queueItems("revoke", items, ctx)
  }

  const healthCheck = async (): Promise<AdapterHealthCheckResult> => {
    return {
      ok: true,
      details: hasListFn
        ? `Hybrid manual-task adapter for ${config.displayName} (owner: ${config.ownerRole})`
        : `Manual-task adapter for ${config.displayName} (owner: ${config.ownerRole})`,
    }
  }

  return {
    id: config.id,
    displayName: config.displayName,
    mode,
    identityKey,
    requiredSecrets,
    capabilities,
    roles: config.roles ? [...config.roles] : [],
    ruleMetadataLists: config.ruleMetadataLists
      ? [...config.ruleMetadataLists]
      : [],
    listAccess,
    dryRunDiff,
    grantAccess,
    revokeAccess,
    healthCheck,
  }
}

export const manualTaskAdapter: AccessAdapter = createManualTaskAdapter({
  id: "manual-task",
  displayName: "Manual Task Checklist",
  ownerRole: "Head of IT",
})
