import 'server-only'


import { computeAccessDiff,normalizeIdentifier } from "../../diff"
import type {
AdapterRole,
AccessAdapter,
AccessDiff,
AccessDiffItem,
ActualAccessRecord,AdapterCapabilities,
AdapterContext,
AdapterHealthCheckResult,
DesiredEntitlement,
ProvisioningResult,
SecretRequirement
} from "../../types"
import { VaultwardenFetchLike,VaultwardenMemberRole,VaultwardenPublicMember,VaultwardenPublicCollection } from './types'
import { mapVaultwardenMemberTypeToRole,mapVaultwardenRoleToMemberType,mapVaultwardenMemberStatus,normalizeCollections,extractRequestedCollections,mergeCollections,resolveCollectionAssignmentForItem,isBitwardenCipherString,normalizeCollectionDesiredRole,deriveCollectionMemberRole,resolveMemberAccessAll,mapRawMemberToActualRecord,buildMemberLookupIndex,resolveMemberFromIndex,createProtectionChecker } from './mapping'
import { VAULTWARDEN_SECRET_NAMES,VAULTWARDEN_ENV_VARS,VaultwardenApiClient,VaultwardenApiError,formatErrorDetails,resolveVaultwardenCredentials,createVaultwardenApiClient } from './client'

const VAULTWARDEN_ADAPTER_ID = "vaultwarden"
const VAULTWARDEN_DISPLAY_NAME = "Vaultwarden (Role-Scoped Collections)"

export const VAULTWARDEN_REQUIRED_SECRETS: readonly SecretRequirement[] = [
  {
    name: VAULTWARDEN_SECRET_NAMES.baseUrl,
    description:
      "Base URL of the Vaultwarden/Bitwarden server (e.g. https://password.tum-blockchain.com)",
    envVar: VAULTWARDEN_ENV_VARS.baseUrl,
    required: true,
  },
  {
    name: VAULTWARDEN_SECRET_NAMES.clientId,
    description:
      "Vaultwarden Personal API Key client_id (user.<user-uuid>, recommended for upstream dani-garcia/vaultwarden) or Bitwarden Organization API client_id (organization.<org-uuid>)",
    envVar: VAULTWARDEN_ENV_VARS.clientId,
    required: true,
  },
  {
    name: VAULTWARDEN_SECRET_NAMES.clientSecret,
    description: "Vaultwarden Personal API Key or Organization API client_secret",
    envVar: VAULTWARDEN_ENV_VARS.clientSecret,
    required: true,
  },
  {
    name: VAULTWARDEN_SECRET_NAMES.organizationId,
    description:
      "Optional Vaultwarden Organization UUID (auto-discovered from /api/accounts/profile when using a user.<uuid> Personal API Key in a single-organization instance)",
    envVar: VAULTWARDEN_ENV_VARS.organizationId,
    required: false,
  },
] as const

const VAULTWARDEN_DEFAULT_PROTECTED_IDENTIFIERS = [
  "it@tum-blockchain.com",
] as const

const VAULTWARDEN_DEFAULT_PROTECTED_ROLES = ["owner"] as const

const VAULTWARDEN_APPROVAL_ROLES = new Set(["owner", "admin"])

export interface VaultwardenAdapterOptions {
  fetchFn?: VaultwardenFetchLike
  protectedIdentifiers?: readonly string[]
  protectedRoles?: readonly string[]
  bulkRevokeApprovalThreshold?: number
  defaultMemberRole?: VaultwardenMemberRole
  now?: () => Date
}

interface VaultwardenCollectionHelperOptions {
  fetchFn?: VaultwardenFetchLike
  now?: () => Date
  includeAccessAllMembers?: boolean
}

interface VaultwardenGrantCollectionOptions {
  fetchFn?: VaultwardenFetchLike
  adapterId?: string
  protectedIdentifiers?: readonly string[]
  protectedRoles?: readonly string[]
  readOnly?: boolean
  hidePasswords?: boolean
  manage?: boolean
  defaultMemberRole?: VaultwardenMemberRole
  now?: () => Date
}

interface VaultwardenRevokeCollectionOptions {
  fetchFn?: VaultwardenFetchLike
  adapterId?: string
  protectedIdentifiers?: readonly string[]
  protectedRoles?: readonly string[]
  now?: () => Date
}

// Organization member types from mapVaultwardenRoleToMemberType. Owner is protected and custom needs per-permission setup, so rules cannot assign either.
const VAULTWARDEN_ROLES: readonly AdapterRole[] = [
  { id: "user", label: "User", privileged: false },
  { id: "manager", label: "Manager", privileged: true },
  { id: "admin", label: "Admin", privileged: true },
]

// Collection access levels from normalizeCollectionDesiredRole.
const VAULTWARDEN_COLLECTION_ROLES: readonly AdapterRole[] = [
  { id: "member", label: "Can use", privileged: false },
  { id: "read_only", label: "View only", privileged: false },
  { id: "manage", label: "Can manage", privileged: true },
]

export interface VaultwardenCollectionAdapterConfig {
  id: string
  displayName: string
  collectionIdSecretName: string
  collectionIdEnvVar?: string
  collectionIdDescription?: string
  /** Roles rules may assign. Defaults to VAULTWARDEN_COLLECTION_ROLES. */
  roles?: readonly AdapterRole[]
  extraSecrets?: readonly SecretRequirement[]
  fetchFn?: VaultwardenFetchLike
  protectedIdentifiers?: readonly string[]
  protectedRoles?: readonly string[]
  bulkRevokeApprovalThreshold?: number
  readOnly?: boolean
  hidePasswords?: boolean
  manage?: boolean
  includeAccessAllMembers?: boolean
  now?: () => Date
  requiresApproval?: (item: AccessDiffItem) => boolean
  extraHealthCheck?: (
    ctx: AdapterContext,
    collectionId: string,
  ) => Promise<AdapterHealthCheckResult | null>
}

const VAULTWARDEN_CAPABILITIES: AdapterCapabilities = {
  canList: true,
  canGrant: true,
  canRevoke: true,
  canUpdateRole: true,
  supportsDryRun: true,
}

async function listCollectionsWithClient(
  client: VaultwardenApiClient,
  ctx: AdapterContext,
): Promise<VaultwardenPublicCollection[]> {
  return client.listCollections(ctx)
}

async function listCollectionMembersWithClient(
  client: VaultwardenApiClient,
  collectionId: string,
  ctx: AdapterContext,
  options: { includeAccessAllMembers?: boolean } = {},
): Promise<ActualAccessRecord[]> {
  const normalizedCollectionId = collectionId.trim()
  if (!normalizedCollectionId) {
    throw new Error("Vaultwarden collectionId must be non-empty.")
  }

  const includeAccessAll = options.includeAccessAllMembers ?? true
  const members = await client.listRawMembers(ctx)
  const records: ActualAccessRecord[] = []

  for (const member of members) {
    const normalizedCollections = normalizeCollections(member.collections)
    const explicitEntry = normalizedCollections.find(
      (col) => col.id === normalizedCollectionId,
    )
    const hasAccessViaAccessAll =
      !explicitEntry && includeAccessAll && resolveMemberAccessAll(member)

    if (!explicitEntry && !hasAccessViaAccessAll) {
      continue
    }

    const id = typeof member.id === "string" ? member.id.trim() : ""
    const email =
      typeof member.email === "string" && member.email.trim()
        ? member.email.trim()
        : undefined
    const externalId = id || email || ""
    if (!externalId) {
      continue
    }

    records.push({
      externalId,
      ...(email ? { email } : {}),
      role: deriveCollectionMemberRole(member, explicitEntry),
      status: mapVaultwardenMemberStatus(member.status),
      raw: {
        ...member,
        collections: normalizedCollections,
        collectionId: normalizedCollectionId,
        collectionPermission: explicitEntry ?? null,
        viaAccessAll: hasAccessViaAccessAll,
      },
    })
  }

  return records
}

async function grantCollectionAccessWithClient(
  client: VaultwardenApiClient,
  collectionId: string,
  items: AccessDiffItem[],
  ctx: AdapterContext,
  options: VaultwardenGrantCollectionOptions = {},
): Promise<ProvisioningResult[]> {
  const adapterId = options.adapterId ?? VAULTWARDEN_ADAPTER_ID
  if (items.length === 0) {
    return []
  }

  const normalizedCollectionId = collectionId.trim()
  if (!normalizedCollectionId) {
    throw new Error("Vaultwarden collectionId must be non-empty.")
  }

  if (ctx.dryRun) {
    return items.map((item) => ({
      adapterId,
      action: item.action,
      identifier: item.identifier,
      outcome: "skipped",
      details: `Dry-run mode enabled; no Vaultwarden collection "${normalizedCollectionId}" grants performed.`,
    }))
  }

  const defaultInviteType = mapVaultwardenRoleToMemberType(
    options.defaultMemberRole ?? "user",
    2,
  )
  const isProtected = createProtectionChecker(
    options.protectedIdentifiers ?? VAULTWARDEN_DEFAULT_PROTECTED_IDENTIFIERS,
    options.protectedRoles ?? VAULTWARDEN_DEFAULT_PROTECTED_ROLES,
  )
  const members = await client.listRawMembers(ctx)
  const index = buildMemberLookupIndex(members)
  const results: ProvisioningResult[] = []

  for (const item of items) {
    const email = item.identifier.trim()
    if (!email) {
      results.push({
        adapterId,
        action: item.action,
        identifier: item.identifier,
        outcome: "failed",
        details: "Missing email identifier for Vaultwarden collection grant.",
      })
      continue
    }

    const targetAssignment = resolveCollectionAssignmentForItem(
      normalizedCollectionId,
      item,
      {
        readOnly: options.readOnly,
        hidePasswords: options.hidePasswords,
        manage: options.manage,
      },
    )

    try {
      const existingMember = resolveMemberFromIndex(index, item)

      // Re-checked at write time against the live member: a protected account's
      // access level on the collection is changed by hand.
      if (
        item.action === "update" &&
        isProtected(item.identifier, item.currentRole, existingMember)
      ) {
        results.push({
          adapterId,
          action: item.action,
          identifier: item.identifier,
          outcome: "skipped",
          code: "protected",
          details: `Refused: "${item.identifier}" is a protected Vaultwarden member or role; its access is changed by hand.`,
        })
        continue
      }

      if (existingMember) {
        const currentCollections = normalizeCollections(
          existingMember.collections,
        )
        const updatedCollections = mergeCollections(currentCollections, [
          targetAssignment,
        ])
        const payload = {
          type: existingMember.type,
          accessAll: resolveMemberAccessAll(existingMember),
          collections: updatedCollections,
          ...(Array.isArray(existingMember.groups)
            ? { groups: existingMember.groups }
            : {}),
          ...(existingMember.externalId !== undefined
            ? { externalId: existingMember.externalId }
            : {}),
        }

        const updated = await client.updateMember(
          ctx,
          existingMember.id,
          payload,
        )
        const nextMember: VaultwardenPublicMember = updated ?? {
          ...existingMember,
          collections: updatedCollections,
        }
        index.byId.set(existingMember.id, nextMember)
        index.byEmail.set(normalizeIdentifier(existingMember.email), nextMember)

        results.push({
          adapterId,
          action: item.action,
          identifier: item.identifier,
          outcome: "applied",
          details: `Granted Vaultwarden collection "${normalizedCollectionId}" to "${existingMember.email}" (${existingMember.id}) while preserving ${Math.max(0, updatedCollections.length - 1)} other collection(s).`,
        })
      } else {
        const invitePayload = {
          email,
          type: defaultInviteType,
          accessAll: false,
          collections: [targetAssignment],
        }
        const created = await client.inviteMember(ctx, invitePayload)
        if (created && typeof created.id === "string" && created.id.trim()) {
          index.byId.set(created.id.trim(), created)
          index.byEmail.set(normalizeIdentifier(email), created)
        }

        results.push({
          adapterId,
          action: item.action,
          identifier: item.identifier,
          outcome: "applied",
          details: `Invited "${email}" to Vaultwarden organization with collection "${normalizedCollectionId}".`,
        })
      }
    } catch (err) {
      const message = formatErrorDetails(err)
      ctx.logger?.error("Failed to grant Vaultwarden collection access", {
        adapterId,
        collectionId: normalizedCollectionId,
        identifier: item.identifier,
        error: message,
      })
      results.push({
        adapterId,
        action: item.action,
        identifier: item.identifier,
        outcome: "failed",
        details: message,
      })
    }
  }

  return results
}

async function revokeCollectionAccessWithClient(
  client: VaultwardenApiClient,
  collectionId: string,
  items: AccessDiffItem[],
  ctx: AdapterContext,
  options: VaultwardenRevokeCollectionOptions = {},
): Promise<ProvisioningResult[]> {
  const adapterId = options.adapterId ?? VAULTWARDEN_ADAPTER_ID
  if (items.length === 0) {
    return []
  }

  const normalizedCollectionId = collectionId.trim()
  if (!normalizedCollectionId) {
    throw new Error("Vaultwarden collectionId must be non-empty.")
  }

  if (ctx.dryRun) {
    return items.map((item) => ({
      adapterId,
      action: item.action,
      identifier: item.identifier,
      outcome: "skipped",
      details: `Dry-run mode enabled; no Vaultwarden collection "${normalizedCollectionId}" revocations performed.`,
    }))
  }

  const isProtected = createProtectionChecker(
    options.protectedIdentifiers ?? VAULTWARDEN_DEFAULT_PROTECTED_IDENTIFIERS,
    options.protectedRoles ?? VAULTWARDEN_DEFAULT_PROTECTED_ROLES,
  )

  const members = await client.listRawMembers(ctx)
  const index = buildMemberLookupIndex(members)
  const results: ProvisioningResult[] = []

  for (const item of items) {
    if (isProtected(item.identifier, item.currentRole)) {
      results.push({
        adapterId,
        action: item.action,
        identifier: item.identifier,
        outcome: "skipped",
        details: `Skipped Vaultwarden collection "${normalizedCollectionId}" revocation for protected account or role (${item.currentRole ?? item.identifier}).`,
      })
      continue
    }

    try {
      const existingMember = resolveMemberFromIndex(index, item)
      // Not in the organization means no collection access either: nothing to revoke.
      if (!existingMember) {
        results.push({
          adapterId,
          action: item.action,
          identifier: item.identifier,
          outcome: "skipped",
          code: "absent",
          details: `"${item.identifier}" is not a member of the Vaultwarden organization, so it has no access to collection "${normalizedCollectionId}".`,
        })
        continue
      }

      if (isProtected(item.identifier, item.currentRole, existingMember)) {
        results.push({
          adapterId,
          action: item.action,
          identifier: item.identifier,
          outcome: "skipped",
          details: `Skipped Vaultwarden collection "${normalizedCollectionId}" revocation for protected account or role (${mapVaultwardenMemberTypeToRole(existingMember.type)}).`,
        })
        continue
      }

      const currentCollections = normalizeCollections(
        existingMember.collections,
      )
      const hadExplicitCollection = currentCollections.some(
        (col) => col.id === normalizedCollectionId,
      )

      if (!hadExplicitCollection) {
        if (resolveMemberAccessAll(existingMember)) {
          results.push({
            adapterId,
            action: item.action,
            identifier: item.identifier,
            outcome: "failed",
            details: `Member "${existingMember.email}" has org-wide accessAll=true in Vaultwarden; cannot revoke collection "${normalizedCollectionId}" individually without modifying org-wide accessAll.`,
          })
        } else {
          results.push({
            adapterId,
            action: item.action,
            identifier: item.identifier,
            outcome: "skipped",
            code: "absent",
            details: `Member "${existingMember.email}" does not hold Vaultwarden collection "${normalizedCollectionId}"; nothing to revoke.`,
          })
        }
        continue
      }

      const remainingCollections = currentCollections.filter(
        (col) => col.id !== normalizedCollectionId,
      )
      const payload = {
        type: existingMember.type,
        accessAll: resolveMemberAccessAll(existingMember),
        collections: remainingCollections,
        ...(Array.isArray(existingMember.groups)
          ? { groups: existingMember.groups }
          : {}),
        ...(existingMember.externalId !== undefined
          ? { externalId: existingMember.externalId }
          : {}),
      }

      const updated = await client.updateMember(ctx, existingMember.id, payload)
      const nextMember: VaultwardenPublicMember = updated ?? {
        ...existingMember,
        collections: remainingCollections,
      }
      index.byId.set(existingMember.id, nextMember)
      index.byEmail.set(normalizeIdentifier(existingMember.email), nextMember)

      results.push({
        adapterId,
        action: item.action,
        identifier: item.identifier,
        outcome: "applied",
        details: `Removed Vaultwarden collection "${normalizedCollectionId}" from "${existingMember.email}" (${existingMember.id}) while preserving ${remainingCollections.length} other collection(s).`,
      })
    } catch (err) {
      const message = formatErrorDetails(err)
      ctx.logger?.error("Failed to revoke Vaultwarden collection access", {
        adapterId,
        collectionId: normalizedCollectionId,
        identifier: item.identifier,
        error: message,
      })
      results.push({
        adapterId,
        action: item.action,
        identifier: item.identifier,
        outcome: "failed",
        details: message,
      })
    }
  }

  return results
}

/**
 * Lists all Vaultwarden/Bitwarden organization collections via `GET /public/collections`.
 */
export async function listCollections(
  ctx: AdapterContext,
  options: { fetchFn?: VaultwardenFetchLike; now?: () => Date } = {},
): Promise<VaultwardenPublicCollection[]> {
  const client = createVaultwardenApiClient(options)
  return listCollectionsWithClient(client, ctx)
}

/**
 * Returns `ActualAccessRecord[]` for all Vaultwarden organization members who currently
 * have access to `collectionId`.
 */
export async function listCollectionMembers(
  collectionId: string,
  ctx: AdapterContext,
  options: VaultwardenCollectionHelperOptions = {},
): Promise<ActualAccessRecord[]> {
  const client = createVaultwardenApiClient({
    fetchFn: options.fetchFn,
    now: options.now,
  })
  return listCollectionMembersWithClient(client, collectionId, ctx, {
    includeAccessAllMembers: options.includeAccessAllMembers,
  })
}

/**
 * Grants access to `collectionId` by adding it to each member's Vaultwarden `collections[]`
 * via `PUT /public/members/{id}` (preserving all existing collections), or inviting the user
 * via `POST /public/members` with that collection if they are not yet in the organization.
 */
export async function grantCollectionAccess(
  collectionId: string,
  items: AccessDiffItem[],
  ctx: AdapterContext,
  options: VaultwardenGrantCollectionOptions = {},
): Promise<ProvisioningResult[]> {
  const client = createVaultwardenApiClient({
    fetchFn: options.fetchFn,
    now: options.now,
  })
  return grantCollectionAccessWithClient(
    client,
    collectionId,
    items,
    ctx,
    options,
  )
}

/**
 * Revokes ONLY `collectionId` from each member's Vaultwarden `collections[]` via
 * `PUT /public/members/{id}` while preserving all their other Vaultwarden collections.
 */
export async function revokeCollectionAccess(
  collectionId: string,
  items: AccessDiffItem[],
  ctx: AdapterContext,
  options: VaultwardenRevokeCollectionOptions = {},
): Promise<ProvisioningResult[]> {
  const client = createVaultwardenApiClient({
    fetchFn: options.fetchFn,
    now: options.now,
  })
  return revokeCollectionAccessWithClient(
    client,
    collectionId,
    items,
    ctx,
    options,
  )
}

/**
 * Reusable factory for any shared-account service whose credentials live in a dedicated
 * Vaultwarden collection (e.g. Vercel Pro 1-seat shared login, United Domains, etc.).
 */
export function createVaultwardenCollectionAdapter(
  config: VaultwardenCollectionAdapterConfig,
): AccessAdapter {
  const client = createVaultwardenApiClient({
    fetchFn: config.fetchFn,
    now: config.now,
  })
  const protectedIdentifiers =
    config.protectedIdentifiers ?? VAULTWARDEN_DEFAULT_PROTECTED_IDENTIFIERS
  const protectedRoles =
    config.protectedRoles ?? VAULTWARDEN_DEFAULT_PROTECTED_ROLES
  const now = config.now ?? (() => new Date())

  const requiredSecrets: readonly SecretRequirement[] = [
    ...VAULTWARDEN_REQUIRED_SECRETS,
    {
      name: config.collectionIdSecretName,
      description:
        config.collectionIdDescription ??
        `Vaultwarden collection UUID granting shared access for ${config.displayName}`,
      ...(config.collectionIdEnvVar
        ? { envVar: config.collectionIdEnvVar }
        : {}),
      required: true,
    },
    ...(config.extraSecrets ?? []),
  ]

  const resolveCollectionId = async (ctx: AdapterContext): Promise<string> => {
    const raw = await ctx.secrets.requireSecret(
      config.collectionIdSecretName,
      config.collectionIdEnvVar,
    )
    const trimmed = raw.trim()
    if (!trimmed) {
      throw new Error(
        `Secret "${config.collectionIdSecretName}" must be a non-empty Vaultwarden collection ID.`,
      )
    }
    return trimmed
  }

  const adapter: AccessAdapter = {
    id: config.id,
    displayName: config.displayName,
    mode: "automated",
    identityKey: "email",
    requiredSecrets,
    capabilities: VAULTWARDEN_CAPABILITIES,
    roles: config.roles ?? VAULTWARDEN_COLLECTION_ROLES,

    async listAccess(ctx: AdapterContext): Promise<ActualAccessRecord[]> {
      const collectionId = await resolveCollectionId(ctx)
      const records = await listCollectionMembersWithClient(
        client,
        collectionId,
        ctx,
        { includeAccessAllMembers: config.includeAccessAllMembers },
      )
      ctx.logger?.info("Listed Vaultwarden collection members", {
        adapterId: config.id,
        collectionId,
        memberCount: records.length,
      })
      return records
    },

    async dryRunDiff(
      desired: DesiredEntitlement[],
      ctx: AdapterContext,
    ): Promise<AccessDiff> {
      const actual = await adapter.listAccess(ctx)
      const normalizedDesired = desired.map((entry) => ({
        ...entry,
        targetRole: normalizeCollectionDesiredRole(entry.targetRole),
      }))
      return computeAccessDiff({
        adapterId: config.id,
        identityKey: adapter.identityKey,
        desired: normalizedDesired,
        actual,
        protectedIdentifiers,
        protectedRoles,
        bulkRevokeApprovalThreshold: config.bulkRevokeApprovalThreshold,
        requiresApproval: config.requiresApproval,
        now,
      })
    },

    async grantAccess(
      items: AccessDiffItem[],
      ctx: AdapterContext,
    ): Promise<ProvisioningResult[]> {
      if (items.length === 0) {
        return []
      }
      if (ctx.dryRun) {
        return items.map((item) => ({
          adapterId: config.id,
          action: item.action,
          identifier: item.identifier,
          outcome: "skipped",
          details: `Dry-run mode enabled; no ${config.displayName} Vaultwarden collection grants performed.`,
        }))
      }
      const collectionId = await resolveCollectionId(ctx)
      return grantCollectionAccessWithClient(client, collectionId, items, ctx, {
        adapterId: config.id,
        protectedIdentifiers,
        protectedRoles,
        readOnly: config.readOnly,
        hidePasswords: config.hidePasswords,
        manage: config.manage,
      })
    },

    async revokeAccess(
      items: AccessDiffItem[],
      ctx: AdapterContext,
    ): Promise<ProvisioningResult[]> {
      if (items.length === 0) {
        return []
      }
      if (ctx.dryRun) {
        return items.map((item) => ({
          adapterId: config.id,
          action: item.action,
          identifier: item.identifier,
          outcome: "skipped",
          details: `Dry-run mode enabled; no ${config.displayName} Vaultwarden collection revocations performed.`,
        }))
      }
      const collectionId = await resolveCollectionId(ctx)
      return revokeCollectionAccessWithClient(client, collectionId, items, ctx, {
        adapterId: config.id,
        protectedIdentifiers,
        protectedRoles,
      })
    },

    async healthCheck(ctx: AdapterContext): Promise<AdapterHealthCheckResult> {
      try {
        const collectionId = await resolveCollectionId(ctx)
        const collections = await listCollectionsWithClient(client, ctx)
        const matched = collections.find((col) => col.id === collectionId)

        if (!matched) {
          return {
            ok: false,
            details: `Vaultwarden API is reachable (${collections.length} collection(s)), but target collection "${collectionId}" was not found.`,
          }
        }

        const baseDetails = `Verified Vaultwarden connectivity and target collection "${collectionId}".`

        if (config.extraHealthCheck) {
          const extra = await config.extraHealthCheck(ctx, collectionId)
          if (extra) {
            return {
              ok: extra.ok,
              details: extra.details
                ? `${baseDetails} ${extra.details}`
                : baseDetails,
            }
          }
        }

        return {
          ok: true,
          details: baseDetails,
        }
      } catch (err) {
        return {
          ok: false,
          details: formatErrorDetails(err),
        }
      }
    },
  }

  return adapter
}

export function createVaultwardenAdapter(
  options: VaultwardenAdapterOptions = {},
): AccessAdapter {
  const client = createVaultwardenApiClient({
    fetchFn: options.fetchFn,
    now: options.now,
  })
  const protectedIdentifiers =
    options.protectedIdentifiers ?? VAULTWARDEN_DEFAULT_PROTECTED_IDENTIFIERS
  const protectedRoles =
    options.protectedRoles ?? VAULTWARDEN_DEFAULT_PROTECTED_ROLES
  const defaultMemberType = mapVaultwardenRoleToMemberType(
    options.defaultMemberRole ?? "user",
    2,
  )
  const now = options.now ?? (() => new Date())
  const isProtected = createProtectionChecker(
    protectedIdentifiers,
    protectedRoles,
  )

  const adapter: AccessAdapter = {
    id: VAULTWARDEN_ADAPTER_ID,
    displayName: VAULTWARDEN_DISPLAY_NAME,
    mode: "automated",
    identityKey: "email",
    requiredSecrets: VAULTWARDEN_REQUIRED_SECRETS,
    capabilities: VAULTWARDEN_CAPABILITIES,
    roles: VAULTWARDEN_ROLES,
    ruleMetadataLists: ["collections"],

    async listResources(ctx, resourceOptions = {}) {
      const [collections, rawMembers] = await Promise.all([
        listCollectionsWithClient(client, ctx),
        resourceOptions.includeMembers
          ? client.listRawMembers(ctx)
          : Promise.resolve(null),
      ])

      const membersByCollection = new Map<
        string,
        { identifier: string; role?: string }[]
      >()
      if (rawMembers) {
        for (const member of rawMembers) {
          if (mapVaultwardenMemberStatus(member.status) === "inactive") continue
          const email =
            typeof member.email === "string"
              ? normalizeIdentifier(member.email)
              : ""
          if (!email) continue
          for (const col of normalizeCollections(member.collections)) {
            const colKey = col.id.toLowerCase()
            const list = membersByCollection.get(colKey) ?? []
            list.push({
              identifier: email,
              role: deriveCollectionMemberRole(member, col),
            })
            membersByCollection.set(colKey, list)
          }
        }
      }

      const resources = []
      for (const col of collections) {
        const key = typeof col.id === "string" ? col.id.trim() : ""
        if (!key) continue
        const rawName = typeof col.name === "string" ? col.name.trim() : ""
        const externalId =
          typeof col.externalId === "string" ? col.externalId.trim() : ""
        const plaintextName =
          rawName && !isBitwardenCipherString(rawName) ? rawName : null
        const name = plaintextName ?? (externalId || null)
        const members = rawMembers
          ? (membersByCollection.get(key.toLowerCase()) ?? [])
          : undefined
        resources.push({
          key,
          name,
          description: null,
          memberCount: members ? members.length : null,
          ...(members ? { members } : {}),
        })
      }

      return { kind: "collection" as const, resources }
    },

    async listAccess(ctx: AdapterContext): Promise<ActualAccessRecord[]> {
      const members = await client.listRawMembers(ctx)
      const records: ActualAccessRecord[] = []

      for (const member of members) {
        const mapped = mapRawMemberToActualRecord(member)
        if (mapped) {
          records.push(mapped)
        }
      }

      ctx.logger?.info("Listed Vaultwarden organization members", {
        adapterId: VAULTWARDEN_ADAPTER_ID,
        memberCount: records.length,
      })

      return records
    },

    async dryRunDiff(
      desired: DesiredEntitlement[],
      ctx: AdapterContext,
    ): Promise<AccessDiff> {
      const actual = await adapter.listAccess(ctx)
      const diff = computeAccessDiff({
        adapterId: VAULTWARDEN_ADAPTER_ID,
        identityKey: adapter.identityKey,
        desired,
        actual,
        protectedIdentifiers,
        protectedRoles,
        bulkRevokeApprovalThreshold: options.bulkRevokeApprovalThreshold,
        now,
        requiresApproval: (item: AccessDiffItem) => {
          if (
            (item.action === "grant" || item.action === "update") &&
            item.desiredRole &&
            VAULTWARDEN_APPROVAL_ROLES.has(
              normalizeIdentifier(item.desiredRole),
            )
          ) {
            return true
          }
          if (
            item.action === "revoke" &&
            item.currentRole &&
            VAULTWARDEN_APPROVAL_ROLES.has(
              normalizeIdentifier(item.currentRole),
            )
          ) {
            return true
          }
          return false
        },
      })

      // Also detect missing rule-requested collections for existing non-accessAll
      // members whose org role already matches, so adding a collection to a rule
      // plans an update rather than appearing unchanged.
      const actualByEmail = new Map<string, ActualAccessRecord>()
      for (const record of actual) {
        if (record.status === "inactive") continue
        const key = normalizeIdentifier(record.email ?? record.externalId)
        if (key) actualByEmail.set(key, record)
      }
      const alreadyActioned = new Set(
        [...diff.toGrant, ...diff.toUpdate, ...diff.toRevoke].map((item) =>
          normalizeIdentifier(item.identifier),
        ),
      )
      const protectedSkipped = new Set(
        diff.protectedSkipped.map(normalizeIdentifier),
      )
      for (const entry of desired) {
        const email = normalizeIdentifier(entry.email)
        if (!email || alreadyActioned.has(email) || protectedSkipped.has(email)) {
          continue
        }
        const requested = extractRequestedCollections(entry.metadata)
        if (requested.length === 0) continue
        const record = actualByEmail.get(email)
        if (!record) continue
        const rawMember = record.raw as VaultwardenPublicMember | undefined
        if (isProtected(email, record.role, rawMember)) continue
        if (rawMember && resolveMemberAccessAll(rawMember)) continue
        const currentIds = new Set(
          normalizeCollections(rawMember?.collections).map((col) =>
            col.id.toLowerCase(),
          ),
        )
        const missing = requested.filter(
          (col) => !currentIds.has(col.id.toLowerCase()),
        )
        if (missing.length === 0) continue
        diff.toUpdate.push({
          action: "update",
          memberId: entry.memberId,
          identifier: email,
          externalId: record.externalId,
          currentRole: record.role,
          desiredRole: entry.targetRole,
          reason: `Add ${missing.length} Vaultwarden ${missing.length === 1 ? "collection" : "collections"}`,
          requiresApproval: false,
          metadata: {
            ...(entry.metadata ?? {}),
            collections: requested,
          },
        })
        diff.unchangedCount = Math.max(0, diff.unchangedCount - 1)
      }

      return diff
    },

    async grantAccess(
      items: AccessDiffItem[],
      ctx: AdapterContext,
    ): Promise<ProvisioningResult[]> {
      if (items.length === 0) {
        return []
      }

      if (ctx.dryRun) {
        return items.map((item) => ({
          adapterId: VAULTWARDEN_ADAPTER_ID,
          action: item.action,
          identifier: item.identifier,
          outcome: "skipped",
          details:
            "Dry-run mode enabled; no Vaultwarden organization member changes performed.",
        }))
      }

      const members = await client.listRawMembers(ctx)
      const index = buildMemberLookupIndex(members)
      const results: ProvisioningResult[] = []

      for (const item of items) {
        const email = item.identifier.trim()
        if (!email) {
          results.push({
            adapterId: VAULTWARDEN_ADAPTER_ID,
            action: item.action,
            identifier: item.identifier,
            outcome: "failed",
            details: "Missing email identifier for Vaultwarden member grant.",
          })
          continue
        }

        const requestedCollections = extractRequestedCollections(item.metadata)
        const replaceCollections = item.metadata?.replaceCollections === true
        const requestedAccessAll =
          typeof item.metadata?.accessAll === "boolean"
            ? item.metadata.accessAll
            : undefined

        try {
          const existingMember = resolveMemberFromIndex(index, item)
          const refuseProtected = (role: string) =>
            results.push({
              adapterId: VAULTWARDEN_ADAPTER_ID,
              action: item.action,
              identifier: item.identifier,
              outcome: "skipped",
              code: "protected",
              details: `Refused: "${item.identifier}" is a protected Vaultwarden member or role (${role}); its role is changed by hand.`,
            })

          // Re-checked at write time against the live member, not only in the diff:
          // the plan may be old, and a demoted owner cannot be restored by the automation.
          if (
            item.action === "update" &&
            isProtected(item.identifier, item.currentRole, existingMember)
          ) {
            refuseProtected(
              existingMember
                ? mapVaultwardenMemberTypeToRole(existingMember.type)
                : item.currentRole ?? item.identifier,
            )
            continue
          }

          if (existingMember) {
            const currentCollections = normalizeCollections(
              existingMember.collections,
            )
            const nextCollections = replaceCollections
              ? requestedCollections
              : mergeCollections(currentCollections, requestedCollections)
            const nextType = item.desiredRole
              ? mapVaultwardenRoleToMemberType(
                  item.desiredRole,
                  existingMember.type,
                )
              : existingMember.type
            if (
              nextType !== existingMember.type &&
              isProtected(item.identifier, item.currentRole, existingMember)
            ) {
              refuseProtected(mapVaultwardenMemberTypeToRole(existingMember.type))
              continue
            }
            const nextAccessAll =
              requestedAccessAll ?? resolveMemberAccessAll(existingMember)

            const updated = await client.updateMember(ctx, existingMember.id, {
              type: nextType,
              accessAll: nextAccessAll,
              collections: nextCollections,
              ...(Array.isArray(existingMember.groups)
                ? { groups: existingMember.groups }
                : {}),
              ...(existingMember.externalId !== undefined
                ? { externalId: existingMember.externalId }
                : {}),
            })

            const nextMember: VaultwardenPublicMember = updated ?? {
              ...existingMember,
              type: nextType,
              accessAll: nextAccessAll,
              collections: nextCollections,
            }
            index.byId.set(existingMember.id, nextMember)
            index.byEmail.set(
              normalizeIdentifier(existingMember.email),
              nextMember,
            )

            results.push({
              adapterId: VAULTWARDEN_ADAPTER_ID,
              action: item.action,
              identifier: item.identifier,
              outcome: "applied",
              details: `Updated Vaultwarden member "${existingMember.email}" (${existingMember.id}) role to ${mapVaultwardenMemberTypeToRole(nextType)} with ${nextCollections.length} collection(s).`,
            })
          } else {
            const inviteType = item.desiredRole
              ? mapVaultwardenRoleToMemberType(
                  item.desiredRole,
                  defaultMemberType,
                )
              : defaultMemberType
            const created = await client.inviteMember(ctx, {
              email,
              type: inviteType,
              accessAll: requestedAccessAll ?? false,
              collections: requestedCollections,
            })

            if (created && typeof created.id === "string" && created.id.trim()) {
              index.byId.set(created.id.trim(), created)
              index.byEmail.set(normalizeIdentifier(email), created)
            }

            results.push({
              adapterId: VAULTWARDEN_ADAPTER_ID,
              action: item.action,
              identifier: item.identifier,
              outcome: "applied",
              details: `Invited "${email}" to Vaultwarden organization with role ${mapVaultwardenMemberTypeToRole(inviteType)} and ${requestedCollections.length} collection(s).`,
            })
          }
        } catch (err) {
          const message = formatErrorDetails(err)
          ctx.logger?.error("Failed to grant/update Vaultwarden member", {
            adapterId: VAULTWARDEN_ADAPTER_ID,
            identifier: item.identifier,
            action: item.action,
            error: message,
          })
          results.push({
            adapterId: VAULTWARDEN_ADAPTER_ID,
            action: item.action,
            identifier: item.identifier,
            outcome: "failed",
            details: message,
          })
        }
      }

      return results
    },

    async revokeAccess(
      items: AccessDiffItem[],
      ctx: AdapterContext,
    ): Promise<ProvisioningResult[]> {
      if (items.length === 0) {
        return []
      }

      if (ctx.dryRun) {
        return items.map((item) => ({
          adapterId: VAULTWARDEN_ADAPTER_ID,
          action: item.action,
          identifier: item.identifier,
          outcome: "skipped",
          details:
            "Dry-run mode enabled; no Vaultwarden organization member revocations performed.",
        }))
      }

      let cachedIndex: {
        byId: Map<string, VaultwardenPublicMember>
        byEmail: Map<string, VaultwardenPublicMember>
      } | null = null

      const ensureIndex = async () => {
        if (!cachedIndex) {
          const members = await client.listRawMembers(ctx)
          cachedIndex = buildMemberLookupIndex(members)
        }
        return cachedIndex
      }

      const results: ProvisioningResult[] = []

      for (const item of items) {
        if (isProtected(item.identifier, item.currentRole)) {
          results.push({
            adapterId: VAULTWARDEN_ADAPTER_ID,
            action: item.action,
            identifier: item.identifier,
            outcome: "skipped",
            details: `Skipped revocation of protected Vaultwarden member or role (${item.currentRole ?? item.identifier}).`,
          })
          continue
        }

        try {
          let memberId = item.externalId?.trim()
          let resolvedMember: VaultwardenPublicMember | undefined

          if (!memberId) {
            const index = await ensureIndex()
            resolvedMember = resolveMemberFromIndex(index, item)
            memberId = resolvedMember?.id?.trim()
          }

          if (
            resolvedMember &&
            isProtected(item.identifier, item.currentRole, resolvedMember)
          ) {
            results.push({
              adapterId: VAULTWARDEN_ADAPTER_ID,
              action: item.action,
              identifier: item.identifier,
              outcome: "skipped",
              details: `Skipped revocation of protected Vaultwarden member or role (${mapVaultwardenMemberTypeToRole(resolvedMember.type)}).`,
            })
            continue
          }

          // The index is the live member list, so not finding the address means
          // the access is already gone: the revoke is done, not failed.
          if (!memberId) {
            results.push({
              adapterId: VAULTWARDEN_ADAPTER_ID,
              action: item.action,
              identifier: item.identifier,
              outcome: "skipped",
              code: "absent",
              details: `"${item.identifier}" is not a member of the Vaultwarden organization.`,
            })
            continue
          }

          try {
            await client.deleteMember(ctx, memberId)
          } catch (err) {
            if (!(err instanceof VaultwardenApiError && err.status === 404)) throw err
            results.push({
              adapterId: VAULTWARDEN_ADAPTER_ID,
              action: item.action,
              identifier: item.identifier,
              outcome: "skipped",
              code: "absent",
              details: `"${item.identifier}" was already removed from the Vaultwarden organization.`,
            })
            continue
          }

          results.push({
            adapterId: VAULTWARDEN_ADAPTER_ID,
            action: item.action,
            identifier: item.identifier,
            outcome: "applied",
            details: `Revoked Vaultwarden organization member "${item.identifier}" (${memberId}).`,
          })
        } catch (err) {
          const message = formatErrorDetails(err)
          ctx.logger?.error("Failed to revoke Vaultwarden member", {
            adapterId: VAULTWARDEN_ADAPTER_ID,
            identifier: item.identifier,
            error: message,
          })
          results.push({
            adapterId: VAULTWARDEN_ADAPTER_ID,
            action: item.action,
            identifier: item.identifier,
            outcome: "failed",
            details: message,
          })
        }
      }

      return results
    },

    async healthCheck(ctx: AdapterContext): Promise<AdapterHealthCheckResult> {
      try {
        const creds = await resolveVaultwardenCredentials(ctx)
        const collections = await listCollectionsWithClient(client, ctx)
        const modeLabel =
          creds.apiMode === "native"
            ? "native Vaultwarden Organization API"
            : "Vaultwarden Organization Public API"
        return {
          ok: true,
          details: `Verified ${modeLabel} access (${collections.length} collection(s)).`,
        }
      } catch (err) {
        return {
          ok: false,
          details: formatErrorDetails(err),
        }
      }
    },
  }

  return adapter
}

export const vaultwardenAdapter: AccessAdapter = createVaultwardenAdapter()

export type { VaultwardenFetchLike, VaultwardenCollectionAssignment } from './types'

export { mapVaultwardenMemberTypeToRole, mapVaultwardenRoleToMemberType, mapVaultwardenMemberStatus } from './mapping'

export { VaultwardenApiError, detectVaultwardenApiMode, deriveVaultwardenDeviceIdentifier } from './client'
