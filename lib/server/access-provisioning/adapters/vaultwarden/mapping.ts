import 'server-only'
import { normalizeIdentifier } from "../../diff"
import type {
AccessDiffItem,
ActualAccessRecord,
ActualAccessStatus
} from "../../types"
import { VaultwardenMemberRole,VaultwardenCollectionRole,VaultwardenCollectionAssignment,VaultwardenPublicMember } from './types'


export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

/**
 * Maps Bitwarden/Vaultwarden OrganizationUserType integer to canonical role string.
 * Bitwarden spec: 0 = Owner, 1 = Admin, 2 = User, 3 = Manager, 4 = Custom.
 */
export function mapVaultwardenMemberTypeToRole(
  type: unknown,
): VaultwardenMemberRole {
  if (typeof type === "number") {
    switch (type) {
      case 0:
        return "owner"
      case 1:
        return "admin"
      case 2:
        return "user"
      case 3:
        return "manager"
      case 4:
        return "custom"
      default:
        return "user"
    }
  }

  if (typeof type === "string") {
    const normalized = normalizeIdentifier(type)
    if (normalized === "0" || normalized === "owner") {
      return "owner"
    }
    if (normalized === "1" || normalized === "admin") {
      return "admin"
    }
    if (normalized === "3" || normalized === "manager") {
      return "manager"
    }
    if (normalized === "4" || normalized === "custom") {
      return "custom"
    }
  }

  return "user"
}

/**
 * Maps canonical role string to Bitwarden/Vaultwarden OrganizationUserType integer.
 */
export function mapVaultwardenRoleToMemberType(
  role?: string,
  fallback: number = 2,
): number {
  if (!role) {
    return fallback
  }
  const normalized = normalizeIdentifier(role)
  switch (normalized) {
    case "owner":
    case "0":
      return 0
    case "admin":
    case "administrator":
    case "1":
      return 1
    case "user":
    case "member":
    case "read_only":
    case "readonly":
    case "2":
      return 2
    case "manager":
    case "manage":
    case "3":
      return 3
    case "custom":
    case "4":
      return 4
    default:
      return fallback
  }
}

/**
 * Maps Bitwarden/Vaultwarden OrganizationUserStatusType integer to ActualAccessStatus.
 * Bitwarden spec: -1 = Revoked, 0 = Invited, 1 = Accepted (pending confirmation), 2 = Confirmed.
 */
export function mapVaultwardenMemberStatus(
  status: unknown,
): ActualAccessStatus {
  if (typeof status === "number") {
    if (status < 0) {
      return "inactive"
    }
    if (status === 0 || status === 1) {
      return "pending_invite"
    }
    return "active"
  }

  if (typeof status === "string") {
    const normalized = normalizeIdentifier(status)
    if (
      normalized === "-1" ||
      normalized === "revoked" ||
      normalized === "inactive"
    ) {
      return "inactive"
    }
    if (
      normalized === "0" ||
      normalized === "1" ||
      normalized === "invited" ||
      normalized === "accepted" ||
      normalized === "pending" ||
      normalized === "pending_invite"
    ) {
      return "pending_invite"
    }
  }

  return "active"
}

export function normalizeCollectionAssignment(
  entry: unknown,
): VaultwardenCollectionAssignment | null {
  if (typeof entry === "string") {
    const id = entry.trim()
    if (!id) {
      return null
    }
    return {
      id,
      readOnly: false,
      hidePasswords: false,
      manage: false,
    }
  }

  if (!isRecord(entry) || typeof entry.id !== "string") {
    return null
  }

  const id = entry.id.trim()
  if (!id) {
    return null
  }

  return {
    id,
    readOnly: Boolean(entry.readOnly),
    hidePasswords: Boolean(entry.hidePasswords),
    manage: Boolean(entry.manage),
  }
}

export function normalizeCollections(
  rawCollections: unknown,
): VaultwardenCollectionAssignment[] {
  if (!Array.isArray(rawCollections)) {
    return []
  }

  const byId = new Map<string, VaultwardenCollectionAssignment>()
  for (const entry of rawCollections) {
    const normalized = normalizeCollectionAssignment(entry)
    if (normalized) {
      byId.set(normalized.id, normalized)
    }
  }
  return Array.from(byId.values())
}

export function extractRequestedCollections(
  metadata?: Record<string, unknown>,
): VaultwardenCollectionAssignment[] {
  if (!metadata) {
    return []
  }

  const combined: VaultwardenCollectionAssignment[] = []
  if (Array.isArray(metadata.collections)) {
    combined.push(...normalizeCollections(metadata.collections))
  }
  if (Array.isArray(metadata.collectionIds)) {
    combined.push(...normalizeCollections(metadata.collectionIds))
  }

  return normalizeCollections(combined)
}

export function mergeCollections(
  existing: readonly VaultwardenCollectionAssignment[],
  additions: readonly VaultwardenCollectionAssignment[],
): VaultwardenCollectionAssignment[] {
  const byId = new Map<string, VaultwardenCollectionAssignment>()
  for (const col of existing) {
    byId.set(col.id, { ...col })
  }
  for (const col of additions) {
    byId.set(col.id, { ...col })
  }
  return Array.from(byId.values())
}

export function resolveCollectionAssignmentForItem(
  collectionId: string,
  item: AccessDiffItem,
  defaults: {
    readOnly?: boolean
    hidePasswords?: boolean
    manage?: boolean
  },
): VaultwardenCollectionAssignment {
  const desiredNorm = item.desiredRole
    ? normalizeIdentifier(item.desiredRole)
    : ""

  let readOnly = defaults.readOnly ?? false
  let hidePasswords = defaults.hidePasswords ?? false
  let manage = defaults.manage ?? false

  if (
    desiredNorm === "read_only" ||
    desiredNorm === "readonly" ||
    desiredNorm === "viewer"
  ) {
    readOnly = true
    manage = false
  } else if (desiredNorm === "manage" || desiredNorm === "manager") {
    readOnly = false
    manage = true
  } else if (
    desiredNorm === "member" ||
    desiredNorm === "user" ||
    desiredNorm === "vaultwarden_collection_member"
  ) {
    readOnly = defaults.readOnly ?? false
    manage = defaults.manage ?? false
  }

  if (item.metadata) {
    if (typeof item.metadata.readOnly === "boolean") {
      readOnly = item.metadata.readOnly
    }
    if (typeof item.metadata.hidePasswords === "boolean") {
      hidePasswords = item.metadata.hidePasswords
    }
    if (typeof item.metadata.manage === "boolean") {
      manage = item.metadata.manage
    }
  }

  return {
    id: collectionId,
    readOnly,
    hidePasswords,
    manage,
  }
}

export const BITWARDEN_CIPHER_STRING_PATTERN =
  /^[0-8]\.[A-Za-z0-9+/=]+\|[A-Za-z0-9+/=]+(?:\|[A-Za-z0-9+/=]+)?$/

export function isBitwardenCipherString(value: string): boolean {
  return BITWARDEN_CIPHER_STRING_PATTERN.test(value.trim())
}

export function normalizeCollectionDesiredRole(role: string): string {
  const normalized = normalizeIdentifier(role)
  if (
    normalized === "vaultwarden_collection_member" ||
    normalized === "user" ||
    normalized === "member"
  ) {
    return "member"
  }
  if (
    normalized === "readonly" ||
    normalized === "read_only" ||
    normalized === "viewer"
  ) {
    return "read_only"
  }
  if (normalized === "manager" || normalized === "manage") {
    return "manage"
  }
  return role
}

export function deriveCollectionMemberRole(
  member: VaultwardenPublicMember,
  explicitEntry?: VaultwardenCollectionAssignment,
): VaultwardenCollectionRole {
  if (explicitEntry) {
    if (explicitEntry.manage) {
      return "manage"
    }
    if (explicitEntry.readOnly) {
      return "read_only"
    }
    return "member"
  }

  if (mapVaultwardenMemberTypeToRole(member.type) === "owner") {
    return "owner"
  }
  return "member"
}

export function resolveMemberAccessAll(member: VaultwardenPublicMember): boolean {
  if (typeof member.accessAll === "boolean") {
    return member.accessAll
  }
  const role = mapVaultwardenMemberTypeToRole(member.type)
  if (role === "owner" || role === "admin") {
    return true
  }
  if (role === "custom" && isRecord(member.permissions)) {
    return (
      member.permissions.editAnyCollection === true &&
      member.permissions.deleteAnyCollection === true &&
      member.permissions.createNewCollections === true
    )
  }
  return false
}

export function buildNativeCustomPermissions(
  type: number,
  accessAll: boolean,
): Record<string, boolean> {
  if (type === 4 && accessAll) {
    return {
      editAnyCollection: true,
      deleteAnyCollection: true,
      createNewCollections: true,
    }
  }
  return {}
}

export function mapRawMemberToActualRecord(
  member: VaultwardenPublicMember,
): ActualAccessRecord | null {
  const id = typeof member.id === "string" ? member.id.trim() : ""
  const email =
    typeof member.email === "string" && member.email.trim()
      ? member.email.trim()
      : undefined
  const externalId = id || email || ""
  if (!externalId) {
    return null
  }

  const normalizedCollections = normalizeCollections(member.collections)

  return {
    externalId,
    ...(email ? { email } : {}),
    role: mapVaultwardenMemberTypeToRole(member.type),
    status: mapVaultwardenMemberStatus(member.status),
    raw: {
      ...member,
      collections: normalizedCollections,
    },
  }
}

export function buildMemberLookupIndex(members: readonly VaultwardenPublicMember[]): {
  byId: Map<string, VaultwardenPublicMember>
  byEmail: Map<string, VaultwardenPublicMember>
} {
  const byId = new Map<string, VaultwardenPublicMember>()
  const byEmail = new Map<string, VaultwardenPublicMember>()
  for (const member of members) {
    if (typeof member.id === "string" && member.id.trim()) {
      byId.set(member.id.trim(), member)
    }
    if (typeof member.email === "string" && member.email.trim()) {
      byEmail.set(normalizeIdentifier(member.email), member)
    }
  }
  return { byId, byEmail }
}

export function resolveMemberFromIndex(
  index: {
    byId: Map<string, VaultwardenPublicMember>
    byEmail: Map<string, VaultwardenPublicMember>
  },
  item: AccessDiffItem,
): VaultwardenPublicMember | undefined {
  if (item.externalId && item.externalId.trim()) {
    const byId = index.byId.get(item.externalId.trim())
    if (byId) {
      return byId
    }
  }
  const normalizedId = normalizeIdentifier(item.identifier)
  if (normalizedId) {
    return index.byEmail.get(normalizedId)
  }
  return undefined
}

export function createProtectionChecker(
  protectedIdentifiers: readonly string[],
  protectedRoles: readonly string[],
): (
  identifier: string,
  role?: string,
  member?: VaultwardenPublicMember,
) => boolean {
  const idSet = new Set(
    protectedIdentifiers.map(normalizeIdentifier).filter(Boolean),
  )
  const roleSet = new Set(
    protectedRoles.map(normalizeIdentifier).filter(Boolean),
  )

  return (identifier, role, member) => {
    if (idSet.has(normalizeIdentifier(identifier))) {
      return true
    }
    if (role && roleSet.has(normalizeIdentifier(role))) {
      return true
    }
    if (member) {
      if (
        typeof member.email === "string" &&
        idSet.has(normalizeIdentifier(member.email))
      ) {
        return true
      }
      const orgRole = mapVaultwardenMemberTypeToRole(member.type)
      if (roleSet.has(normalizeIdentifier(orgRole))) {
        return true
      }
    }
    return false
  }
}
