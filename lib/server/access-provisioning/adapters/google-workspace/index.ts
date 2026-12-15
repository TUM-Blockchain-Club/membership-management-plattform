import { withAbortSignal } from "../../abort"
import { computeAccessDiff, normalizeIdentifier } from "../../diff"
import type {
  AdapterRole,
  AccessAdapter,
  AccessDiff,
  AccessDiffItem,
  ActualAccessRecord,
  ActualAccessStatus,
  AdapterCapabilities,
  AdapterContext,
  AdapterHealthCheckResult,
  DesiredEntitlement,
  ProvisioningResult,
  ProvisioningResultCode,
  SecretRequirement,
} from "../../types"
import {
  createGoogleWorkspaceClient,
  DEFAULT_GOOGLE_DIRECTORY_API_BASE_URL,
  DEFAULT_GOOGLE_JWT_TTL_SECONDS,
  DEFAULT_GOOGLE_OAUTH_TOKEN_URL,
  DEFAULT_GOOGLE_WORKSPACE_SCOPES,
  GOOGLE_JWT_BEARER_GRANT_TYPE,
  GOOGLE_WORKSPACE_USER_WRITE_SCOPE,
  GoogleWorkspaceApiError,
  signGoogleServiceAccountJwt,
} from "./client"
import type {
  GoogleAccessToken,
  GoogleDirectoryGroup,
  GoogleDirectoryGroupMember,
  GoogleDirectoryUser,
  GoogleGroupMemberRole,
  GoogleServiceAccountCredentials,
  GoogleWorkspaceClient,
  GoogleWorkspaceClientOptions,
  GoogleWorkspaceFetchLike,
  SignGoogleServiceAccountJwtInput,
} from "./client"

export {
  createGoogleWorkspaceClient,
  DEFAULT_GOOGLE_DIRECTORY_API_BASE_URL,
  DEFAULT_GOOGLE_JWT_TTL_SECONDS,
  DEFAULT_GOOGLE_OAUTH_TOKEN_URL,
  DEFAULT_GOOGLE_WORKSPACE_SCOPES,
  GOOGLE_JWT_BEARER_GRANT_TYPE,
  GOOGLE_WORKSPACE_USER_WRITE_SCOPE,
  GoogleWorkspaceApiError,
  signGoogleServiceAccountJwt,
}
export type {
  GoogleAccessToken,
  GoogleDirectoryGroup,
  GoogleDirectoryGroupMember,
  GoogleGroupMemberRole,
  GoogleServiceAccountCredentials,
  GoogleWorkspaceClient,
  GoogleWorkspaceClientOptions,
  GoogleWorkspaceFetchLike,
  SignGoogleServiceAccountJwtInput,
}

export const GOOGLE_WORKSPACE_ADAPTER_ID = "google-workspace"
export const GOOGLE_WORKSPACE_DISPLAY_NAME =
  "Google Workspace (Groups, Shared Drives & Calendars)"
export const GOOGLE_WORKSPACE_DEFAULT_DOMAIN = "tum-blockchain.com"
export const GOOGLE_WORKSPACE_ALL_MEMBERS_GROUP = "members@tum-blockchain.com"
export const GROUP_MEMBERSHIP_SEPARATOR = "|"

export const GOOGLE_WORKSPACE_DEFAULT_DEPARTMENT_GROUPS = [
  "board@tum-blockchain.com",
  "it@tum-blockchain.com",
  "marketing@tum-blockchain.com",
  "industry@tum-blockchain.com",
  "legalfinance@tum-blockchain.com",
  "relations@tum-blockchain.com",
  "web3talents@tum-blockchain.com",
] as const

/** Board-only drives, calendars and mail: membership is privileged even as MEMBER. */
export const GOOGLE_WORKSPACE_PRIVILEGED_GROUPS = ["board@tum-blockchain.com"] as const

export const GOOGLE_WORKSPACE_DEFAULT_MANAGED_GROUPS = [
  GOOGLE_WORKSPACE_ALL_MEMBERS_GROUP,
  ...GOOGLE_WORKSPACE_DEFAULT_DEPARTMENT_GROUPS,
] as const

export const GOOGLE_WORKSPACE_SECRET_NAMES = {
  serviceAccountEmail: "google.service_account_email",
  serviceAccountPrivateKey: "google.service_account_private_key",
  delegatedAdminEmail: "google.delegated_admin_email",
  domain: "google.domain",
  managedGroups: "google.managed_groups",
} as const

export const GOOGLE_WORKSPACE_ENV_VARS = {
  serviceAccountEmail: "GOOGLE_SERVICE_ACCOUNT_EMAIL",
  serviceAccountPrivateKey: "GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY",
  delegatedAdminEmail: "GOOGLE_DELEGATED_ADMIN_EMAIL",
  domain: "GOOGLE_WORKSPACE_DOMAIN",
  managedGroups: "GOOGLE_MANAGED_GROUPS",
} as const

export const GOOGLE_WORKSPACE_DEFAULT_PROTECTED_IDENTIFIERS = [
  "it@tum-blockchain.com",
] as const

export const GOOGLE_WORKSPACE_DEFAULT_PROTECTED_ROLES = ["OWNER"] as const

export const GOOGLE_WORKSPACE_REQUIRED_SECRETS: readonly SecretRequirement[] = [
  {
    name: GOOGLE_WORKSPACE_SECRET_NAMES.serviceAccountEmail,
    description:
      "Google Cloud Service Account email with Domain-Wide Delegation enabled for Google Workspace Directory API",
    envVar: GOOGLE_WORKSPACE_ENV_VARS.serviceAccountEmail,
    required: true,
  },
  {
    name: GOOGLE_WORKSPACE_SECRET_NAMES.serviceAccountPrivateKey,
    description:
      "PEM-encoded RSA private key for the Google Workspace Service Account",
    envVar: GOOGLE_WORKSPACE_ENV_VARS.serviceAccountPrivateKey,
    required: true,
  },
  {
    name: GOOGLE_WORKSPACE_SECRET_NAMES.delegatedAdminEmail,
    description:
      "Google Workspace Super Admin or delegated admin email to impersonate (JWT sub claim, e.g. it@tum-blockchain.com)",
    envVar: GOOGLE_WORKSPACE_ENV_VARS.delegatedAdminEmail,
    required: true,
  },
  {
    name: GOOGLE_WORKSPACE_SECRET_NAMES.domain,
    description:
      "Primary Google Workspace domain (optional; defaults to tum-blockchain.com)",
    envVar: GOOGLE_WORKSPACE_ENV_VARS.domain,
    required: false,
  },
  {
    name: GOOGLE_WORKSPACE_SECRET_NAMES.managedGroups,
    description:
      "Optional JSON array of Google Group emails to reconcile (defaults to TBC core all-members and department groups)",
    envVar: GOOGLE_WORKSPACE_ENV_VARS.managedGroups,
    required: false,
  },
] as const

const GOOGLE_WORKSPACE_CAPABILITIES: AdapterCapabilities = {
  canList: true,
  canGrant: true,
  canRevoke: true,
  canUpdateRole: true,
  supportsDryRun: true,
}

const DEFAULT_GROUP_LOCAL_PARTS = [
  "members",
  "board",
  "it",
  "marketing",
  "industry",
  "legalfinance",
  "relations",
  "web3talents",
] as const

const ROLE_PRIORITY: Record<GoogleGroupMemberRole, number> = {
  MEMBER: 1,
  MANAGER: 2,
  OWNER: 3,
}

export interface ParsedGroupMembershipId {
  memberEmail: string
  groupEmail: string
}

export interface GoogleWorkspaceAdapterOptions {
  fetchFn?: GoogleWorkspaceFetchLike
  directoryApiBaseUrl?: string
  tokenUrl?: string
  scopes?: readonly string[]
  domain?: string
  allMembersGroupEmail?: string
  managedGroups?: readonly string[]
  /**
   * TBC rule: everyone keeps their Google Workspace email account for now.
   * Defaults to `true` — revokeAccess removes ONLY Google Group memberships
   * and NEVER suspends or deletes Google user accounts.
   */
  preserveUserAccounts?: boolean
  protectedIdentifiers?: readonly string[]
  protectedRoles?: readonly string[]
  bulkRevokeApprovalThreshold?: number
  requiresApproval?: (item: AccessDiffItem) => boolean
  now?: () => Date
  jwtTtlSeconds?: number
  maxPages?: number
  pageSize?: number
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

// A rule gives a member a plain account, a super admin account or a suspended account. With
// the first two they join the rule's groups as MEMBER. Making someone super admin is a manual
// task in Google Admin: the automation never changes admin roles.
export const GOOGLE_WORKSPACE_ROLES: readonly AdapterRole[] = [
  { id: "MEMBER", label: "Member", privileged: false },
  { id: GOOGLE_WORKSPACE_SUPER_ADMIN_ROLE, label: "Super admin (granted by hand in Google Admin)", privileged: true },
  { id: GOOGLE_WORKSPACE_SUSPENDED_ROLE, label: "Suspended account (no groups; suspended after approval)", privileged: false },
]

const isSuperAdminRole = (role?: string | null) =>
  typeof role === "string" && role.trim().toUpperCase() === GOOGLE_WORKSPACE_SUPER_ADMIN_ROLE

const isSuspendedRole = (role?: string | null) =>
  typeof role === "string" && role.trim().toUpperCase() === GOOGLE_WORKSPACE_SUSPENDED_ROLE

/** A planned account suspension: its identifier is the account, not "<member>|<group>". */
const isSuspendItem = (item: AccessDiffItem) =>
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

function normalizeGoogleMemberStatus(
  status?: string | null,
): ActualAccessStatus {
  const normalized =
    typeof status === "string" ? status.trim().toUpperCase() : ""
  if (normalized === "SUSPENDED" || normalized === "ARCHIVED") {
    return "inactive"
  }
  return "active"
}

function dedupeEmails(emails: readonly string[]): string[] {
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

function buildDefaultManagedGroupsForDomain(domain: string): string[] {
  const normalizedDomain =
    normalizeIdentifier(domain) || GOOGLE_WORKSPACE_DEFAULT_DOMAIN
  return DEFAULT_GROUP_LOCAL_PARTS.map(
    (localPart) => `${localPart}@${normalizedDomain}`,
  )
}

export function parseManagedGroupsConfig(raw: string): string[] {
  const trimmed = raw.trim()
  if (!trimmed) {
    return []
  }

  if (trimmed.startsWith("[")) {
    let parsed: unknown
    try {
      parsed = JSON.parse(trimmed)
    } catch (err) {
      throw new Error(
        `Invalid ${GOOGLE_WORKSPACE_SECRET_NAMES.managedGroups} JSON array: ${
          err instanceof Error ? err.message : String(err)
        }`,
      )
    }
    if (!Array.isArray(parsed)) {
      throw new Error(
        `${GOOGLE_WORKSPACE_SECRET_NAMES.managedGroups} must be a JSON array of group email addresses.`,
      )
    }
    const emails = parsed.filter(
      (entry): entry is string => typeof entry === "string",
    )
    return dedupeEmails(emails)
  }

  return dedupeEmails(trimmed.split(","))
}

function formatErrorDetails(err: unknown): string {
  if (err instanceof GoogleWorkspaceApiError) {
    return err.message
  }
  if (err instanceof Error) {
    return err.message
  }
  return String(err)
}

interface ResolvedGoogleWorkspaceConfig {
  credentials: GoogleServiceAccountCredentials
  domain: string
  allMembersGroupEmail: string
  managedGroups: string[]
}

async function resolveGoogleWorkspaceConfig(
  ctx: AdapterContext,
  options: GoogleWorkspaceAdapterOptions,
): Promise<ResolvedGoogleWorkspaceConfig> {
  const [
    serviceAccountEmail,
    privateKey,
    delegatedAdminEmail,
    secretDomain,
    secretManagedGroups,
  ] = await Promise.all([
    ctx.secrets.requireSecret(
      GOOGLE_WORKSPACE_SECRET_NAMES.serviceAccountEmail,
      GOOGLE_WORKSPACE_ENV_VARS.serviceAccountEmail,
    ),
    ctx.secrets.requireSecret(
      GOOGLE_WORKSPACE_SECRET_NAMES.serviceAccountPrivateKey,
      GOOGLE_WORKSPACE_ENV_VARS.serviceAccountPrivateKey,
    ),
    ctx.secrets.requireSecret(
      GOOGLE_WORKSPACE_SECRET_NAMES.delegatedAdminEmail,
      GOOGLE_WORKSPACE_ENV_VARS.delegatedAdminEmail,
    ),
    ctx.secrets.getSecret(
      GOOGLE_WORKSPACE_SECRET_NAMES.domain,
      GOOGLE_WORKSPACE_ENV_VARS.domain,
    ),
    ctx.secrets.getSecret(
      GOOGLE_WORKSPACE_SECRET_NAMES.managedGroups,
      GOOGLE_WORKSPACE_ENV_VARS.managedGroups,
    ),
  ])

  const domain =
    normalizeIdentifier(options.domain ?? secretDomain ?? "") ||
    GOOGLE_WORKSPACE_DEFAULT_DOMAIN

  const allMembersGroupEmail =
    normalizeIdentifier(options.allMembersGroupEmail ?? "") ||
    `members@${domain}`

  let managedGroups: string[]
  if (options.managedGroups && options.managedGroups.length > 0) {
    managedGroups = dedupeEmails(options.managedGroups)
  } else if (secretManagedGroups && secretManagedGroups.trim()) {
    managedGroups = parseManagedGroupsConfig(secretManagedGroups)
  } else {
    managedGroups = buildDefaultManagedGroupsForDomain(domain)
  }

  if (managedGroups.length === 0) {
    managedGroups = [allMembersGroupEmail]
  }

  return {
    credentials: {
      serviceAccountEmail: serviceAccountEmail.trim(),
      privateKey,
      delegatedAdminEmail: delegatedAdminEmail.trim(),
    },
    domain,
    allMembersGroupEmail,
    managedGroups,
  }
}

function extractDesiredGroupsForEntry(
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

function resolveRoleForGroup(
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

function expandDesiredEntitlements(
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

function expandProtectedIdentifiers(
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

function resolveItemMembershipTarget(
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

function isAlreadyExistsError(err: unknown): boolean {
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

function isNotFoundError(err: unknown): boolean {
  if (!(err instanceof GoogleWorkspaceApiError)) {
    return false
  }
  return err.status === 404 || err.reason?.toLowerCase() === "notfound"
}

export function createGoogleWorkspaceAdapter(
  options: GoogleWorkspaceAdapterOptions = {},
): AccessAdapter {
  const preserveUserAccounts = options.preserveUserAccounts ?? true
  const baseProtectedIdentifiers =
    options.protectedIdentifiers !== undefined
      ? [...options.protectedIdentifiers]
      : [...GOOGLE_WORKSPACE_DEFAULT_PROTECTED_IDENTIFIERS]
  const protectedRoles =
    options.protectedRoles !== undefined
      ? [...options.protectedRoles]
      : [...GOOGLE_WORKSPACE_DEFAULT_PROTECTED_ROLES]
  const protectedRoleSet = new Set(
    protectedRoles.map((role) => role.trim().toUpperCase()),
  )
  // Re-checked at write time, not only in the diff: the plan may be old, and a
  // removed or demoted owner or break-glass account cannot be restored by the automation.
  const isProtectedTarget = (target: ParsedGroupMembershipId): boolean => {
    const protectedIds = new Set(
      expandProtectedIdentifiers(baseProtectedIdentifiers, [target.groupEmail]),
    )
    return (
      protectedIds.has(normalizeIdentifier(target.memberEmail)) ||
      protectedIds.has(formatGroupMembershipId(target.memberEmail, target.groupEmail))
    )
  }
  const isProtectedAccount = (email: string): boolean =>
    expandProtectedIdentifiers(baseProtectedIdentifiers, []).includes(normalizeIdentifier(email))
  const now = options.now ?? (() => new Date())

  const baseFetch: GoogleWorkspaceFetchLike =
    options.fetchFn ?? ((input, init) => globalThis.fetch(input, init))
  const buildClient = (
    credentials: GoogleServiceAccountCredentials,
    signal?: AbortSignal,
    extraScopes: readonly string[] = [],
  ): GoogleWorkspaceClient =>
    createGoogleWorkspaceClient(credentials, {
      fetchFn: withAbortSignal(baseFetch, signal),
      directoryApiBaseUrl: options.directoryApiBaseUrl,
      tokenUrl: options.tokenUrl,
      scopes: extraScopes.length > 0
        ? [...new Set([...(options.scopes ?? DEFAULT_GOOGLE_WORKSPACE_SCOPES), ...extraScopes])]
        : options.scopes,
      now: () => now().getTime(),
      jwtTtlSeconds: options.jwtTtlSeconds,
      maxPages: options.maxPages,
      pageSize: options.pageSize,
    })

  const privilegedGroups = new Set<string>(GOOGLE_WORKSPACE_PRIVILEGED_GROUPS)
  const isPrivilegedGroupItem = (item: AccessDiffItem): boolean => {
    const target = resolveItemMembershipTarget(item)
    return target !== null && privilegedGroups.has(target.groupEmail)
  }

  const defaultRequiresApproval = (item: AccessDiffItem): boolean => {
    const desiredRole = item.desiredRole?.trim().toUpperCase()
    const currentRole = item.currentRole?.trim().toUpperCase()
    return (
      isPrivilegedGroupItem(item) ||
      desiredRole === "OWNER" ||
      desiredRole === "MANAGER" ||
      (item.action === "revoke" &&
        (currentRole === "OWNER" || currentRole === "MANAGER"))
    )
  }

  const listAccessWithConfig = async (
    config: ResolvedGoogleWorkspaceConfig,
    ctx: AdapterContext,
    extraGroups: readonly string[] = [],
  ): Promise<ActualAccessRecord[]> => {
    const client = buildClient(config.credentials, ctx.signal)
    const records: ActualAccessRecord[] = []
    const seenCompositeIds = new Set<string>()

    // A group a rule names is compared too, so it is not granted again on every run.
    for (const groupEmail of dedupeEmails([...config.managedGroups, ...extraGroups])) {
      const members = await client.listGroupMembers(groupEmail)
      for (const member of members) {
        if (
          typeof member.type === "string" &&
          member.type.trim() &&
          member.type.trim().toUpperCase() !== "USER"
        ) {
          continue
        }

        const memberEmail =
          typeof member.email === "string"
            ? normalizeIdentifier(member.email)
            : ""
        if (!memberEmail) {
          continue
        }

        const compositeId = formatGroupMembershipId(memberEmail, groupEmail)
        if (seenCompositeIds.has(compositeId)) {
          continue
        }
        seenCompositeIds.add(compositeId)

        const groupRole = normalizeGoogleGroupRole(member.role)
        const status = normalizeGoogleMemberStatus(member.status)
        const memberId =
          typeof member.id === "string" && member.id.trim()
            ? member.id.trim()
            : memberEmail

        records.push({
          externalId: `${groupEmail}:${memberId}`,
          email: compositeId,
          role: groupRole,
          status,
          raw: {
            memberEmail,
            groupEmail,
            groupRole,
            memberId,
            ...(member.status !== undefined
              ? { memberStatus: member.status }
              : {}),
            ...(member.type !== undefined ? { memberType: member.type } : {}),
          },
        })
      }
    }

    ctx.logger?.info("Listed Google Workspace group memberships", {
      adapterId: GOOGLE_WORKSPACE_ADAPTER_ID,
      domain: config.domain,
      managedGroupsCount: config.managedGroups.length,
      membershipsCount: records.length,
      preserveUserAccounts,
    })

    return records
  }

  // Re-reads the live account before writing: the plan may be old, and a suspended super
  // admin or break-glass account is not something the automation may cause.
  const suspendAccount = async (
    item: AccessDiffItem,
    config: ResolvedGoogleWorkspaceConfig,
    ctx: AdapterContext,
  ): Promise<ProvisioningResult> => {
    const email = normalizeIdentifier(
      typeof item.metadata?.memberEmail === "string" ? item.metadata.memberEmail : item.identifier,
    )
    const result = (outcome: ProvisioningResult["outcome"], details: string, code?: ProvisioningResultCode): ProvisioningResult => ({
      adapterId: GOOGLE_WORKSPACE_ADAPTER_ID,
      action: item.action,
      identifier: item.identifier,
      outcome,
      ...(code ? { code } : {}),
      details,
    })
    if (!email || parseGroupMembershipId(email)) {
      return result("failed", `Invalid Google Workspace account "${item.identifier}" to suspend.`)
    }
    if (email === normalizeIdentifier(config.credentials.delegatedAdminEmail) || isProtectedAccount(email)) {
      return result("skipped", `Refused: ${email} is a protected Google Workspace account and is never suspended.`, "protected")
    }
    try {
      const client = buildClient(config.credentials, ctx.signal, [GOOGLE_WORKSPACE_USER_WRITE_SCOPE])
      const live = await client.getUser(email)
      if (!live) return result("skipped", `${email} has no Google Workspace account; none is created.`, "absent")
      if (live.isAdmin === true || live.isDelegatedAdmin === true) {
        return result("skipped", `Refused: ${email} is a Google Workspace admin; suspending an admin is manual.`, "protected")
      }
      if (live.suspended === true) return result("skipped", `${email} is already suspended.`)
      await client.suspendUser(email)
      return result("applied", `Suspended the Google Workspace account ${email}. Its mail, Drive and groups stay; reactivate it in Google Admin if needed.`)
    } catch (err) {
      const message = formatErrorDetails(err)
      ctx.logger?.error("Failed to suspend Google Workspace account", {
        adapterId: GOOGLE_WORKSPACE_ADAPTER_ID,
        identifier: item.identifier,
        error: message,
      })
      return result("failed", message)
    }
  }

  const adapter: AccessAdapter = {
    id: GOOGLE_WORKSPACE_ADAPTER_ID,
    displayName: GOOGLE_WORKSPACE_DISPLAY_NAME,
    mode: "automated",
    identityKey: "email",
    requiredSecrets: GOOGLE_WORKSPACE_REQUIRED_SECRETS,
    roles: GOOGLE_WORKSPACE_ROLES,
    isPrivilegedItem: (item) => isPrivilegedGroupItem(item) || isSuperAdminRole(item.desiredRole),
    ruleMetadataLists: ["groups"],
    capabilities: GOOGLE_WORKSPACE_CAPABILITIES,

    async listResources(ctx, resourceOptions = {}) {
      const config = await resolveGoogleWorkspaceConfig(ctx, options)
      const client = buildClient(config.credentials, ctx.signal)
      const groups = await client.listGroups(config.domain)
      const resources = []
      for (const group of groups) {
        const key = typeof group.email === "string" ? normalizeIdentifier(group.email) : ""
        if (!key) continue
        const count = Number.parseInt(String(group.directMembersCount ?? ""), 10)
        resources.push({
          key,
          name: typeof group.name === "string" ? group.name : null,
          description: typeof group.description === "string" && group.description.trim() ? group.description.trim() : null,
          memberCount: Number.isFinite(count) ? count : null,
          ...(resourceOptions.includeMembers
            ? {
                members: (await client.listGroupMembers(key))
                  .filter((member) => typeof member.email === "string" && member.email.trim())
                  .map((member) => ({
                    identifier: normalizeIdentifier(member.email as string),
                    role: normalizeGoogleGroupRole(member.role),
                  })),
              }
            : {}),
        })
      }
      return { kind: "group" as const, resources }
    },

    async listAccess(ctx: AdapterContext): Promise<ActualAccessRecord[]> {
      const config = await resolveGoogleWorkspaceConfig(ctx, options)
      return listAccessWithConfig(config, ctx)
    },

    async dryRunDiff(
      desired: DesiredEntitlement[],
      ctx: AdapterContext,
    ): Promise<AccessDiff> {
      const config = await resolveGoogleWorkspaceConfig(ctx, options)
      // A suspended account joins no group, so its memberships are planned for removal.
      const toSuspend = desired.filter((entry) => isSuspendedRole(entry.targetRole))
      const expandedDesired = expandDesiredEntitlements(
        desired.filter((entry) => !isSuspendedRole(entry.targetRole)),
        config.allMembersGroupEmail,
        preserveUserAccounts,
      )
      const desiredGroups = expandedDesired
        .map((entry) => (typeof entry.metadata?.groupEmail === "string" ? entry.metadata.groupEmail : ""))
        .filter(Boolean)
      const actual = await listAccessWithConfig(config, ctx, desiredGroups)

      // A group owner or manager the rules give that group (a department head in their
      // department's group) has the access they should have. Their higher group role is kept:
      // it is never demoted automatically, and it is not listed as protected.
      const liveRoles = new Map<string, GoogleGroupMemberRole>()
      for (const record of actual) {
        if (record.email && record.status !== "inactive") liveRoles.set(record.email, normalizeGoogleGroupRole(record.role))
      }
      for (const entry of expandedDesired) {
        const live = entry.email ? liveRoles.get(entry.email) : undefined
        if (live && ROLE_PRIORITY[live] > ROLE_PRIORITY[normalizeGoogleGroupRole(entry.targetRole)]) {
          entry.targetRole = live
        }
      }

      const knownGroups = new Set<string>(config.managedGroups)
      for (const record of actual) {
        const parsed = record.email
          ? parseGroupMembershipId(record.email)
          : null
        if (parsed) {
          knownGroups.add(parsed.groupEmail)
        }
      }

      const expandedProtectedIds = expandProtectedIdentifiers(
        baseProtectedIdentifiers,
        [...knownGroups],
      )

      const diff = computeAccessDiff({
        adapterId: GOOGLE_WORKSPACE_ADAPTER_ID,
        identityKey: adapter.identityKey,
        desired: expandedDesired,
        actual,
        protectedIdentifiers: expandedProtectedIds,
        protectedRoles,
        bulkRevokeApprovalThreshold: options.bulkRevokeApprovalThreshold,
        now,
        requiresApproval: options.requiresApproval ?? defaultRequiresApproval,
      })

      // Accounts are created and reactivated by hand, never by the automation. A member the
      // rules give access whose account is suspended or does not exist gets a task of its own
      // ("Reactivate", "Create"), and their group memberships are left out of the plan until then.
      // A member without a club email stays unmatched: the task there is to add the address.
      const client = buildClient(config.credentials, ctx.signal)
      // Without the user list (a read error), accounts that may not exist are not judged, and
      // suspended ones are still known from their group memberships.
      let users: Map<string, GoogleDirectoryUser> | null = new Map()
      try {
        for (const user of await client.listUsers(config.domain)) {
          if (typeof user.primaryEmail === "string") users.set(normalizeIdentifier(user.primaryEmail), user)
        }
      } catch (err) {
        users = null
        ctx.logger?.warn("Could not list Google Workspace users; account tasks may be incomplete", {
          adapterId: GOOGLE_WORKSPACE_ADAPTER_ID,
          error: formatErrorDetails(err),
        })
      }
      const suspendedInGroups = new Set<string>()
      for (const record of actual) {
        const parsed = record.status === "inactive" && record.email ? parseGroupMembershipId(record.email) : null
        if (parsed) suspendedInGroups.add(parsed.memberEmail)
      }
      const accountTasks = new Map<string, AccessDiffItem>()
      for (const entry of desired) {
        if (isSuspendedRole(entry.targetRole)) continue
        const email = typeof entry.email === "string" ? normalizeIdentifier(entry.email) : ""
        if (!email || parseGroupMembershipId(email) || accountTasks.has(email)) continue
        const user = users?.get(email)
        const suspended = user?.suspended === true || suspendedInGroups.has(email)
        const noAccount = users !== null && !user
        if (!suspended && !noAccount) continue
        accountTasks.set(email, {
          action: "manual_task",
          memberId: entry.memberId,
          identifier: email,
          currentRole: suspended ? GOOGLE_WORKSPACE_SUSPENDED_ROLE : GOOGLE_WORKSPACE_NO_ACCOUNT_ROLE,
          desiredRole: "MEMBER",
          reason: suspended
            ? `Reactivate ${email} in Google Admin (Users → Reactivate): the rules give it access`
            : `Create ${email} in Google Admin: the rules give it access and it has no account`,
          requiresApproval: true,
          metadata: { originalAction: "update", memberEmail: email, accountAction: suspended ? "reactivate" : "create" },
        })
      }
      if (accountTasks.size > 0) {
        diff.toGrant = diff.toGrant.filter((item) => {
          const target = resolveItemMembershipTarget(item)
          return !target || !accountTasks.has(target.memberEmail)
        })
        diff.manualTasks.push(...accountTasks.values())
      }

      // Super admin is an account role, not a group role: ask a person to grant it when the
      // rules want it and the account does not have it. Taking it away is always by hand.

      // Suspension is planned for approval, never run automatically. Super admins, the account
      // the automation acts as and protected accounts are never suspended.
      for (const entry of toSuspend) {
        const email = typeof entry.email === "string" ? normalizeIdentifier(entry.email) : ""
        if (!email || parseGroupMembershipId(email)) continue
        const markProtected = () => {
          if (!diff.protectedSkipped.includes(email)) diff.protectedSkipped.push(email)
        }
        if (email === normalizeIdentifier(config.credentials.delegatedAdminEmail) || isProtectedAccount(email)) {
          markProtected()
          continue
        }
        const user = users ? (users.get(email) ?? null) : await client.getUser(email)
        if (!user) continue // No account: nothing to suspend, and none is created.
        if (user.suspended === true) {
          diff.unchangedCount += 1
          continue
        }
        if (user.isAdmin === true || user.isDelegatedAdmin === true) {
          markProtected()
          continue
        }
        diff.toUpdate.push({
          action: "update",
          memberId: entry.memberId,
          identifier: email,
          currentRole: "MEMBER",
          desiredRole: GOOGLE_WORKSPACE_SUSPENDED_ROLE,
          reason: `Suspend the Google Workspace account ${email}`,
          requiresApproval: true,
          metadata: { accountAction: "suspend", memberEmail: email },
        })
      }
      for (const entry of desired) {
        const email = typeof entry.email === "string" ? normalizeIdentifier(entry.email) : ""
        if (!email || !isSuperAdminRole(entry.targetRole) || parseGroupMembershipId(email)) continue
        const user = await client.getUser(email)
        if (user?.isAdmin === true) continue
        diff.manualTasks.push({
          action: "manual_task",
          memberId: entry.memberId,
          identifier: email,
          desiredRole: GOOGLE_WORKSPACE_SUPER_ADMIN_ROLE,
          currentRole: user ? (user.isDelegatedAdmin ? "DELEGATED_ADMIN" : "USER") : undefined,
          reason: user
            ? `Make ${email} a super admin in Google Admin (Account → Admin roles)`
            : `Create ${email} in Google Admin, then make it a super admin`,
          requiresApproval: true,
          metadata: { originalAction: "grant", memberEmail: email },
        })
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
          adapterId: GOOGLE_WORKSPACE_ADAPTER_ID,
          action: item.action,
          identifier: item.identifier,
          outcome: "skipped",
          details:
            "Dry-run mode enabled; no Google Workspace group membership changes performed.",
        }))
      }

      const config = await resolveGoogleWorkspaceConfig(ctx, options)
      const client = buildClient(config.credentials, ctx.signal)
      const results: ProvisioningResult[] = []

      for (const item of items) {
        if (isSuspendItem(item)) {
          results.push(await suspendAccount(item, config, ctx))
          continue
        }
        const target = resolveItemMembershipTarget(item)
        if (!target) {
          results.push({
            adapterId: GOOGLE_WORKSPACE_ADAPTER_ID,
            action: item.action,
            identifier: item.identifier,
            outcome: "failed",
            details: `Invalid Google Workspace group membership identifier "${item.identifier}". Expected "<memberEmail>|<groupEmail>".`,
          })
          continue
        }

        const role = normalizeGoogleGroupRole(item.desiredRole)
        const isUpdate = item.action === "update"

        if (isUpdate && isProtectedTarget(target)) {
          results.push({
            adapterId: GOOGLE_WORKSPACE_ADAPTER_ID,
            action: item.action,
            identifier: item.identifier,
            outcome: "skipped",
            code: "protected",
            details: `Refused: ${target.memberEmail} is a protected Google Workspace account; its role is changed by hand.`,
          })
          continue
        }

        try {
          if (isUpdate) {
            // The live role decides, not the role recorded when the plan was made.
            const live = await client.getGroupMember(target.groupEmail, target.memberEmail)
            if (!live) {
              results.push({
                adapterId: GOOGLE_WORKSPACE_ADAPTER_ID,
                action: item.action,
                identifier: item.identifier,
                outcome: "skipped",
                code: "absent",
                details: `${target.memberEmail} is not a member of Google Group ${target.groupEmail}, so there is no role to change.`,
              })
              continue
            }
            if (protectedRoleSet.has((live.role ?? "").trim().toUpperCase())) {
              results.push({
                adapterId: GOOGLE_WORKSPACE_ADAPTER_ID,
                action: item.action,
                identifier: item.identifier,
                outcome: "skipped",
                code: "protected",
                details: `Refused: ${target.memberEmail} is ${live.role} of ${target.groupEmail}; its role is changed by hand.`,
              })
              continue
            }
            await client.updateGroupMember(
              target.groupEmail,
              target.memberEmail,
              role,
            )
            results.push({
              adapterId: GOOGLE_WORKSPACE_ADAPTER_ID,
              action: item.action,
              identifier: item.identifier,
              outcome: "applied",
              details: `Updated ${target.memberEmail} role to ${role} in Google Group ${target.groupEmail}.`,
            })
          } else {
            await client.addGroupMember(
              target.groupEmail,
              target.memberEmail,
              role,
            )
            results.push({
              adapterId: GOOGLE_WORKSPACE_ADAPTER_ID,
              action: item.action,
              identifier: item.identifier,
              outcome: "applied",
              details: `Added ${target.memberEmail} (${role}) to Google Group ${target.groupEmail}.`,
            })
          }
        } catch (err) {
          if (!isUpdate && isAlreadyExistsError(err)) {
            results.push({
              adapterId: GOOGLE_WORKSPACE_ADAPTER_ID,
              action: item.action,
              identifier: item.identifier,
              outcome: "skipped",
              details: `${target.memberEmail} is already a member of Google Group ${target.groupEmail} (HTTP 409 treated idempotently).`,
            })
            continue
          }

          const message = formatErrorDetails(err)
          ctx.logger?.error("Failed to grant Google Workspace group membership", {
            adapterId: GOOGLE_WORKSPACE_ADAPTER_ID,
            identifier: item.identifier,
            memberEmail: target.memberEmail,
            groupEmail: target.groupEmail,
            error: message,
          })
          results.push({
            adapterId: GOOGLE_WORKSPACE_ADAPTER_ID,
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
          adapterId: GOOGLE_WORKSPACE_ADAPTER_ID,
          action: item.action,
          identifier: item.identifier,
          outcome: "skipped",
          details:
            "Dry-run mode enabled; no Google Workspace group membership revocations performed.",
        }))
      }

      const config = await resolveGoogleWorkspaceConfig(ctx, options)
      const client = buildClient(config.credentials, ctx.signal)
      const results: ProvisioningResult[] = []

      for (const item of items) {
        const target = resolveItemMembershipTarget(item)
        if (!target) {
          results.push({
            adapterId: GOOGLE_WORKSPACE_ADAPTER_ID,
            action: item.action,
            identifier: item.identifier,
            outcome: "failed",
            details: `Invalid Google Workspace group membership identifier "${item.identifier}". Expected "<memberEmail>|<groupEmail>".`,
          })
          continue
        }

        // TBC rulebook: revokeAccess removes ONLY Google Group memberships.
        // While preserveUserAccounts is true (default), Google Workspace user
        // email accounts are NEVER suspended or deleted.
        const preserveAccountForItem =
          item.metadata?.preserveUserAccounts !== undefined
            ? item.metadata.preserveUserAccounts !== false
            : preserveUserAccounts

        if (isProtectedTarget(target)) {
          results.push({
            adapterId: GOOGLE_WORKSPACE_ADAPTER_ID,
            action: item.action,
            identifier: item.identifier,
            outcome: "skipped",
            code: "protected",
            details: `Refused: ${target.memberEmail} is a protected Google Workspace account.`,
          })
          continue
        }

        try {
          const live = await client.getGroupMember(target.groupEmail, target.memberEmail)
          if (!live) {
            results.push({
              adapterId: GOOGLE_WORKSPACE_ADAPTER_ID,
              action: item.action,
              identifier: item.identifier,
              outcome: "skipped",
              code: "absent",
              details: `${target.memberEmail} is not a member of Google Group ${target.groupEmail}.`,
            })
            continue
          }
          if (protectedRoleSet.has((live.role ?? "").trim().toUpperCase())) {
            results.push({
              adapterId: GOOGLE_WORKSPACE_ADAPTER_ID,
              action: item.action,
              identifier: item.identifier,
              outcome: "skipped",
              code: "protected",
              details: `Refused: ${target.memberEmail} is ${live.role} of ${target.groupEmail}; removal is manual.`,
            })
            continue
          }

          await client.removeGroupMember(target.groupEmail, target.memberEmail)
          results.push({
            adapterId: GOOGLE_WORKSPACE_ADAPTER_ID,
            action: item.action,
            identifier: item.identifier,
            outcome: "applied",
            details: preserveAccountForItem
              ? `Removed ${target.memberEmail} from Google Group ${target.groupEmail} (Google Workspace email account preserved).`
              : `Removed ${target.memberEmail} from Google Group ${target.groupEmail} (group-only revocation executed; user account lifecycle not modified).`,
          })
        } catch (err) {
          if (isNotFoundError(err)) {
            results.push({
              adapterId: GOOGLE_WORKSPACE_ADAPTER_ID,
              action: item.action,
              identifier: item.identifier,
              outcome: "skipped",
              code: "absent",
              details: `${target.memberEmail} is not a member of Google Group ${target.groupEmail} (HTTP 404 treated idempotently).`,
            })
            continue
          }

          const message = formatErrorDetails(err)
          ctx.logger?.error(
            "Failed to revoke Google Workspace group membership",
            {
              adapterId: GOOGLE_WORKSPACE_ADAPTER_ID,
              identifier: item.identifier,
              memberEmail: target.memberEmail,
              groupEmail: target.groupEmail,
              error: message,
            },
          )
          results.push({
            adapterId: GOOGLE_WORKSPACE_ADAPTER_ID,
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
        const config = await resolveGoogleWorkspaceConfig(ctx, options)
        const client = buildClient(config.credentials, ctx.signal)
        const group = await client.getGroup(config.allMembersGroupEmail)
        const groupLabel = group.email ?? config.allMembersGroupEmail
        return {
          ok: true,
          details: `Authenticated via Domain-Wide Delegation (${config.credentials.delegatedAdminEmail}); verified group ${groupLabel} (${config.managedGroups.length} managed groups configured, preserveUserAccounts=${preserveUserAccounts}).`,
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

export const googleWorkspaceAdapter: AccessAdapter =
  createGoogleWorkspaceAdapter()
