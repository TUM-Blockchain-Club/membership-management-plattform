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

export interface ProvisioningResult {
  adapterId: AdapterId
  action: AccessDiffAction
  identifier: string
  outcome: ProvisioningOutcome
  details?: string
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
}

export interface AdapterHealthCheckResult {
  ok: boolean
  details?: string
}

export interface AdapterMetadata {
  id: AdapterId
  displayName: string
  mode: AdapterMode
  identityKey: IdentityKey
  requiredSecrets: readonly SecretRequirement[]
  capabilities: AdapterCapabilities
}

export interface AccessAdapter {
  readonly id: AdapterId
  readonly displayName: string
  readonly mode: AdapterMode
  readonly identityKey: IdentityKey
  readonly requiredSecrets: readonly SecretRequirement[]
  readonly capabilities: AdapterCapabilities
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
