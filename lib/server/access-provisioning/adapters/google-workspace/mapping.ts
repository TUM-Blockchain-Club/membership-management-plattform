import 'server-only'
import { normalizeIdentifier } from "../../diff"
import type {
AccessDiffItem,ActualAccessStatus,DesiredEntitlement
} from "../../types"
import {
GoogleWorkspaceApiError
} from "./client"
import type {
GoogleGroupMemberRole
} from "./client"

export const GROUP_MEMBERSHIP_SEPARATOR = "|"

export const ROLE_PRIORITY: Record<GoogleGroupMemberRole, number> = {
  MEMBER: 1,
  MANAGER: 2,
  OWNER: 3,
}

export interface ParsedGroupMembershipId {
  memberEmail: string
  groupEmail: string
}

export function formatGroupMembershipId(
  memberEmail: string,
  groupEmail: string,
): string {
  const normalizedMember = normalizeIdentifier(memberEmail)
  const normalizedGroup = normalizeIdentifier(groupEmail)
  if (!normalizedMember || !normalizedGroup) {
    throw new Error(
      "Both memberEmail and groupEmail must be non-empty to format a Google Group membership identifier.",
    )
  }
  return `${normalizedMember}${GROUP_MEMBERSHIP_SEPARATOR}${normalizedGroup}`
}

export function parseGroupMembershipId(
  identifier: string,
): ParsedGroupMembershipId | null {
  if (typeof identifier !== "string") {
    return null
  }
  const separatorIndex = identifier.indexOf(GROUP_MEMBERSHIP_SEPARATOR)
  if (separatorIndex <= 0) {
    return null
  }
  // Ensure there is only a single separator.
  if (
    identifier.indexOf(GROUP_MEMBERSHIP_SEPARATOR, separatorIndex + 1) !== -1
  ) {
    return null
  }

  const memberEmail = normalizeIdentifier(identifier.slice(0, separatorIndex))
  const groupEmail = normalizeIdentifier(identifier.slice(separatorIndex + 1))
  if (!memberEmail || !groupEmail) {
    return null
  }
  return { memberEmail, groupEmail }
}

/** The Google Workspace admin role a rule can ask for. Group memberships stay MEMBER. */
export const GOOGLE_WORKSPACE_SUPER_ADMIN_ROLE = "SUPER_ADMIN"

/**
 * The account should be suspended (meant for the Left and Kicked out rows). The member joins
 * no group, and an existing, active account is suspended after a manager approves it. An
 * account is never created for it, and a suspended account is never reactivated automatically.
 */
export const GOOGLE_WORKSPACE_SUSPENDED_ROLE = "SUSPENDED"
/** Shown as the current state of a member the rules give an account they do not have. */
export const GOOGLE_WORKSPACE_NO_ACCOUNT_ROLE = "NO_ACCOUNT"

export const isSuperAdminRole = (role?: string | null) =>
  typeof role === "string" && role.trim().toUpperCase() === GOOGLE_WORKSPACE_SUPER_ADMIN_ROLE

export const isSuspendedRole = (role?: string | null) =>
  typeof role === "string" && role.trim().toUpperCase() === GOOGLE_WORKSPACE_SUSPENDED_ROLE

/** A planned account suspension: its identifier is the account, not "<member>|<group>". */
export const isSuspendItem = (item: AccessDiffItem) =>
  item.metadata?.accountAction === "suspend" ||
  (isSuspendedRole(item.desiredRole) && parseGroupMembershipId(item.identifier) === null)

export function normalizeGoogleGroupRole(
  role?: string | null,
): GoogleGroupMemberRole {
  const normalized =
    typeof role === "string" ? role.trim().toUpperCase() : ""
  if (normalized === "OWNER") {
    return "OWNER"
  }
  if (
    normalized === "MANAGER" ||
    normalized === "ADMIN" ||
    normalized === "ADVISOR_MANAGER"
  ) {
    return "MANAGER"
  }
  return "MEMBER"
}

export function normalizeGoogleMemberStatus(
  status?: string | null,
): ActualAccessStatus {
  const normalized =
    typeof status === "string" ? status.trim().toUpperCase() : ""
  if (normalized === "SUSPENDED" || normalized === "ARCHIVED") {
    return "inactive"
  }
  return "active"
}

export function dedupeEmails(emails: readonly string[]): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const email of emails) {
    const normalized = normalizeIdentifier(email)
    if (normalized && !seen.has(normalized)) {
      seen.add(normalized)
      result.push(normalized)
    }
  }
  return result
}

export function extractDesiredGroupsForEntry(
  entry: DesiredEntitlement,
  allMembersGroupEmail: string,
): string[] {
  const metadata = entry.metadata
  if (metadata && Array.isArray(metadata.groups)) {
    const groups = dedupeEmails(
      metadata.groups.filter((g): g is string => typeof g === "string"),
    )
    if (groups.length > 0) {
      return groups
    }
  }

  if (metadata && typeof metadata.group === "string" && metadata.group.trim()) {
    return [normalizeIdentifier(metadata.group)]
  }

  if (
    metadata &&
    typeof metadata.groupEmail === "string" &&
    metadata.groupEmail.trim()
  ) {
    return [normalizeIdentifier(metadata.groupEmail)]
  }

  return [allMembersGroupEmail]
}

export function resolveRoleForGroup(
  entry: DesiredEntitlement,
  groupEmail: string,
): GoogleGroupMemberRole {
  const groupRoles = entry.metadata?.groupRoles
  if (groupRoles && typeof groupRoles === "object" && !Array.isArray(groupRoles)) {
    const roleMap = groupRoles as Record<string, unknown>
    for (const [key, value] of Object.entries(roleMap)) {
      if (
        normalizeIdentifier(key) === groupEmail &&
        typeof value === "string" &&
        value.trim()
      ) {
        return normalizeGoogleGroupRole(value)
      }
    }
  }
  return normalizeGoogleGroupRole(entry.targetRole)
}

export function expandDesiredEntitlements(
  desired: readonly DesiredEntitlement[],
  allMembersGroupEmail: string,
  preserveUserAccounts: boolean,
): DesiredEntitlement[] {
  const byCompositeId = new Map<string, DesiredEntitlement>()
  const unmappedPassthrough: DesiredEntitlement[] = []

  const upsert = (
    compositeId: string,
    candidate: DesiredEntitlement,
    role: GoogleGroupMemberRole,
  ) => {
    const existing = byCompositeId.get(compositeId)
    if (!existing) {
      byCompositeId.set(compositeId, candidate)
      return
    }
    const existingRole = normalizeGoogleGroupRole(existing.targetRole)
    if (ROLE_PRIORITY[role] > ROLE_PRIORITY[existingRole]) {
      byCompositeId.set(compositeId, candidate)
    }
  }

  for (const entry of desired) {
    const rawEmail = typeof entry.email === "string" ? entry.email.trim() : ""
    if (!rawEmail) {
      unmappedPassthrough.push(entry)
      continue
    }

    const alreadyComposite = parseGroupMembershipId(rawEmail)
    if (alreadyComposite) {
      const compositeId = formatGroupMembershipId(
        alreadyComposite.memberEmail,
        alreadyComposite.groupEmail,
      )
      const role = normalizeGoogleGroupRole(entry.targetRole)
      upsert(
        compositeId,
        {
          ...entry,
          email: compositeId,
          targetRole: role,
          metadata: {
            ...(entry.metadata ?? {}),
            memberEmail: alreadyComposite.memberEmail,
            groupEmail: alreadyComposite.groupEmail,
            preserveUserAccounts,
          },
        },
        role,
      )
      continue
    }

    const memberEmail = normalizeIdentifier(rawEmail)
    const targetGroups = extractDesiredGroupsForEntry(
      entry,
      allMembersGroupEmail,
    )
    for (const groupEmail of targetGroups) {
      const compositeId = formatGroupMembershipId(memberEmail, groupEmail)
      const role = resolveRoleForGroup(entry, groupEmail)
      upsert(
        compositeId,
        {
          ...entry,
          email: compositeId,
          targetRole: role,
          metadata: {
            ...(entry.metadata ?? {}),
            memberEmail,
            groupEmail,
            preserveUserAccounts,
          },
        },
        role,
      )
    }
  }

  return [...unmappedPassthrough, ...byCompositeId.values()]
}

export function expandProtectedIdentifiers(
  baseProtectedIdentifiers: readonly string[],
  knownGroups: readonly string[],
): string[] {
  const expanded = new Set<string>()
  const normalizedGroups = dedupeEmails(knownGroups)

  for (const rawId of baseProtectedIdentifiers) {
    const normalized = normalizeIdentifier(rawId)
    if (!normalized) {
      continue
    }
    expanded.add(normalized)

    // If the protected identifier is a bare member email (e.g. `it@tum-blockchain.com`),
    // expand it across all known groups so composite `<email>|<groupEmail>` records are protected.
    if (!parseGroupMembershipId(normalized)) {
      for (const groupEmail of normalizedGroups) {
        expanded.add(formatGroupMembershipId(normalized, groupEmail))
      }
    }
  }

  return [...expanded]
}

export function resolveItemMembershipTarget(
  item: AccessDiffItem,
): ParsedGroupMembershipId | null {
  const fromIdentifier = parseGroupMembershipId(item.identifier)
  if (fromIdentifier) {
    return fromIdentifier
  }

  const metaMember =
    typeof item.metadata?.memberEmail === "string"
      ? normalizeIdentifier(item.metadata.memberEmail)
      : ""
  const metaGroup =
    typeof item.metadata?.groupEmail === "string"
      ? normalizeIdentifier(item.metadata.groupEmail)
      : ""
  if (metaMember && metaGroup) {
    return { memberEmail: metaMember, groupEmail: metaGroup }
  }

  return null
}

export function isAlreadyExistsError(err: unknown): boolean {
  if (!(err instanceof GoogleWorkspaceApiError)) {
    return false
  }
  if (err.status === 409) {
    return true
  }
  return (
    err.reason?.toLowerCase() === "duplicate" ||
    /member already exists/i.test(err.message)
  )
}

export function isNotFoundError(err: unknown): boolean {
  if (!(err instanceof GoogleWorkspaceApiError)) {
    return false
  }
  return err.status === 404 || err.reason?.toLowerCase() === "notfound"
}
