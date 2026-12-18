export type AdapterId = string

export const ADAPTER_ID_PATTERN = /^[a-z0-9][a-z0-9-]{1,63}$/

export function isValidAdapterId(id: string): boolean {
  return typeof id === "string" && ADAPTER_ID_PATTERN.test(id)
}

export type AdapterMode = "automated" | "hybrid" | "manual"

export type IdentityKey = "email" | "externalHandle"

export interface SecretRequirement {
  name: string
  description: string
  envVar?: string
  required?: boolean
}

export interface AdapterCapabilities {
  canList: boolean
  canGrant: boolean
  canRevoke: boolean
  canUpdateRole: boolean
  supportsDryRun: boolean
}

export interface DesiredEntitlement {
  memberId: number
  email: string
  externalHandle?: string
  targetRole: string
  metadata?: Record<string, unknown>
}

export type ActualAccessStatus = "active" | "pending_invite" | "inactive"

export interface ActualAccessRecord {
  externalId: string
  email?: string
  externalHandle?: string
  role: string
  status: ActualAccessStatus
  raw?: Record<string, unknown>
}

export type AccessDiffAction = "grant" | "revoke" | "update" | "manual_task"

export interface AccessDiffItem {
  action: AccessDiffAction
  memberId?: number
  identifier: string
  externalId?: string
  currentRole?: string
  desiredRole?: string
  reason: string
  requiresApproval?: boolean
  metadata?: Record<string, unknown>
}

export interface UnmappedIdentity {
  memberId: number
  email: string
  missingField: IdentityKey
  reason: string
}

export interface AccessDiff {
  adapterId: AdapterId
  generatedAt: string
  toGrant: AccessDiffItem[]
  toRevoke: AccessDiffItem[]
  toUpdate: AccessDiffItem[]
  manualTasks: AccessDiffItem[]
  unchangedCount: number
  unmappedIdentities: UnmappedIdentity[]
  protectedSkipped: string[]
}

export type ProvisioningOutcome =
  | "applied"
  | "queued_manual"
  | "skipped"
  | "failed"

/**
 * Machine-readable reason for a `skipped` or `failed` outcome. The run log stores
 * only this code, never `details`, which can contain API response text.
 */
export type ProvisioningResultCode =
  | "absent"
  | "protected"
  | "protected_list_missing"
  | "timeout"
  /** The platform refused the request as invalid (HTTP 4xx other than below). */
  | "platform_rejected"
  /** The platform refused our credentials (HTTP 401/403). */
  | "platform_denied"
  /** The platform does not know the account or resource (HTTP 404). */
  | "platform_not_found"
  /** The platform failed (HTTP 5xx). */
  | "platform_error"
  | "rate_limited"
  /** The member can open every collection, so one collection cannot be taken away. */
  | "access_all"
  /** A shared login's collection holds other items too, so access would expose them. */
  | "shared_collection"
  | "adapter_failed"

export interface ProvisioningResult {
  adapterId: AdapterId
  action: AccessDiffAction
  identifier: string
  outcome: ProvisioningOutcome
  details?: string
  code?: ProvisioningResultCode
}

export interface SecretProvider {
  getSecret(name: string, envVar?: string): Promise<string | null>
  requireSecret(name: string, envVar?: string): Promise<string>
  hasSecret(name: string, envVar?: string): Promise<boolean>
}

export interface AdapterLogger {
  info: (msg: string, meta?: Record<string, unknown>) => void
  warn: (msg: string, meta?: Record<string, unknown>) => void
  error: (msg: string, meta?: Record<string, unknown>) => void
}

export interface AdapterContext {
  secrets: SecretProvider
  dryRun?: boolean
  logger?: AdapterLogger
  /**
   * Cancels the adapter's HTTP requests. Writes must be bounded with this, not with a
   * Promise.race timeout, which lets the request carry on after the caller gives up.
   */
  signal?: AbortSignal
}

export interface AdapterHealthCheckResult {
  ok: boolean
  details?: string
}

/**
 * A role a rule may assign on a platform. `id` is the exact `target_role` text
 * stored in `access_provisioning_rules`, including its casing.
 */
export interface AdapterRole {
  id: string
  label: string
  /** Admin- or owner-level access. The rulebook warns before assigning it. */
  privileged: boolean
  /** Listed for completeness but not assignable now; the rulebook greys it out and shows `note`. */
  disabled?: boolean
  note?: string
}

/** Metadata arrays that rules can set and that an adapter reads. */
export type RuleMetadataListKey = "groups" | "teams" | "collections" | "teamspaces"

export interface AdapterResource {
  key: string
  name?: string | null
  description?: string | null
  memberCount?: number | null
  /** Only with `includeMembers`. Email for Google groups, login for GitHub teams. */
  members?: { identifier: string; role?: string | null }[]
}

export interface AdapterResourceSnapshot {
  kind: "group" | "team" | "collection" | "teamspace"
  resources: AdapterResource[]
}

export interface AdapterMetadata {
  id: AdapterId
  displayName: string
  mode: AdapterMode
  identityKey: IdentityKey
  requiredSecrets: readonly SecretRequirement[]
  capabilities: AdapterCapabilities
  roles: readonly AdapterRole[]
  ruleMetadataLists: readonly RuleMetadataListKey[]
}

/** See AccessAdapter.derivedFrom. */
export interface DerivedAccess {
  platformId: AdapterId
  role: string
  /** Source roles that give no access here (a suspended Google account gives no Pitch). */
  exceptRoles?: readonly string[]
}

export interface AccessAdapter {
  readonly id: AdapterId
  readonly displayName: string
  readonly mode: AdapterMode
  readonly identityKey: IdentityKey
  readonly requiredSecrets: readonly SecretRequirement[]
  readonly capabilities: AdapterCapabilities
  /**
   * Every role a rule may assign. Owner roles are left out on purpose: the
   * engine could grant them but never revoke them. GitHub `admin` stays
   * because the seeded rules assign it.
   */
  readonly roles: readonly AdapterRole[]
  /** Metadata arrays this adapter reads from rules, e.g. Google groups. */
  readonly ruleMetadataLists?: readonly RuleMetadataListKey[]
  /**
   * When set, rules on this platform may only name these seats (governance roles) or a
   * single member. Every other row of the Rules tab is read-only for it.
   */
  readonly ruleSeats?: readonly string[]
  /**
   * Access that follows another platform instead of rules of its own: everyone with a
   * role on `platformId` gets `role` here. Such a platform has no rules to edit.
   */
  readonly derivedFrom?: DerivedAccess
  /**
   * Reads the resources rules can list (Google groups, GitHub teams) and, when asked,
   * who is in each. Read-only. The rulebook offers them in its pickers.
   */
  listResources?(ctx: AdapterContext, options?: { includeMembers?: boolean }): Promise<AdapterResourceSnapshot>
  /**
   * Privileged access the role flag cannot express, e.g. membership of a
   * board-only Google group with the plain MEMBER role. Such changes always need
   * approval, and nobody may approve one that gives this access to themselves.
   */
  isPrivilegedItem?(item: AccessDiffItem): boolean
  listAccess(ctx: AdapterContext): Promise<ActualAccessRecord[]>
  dryRunDiff(
    desired: DesiredEntitlement[],
    ctx: AdapterContext,
  ): Promise<AccessDiff>
  grantAccess(
    items: AccessDiffItem[],
    ctx: AdapterContext,
  ): Promise<ProvisioningResult[]>
  revokeAccess(
    items: AccessDiffItem[],
    ctx: AdapterContext,
  ): Promise<ProvisioningResult[]>
  healthCheck?(ctx: AdapterContext): Promise<AdapterHealthCheckResult>
}
