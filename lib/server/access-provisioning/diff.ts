import 'server-only'

import type {
  AccessDiff,
  AccessDiffItem,
  ActualAccessRecord,
  AdapterId,
  DesiredEntitlement,
  IdentityKey,
  UnmappedIdentity,
} from "./types"

export const DEFAULT_BULK_REVOKE_APPROVAL_THRESHOLD = 5

export interface ComputeAccessDiffOptions {
  adapterId: AdapterId
  identityKey: IdentityKey
  desired: readonly DesiredEntitlement[]
  actual: readonly ActualAccessRecord[]
  protectedIdentifiers?: readonly string[]
  protectedRoles?: readonly string[]
  manualOnly?: boolean
  requiresApproval?: (item: AccessDiffItem) => boolean
  bulkRevokeApprovalThreshold?: number
  now?: () => Date
}

export function normalizeIdentifier(value: string): string {
  return value.trim().toLowerCase()
}

function extractDesiredIdentifier(
  entry: DesiredEntitlement,
  identityKey: IdentityKey,
): string {
  const raw = identityKey === "email" ? entry.email : entry.externalHandle
  return typeof raw === "string" ? normalizeIdentifier(raw) : ""
}

function extractActualIdentifier(
  record: ActualAccessRecord,
  identityKey: IdentityKey,
): string {
  const raw = identityKey === "email" ? record.email : record.externalHandle
  if (typeof raw === "string") {
    const normalized = normalizeIdentifier(raw)
    if (normalized) {
      return normalized
    }
  }
  return typeof record.externalId === "string"
    ? normalizeIdentifier(record.externalId)
    : ""
}

function applyApprovalFlag(
  item: AccessDiffItem,
  predicate?: (item: AccessDiffItem) => boolean,
  forceApproval = false,
): AccessDiffItem {
  const needsApproval = Boolean(
    forceApproval || item.requiresApproval || predicate?.(item),
  )
  if (needsApproval) {
    return { ...item, requiresApproval: true }
  }
  return item
}

function toManualTask(
  item: AccessDiffItem,
  predicate?: (item: AccessDiffItem) => boolean,
): AccessDiffItem {
  const converted: AccessDiffItem = {
    ...item,
    action: "manual_task",
    metadata: {
      ...(item.metadata ?? {}),
      originalAction: item.action,
    },
  }
  return applyApprovalFlag(converted, predicate, Boolean(item.requiresApproval))
}

export function computeAccessDiff(
  options: ComputeAccessDiffOptions,
): AccessDiff {
  const {
    adapterId,
    identityKey,
    desired,
    actual,
    protectedIdentifiers = [],
    protectedRoles = [],
    manualOnly = false,
    requiresApproval,
    bulkRevokeApprovalThreshold = DEFAULT_BULK_REVOKE_APPROVAL_THRESHOLD,
    now = () => new Date(),
  } = options

  const protectedIdSet = new Set(
    protectedIdentifiers.map(normalizeIdentifier).filter(Boolean),
  )
  const protectedRoleSet = new Set(
    protectedRoles.map(normalizeIdentifier).filter(Boolean),
  )

  const desiredById = new Map<string, DesiredEntitlement>()
  const unmappedIdentities: UnmappedIdentity[] = []

  for (const entry of desired) {
    const identifier = extractDesiredIdentifier(entry, identityKey)
    if (!identifier) {
      unmappedIdentities.push({
        memberId: entry.memberId,
        email: entry.email,
        missingField: identityKey,
        reason: `Member ${entry.memberId} is missing required ${identityKey} identifier`,
      })
      continue
    }
    desiredById.set(identifier, entry)
  }

  const activeActualById = new Map<string, ActualAccessRecord>()
  for (const record of actual) {
    if (record.status === "inactive") {
      continue
    }
    const identifier = extractActualIdentifier(record, identityKey)
    if (!identifier) {
      continue
    }
    activeActualById.set(identifier, record)
  }

  const rawGrants: AccessDiffItem[] = []
  const rawUpdates: AccessDiffItem[] = []
  const rawRevokes: AccessDiffItem[] = []
  const protectedSkipped: string[] = []
  const protectedSkippedSet = new Set<string>()
  let unchangedCount = 0

  const isProtectedRecord = (
    identifier: string,
    record: ActualAccessRecord,
  ): boolean => {
    if (protectedIdSet.has(identifier)) {
      return true
    }
    if (
      typeof record.email === "string" &&
      protectedIdSet.has(normalizeIdentifier(record.email))
    ) {
      return true
    }
    if (
      typeof record.externalHandle === "string" &&
      protectedIdSet.has(normalizeIdentifier(record.externalHandle))
    ) {
      return true
    }
    if (protectedRoleSet.has(normalizeIdentifier(record.role))) {
      return true
    }
    return false
  }

  const markProtected = (identifier: string) => {
    if (!protectedSkippedSet.has(identifier)) {
      protectedSkippedSet.add(identifier)
      protectedSkipped.push(identifier)
    }
  }

  for (const [identifier, desiredEntry] of desiredById) {
    const actualRecord = activeActualById.get(identifier)
    if (!actualRecord) {
      const grantItem: AccessDiffItem = {
        action: "grant",
        memberId: desiredEntry.memberId,
        identifier,
        desiredRole: desiredEntry.targetRole,
        reason: `Grant ${desiredEntry.targetRole} access`,
        ...(desiredEntry.metadata ? { metadata: desiredEntry.metadata } : {}),
      }
      rawGrants.push(applyApprovalFlag(grantItem, requiresApproval))
      continue
    }

    const currentRoleNorm = normalizeIdentifier(actualRecord.role)
    const desiredRoleNorm = normalizeIdentifier(desiredEntry.targetRole)

    if (currentRoleNorm === desiredRoleNorm) {
      unchangedCount += 1
      continue
    }

    // A protected account keeps its role: demoting an owner is as hard to undo as
    // removing one, so it is listed as protected instead of planned as an update.
    if (isProtectedRecord(identifier, actualRecord)) {
      markProtected(identifier)
      continue
    }

    const updateItem: AccessDiffItem = {
      action: "update",
      memberId: desiredEntry.memberId,
      identifier,
      externalId: actualRecord.externalId,
      currentRole: actualRecord.role,
      desiredRole: desiredEntry.targetRole,
      reason: `Update role from ${actualRecord.role} to ${desiredEntry.targetRole}`,
      ...(desiredEntry.metadata ? { metadata: desiredEntry.metadata } : {}),
    }
    rawUpdates.push(applyApprovalFlag(updateItem, requiresApproval))
  }

  for (const [identifier, actualRecord] of activeActualById) {
    if (desiredById.has(identifier)) {
      continue
    }

    if (isProtectedRecord(identifier, actualRecord)) {
      markProtected(identifier)
      continue
    }

    rawRevokes.push({
      action: "revoke",
      identifier,
      externalId: actualRecord.externalId,
      currentRole: actualRecord.role,
      reason: `Revoke ${actualRecord.role} access (no longer entitled)`,
    })
  }

  const exceedsBulkRevokeThreshold =
    rawRevokes.length > bulkRevokeApprovalThreshold
  const finalRevokes = rawRevokes.map((item) =>
    applyApprovalFlag(item, requiresApproval, exceedsBulkRevokeThreshold),
  )

  if (manualOnly) {
    const manualTasks = [
      ...rawGrants.map((item) => toManualTask(item, requiresApproval)),
      ...rawUpdates.map((item) => toManualTask(item, requiresApproval)),
      ...finalRevokes.map((item) => toManualTask(item, requiresApproval)),
    ]

    return {
      adapterId,
      generatedAt: now().toISOString(),
      toGrant: [],
      toRevoke: [],
      toUpdate: [],
      manualTasks,
      unchangedCount,
      unmappedIdentities,
      protectedSkipped,
    }
  }

  return {
    adapterId,
    generatedAt: now().toISOString(),
    toGrant: rawGrants,
    toRevoke: finalRevokes,
    toUpdate: rawUpdates,
    manualTasks: [],
    unchangedCount,
    unmappedIdentities,
    protectedSkipped,
  }
}
