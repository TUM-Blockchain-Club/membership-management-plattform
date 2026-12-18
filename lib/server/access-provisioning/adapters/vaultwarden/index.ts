import { createHash } from "node:crypto"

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

export type VaultwardenFetchLike = (
  input: string,
  init?: RequestInit,
) => Promise<Response>

export type VaultwardenApiMode = "native" | "public"

export const VAULTWARDEN_ADAPTER_ID = "vaultwarden"
export const VAULTWARDEN_DISPLAY_NAME = "Vaultwarden (Role-Scoped Collections)"

export const VAULTWARDEN_SECRET_NAMES = {
  baseUrl: "vaultwarden.base_url",
  clientId: "vaultwarden.client_id",
  clientSecret: "vaultwarden.client_secret",
  organizationId: "vaultwarden.organization_id",
} as const

export const VAULTWARDEN_ENV_VARS = {
  baseUrl: "VAULTWARDEN_BASE_URL",
  clientId: "VAULTWARDEN_CLIENT_ID",
  clientSecret: "VAULTWARDEN_CLIENT_SECRET",
  organizationId: "VAULTWARDEN_ORGANIZATION_ID",
} as const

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

export const VAULTWARDEN_DEFAULT_PROTECTED_IDENTIFIERS = [
  "it@tum-blockchain.com",
] as const

export const VAULTWARDEN_DEFAULT_PROTECTED_ROLES = ["owner"] as const

const VAULTWARDEN_APPROVAL_ROLES = new Set(["owner", "admin"])
const TOKEN_REFRESH_BUFFER_MS = 60_000
const DEFAULT_TOKEN_LIFETIME_SECONDS = 3600

export type VaultwardenMemberRole =
  | "owner"
  | "admin"
  | "user"
  | "manager"
  | "custom"

export type VaultwardenCollectionRole =
  | "member"
  | "read_only"
  | "manage"
  | "owner"

export interface VaultwardenCollectionAssignment {
  id: string
  readOnly: boolean
  hidePasswords: boolean
  manage: boolean
}

export interface VaultwardenPublicMember {
  id: string
  userId?: string | null
  name?: string | null
  email: string
  type: number
  status: number
  accessAll?: boolean
  externalId?: string | null
  resetPasswordEnrolled?: boolean
  twoFactorEnabled?: boolean
  collections?: Array<{
    id: string
    readOnly?: boolean
    hidePasswords?: boolean
    manage?: boolean
  }>
  groups?: string[]
  [key: string]: unknown
}

export interface VaultwardenPublicCollection {
  id: string
  externalId?: string | null
  name?: string | null
  groups?: Array<{
    id: string
    readOnly?: boolean
    hidePasswords?: boolean
    manage?: boolean
  }>
  [key: string]: unknown
}

export interface VaultwardenAdapterOptions {
  fetchFn?: VaultwardenFetchLike
  protectedIdentifiers?: readonly string[]
  protectedRoles?: readonly string[]
  bulkRevokeApprovalThreshold?: number
  defaultMemberRole?: VaultwardenMemberRole
  now?: () => Date
}

export interface VaultwardenCollectionHelperOptions {
  fetchFn?: VaultwardenFetchLike
  now?: () => Date
  includeAccessAllMembers?: boolean
}

export interface VaultwardenGrantCollectionOptions {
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

export interface VaultwardenRevokeCollectionOptions {
  fetchFn?: VaultwardenFetchLike
  adapterId?: string
  protectedIdentifiers?: readonly string[]
  protectedRoles?: readonly string[]
  now?: () => Date
}

/**
 * A Manager who may open and manage every collection (Vaultwarden's access_all), not
 * only the collections assigned to them. Admins and owners always have it.
 */
export const VAULTWARDEN_MANAGER_ALL_ROLE = "manager_all_collections"

// Organization member types from mapVaultwardenRoleToMemberType. Owner is protected and custom needs per-permission setup, so rules cannot assign either.
export const VAULTWARDEN_ROLES: readonly AdapterRole[] = [
  { id: "user", label: "User", privileged: false },
  { id: "manager", label: "Manager", privileged: true },
  { id: VAULTWARDEN_MANAGER_ALL_ROLE, label: "Manager, every collection", privileged: true },
  { id: "admin", label: "Admin", privileged: true },
]

// Collection access levels from normalizeCollectionDesiredRole.
export const VAULTWARDEN_COLLECTION_ROLES: readonly AdapterRole[] = [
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
  /**
   * The collection holds one shared login and nothing else. Grants are refused while it
   * holds more items, so access to it never exposes other passwords (native API only).
   */
  dedicatedCollection?: boolean
  now?: () => Date
  requiresApproval?: (item: AccessDiffItem) => boolean
  extraHealthCheck?: (
    ctx: AdapterContext,
    collectionId: string,
  ) => Promise<AdapterHealthCheckResult | null>
}

interface VaultwardenCredentials {
  baseUrl: string
  clientId: string
  clientSecret: string
  organizationId?: string
  apiMode: VaultwardenApiMode
}

interface TokenResponsePayload {
  access_token?: unknown
  expires_in?: unknown
  token_type?: unknown
  error?: unknown
  error_description?: unknown
}

interface ProfileOrganizationSummary {
  id?: unknown
  name?: unknown
  type?: unknown
  status?: unknown
}

interface VaultwardenApiClient {
  listRawMembers(ctx: AdapterContext): Promise<VaultwardenPublicMember[]>
  listCollections(ctx: AdapterContext): Promise<VaultwardenPublicCollection[]>
  inviteMember(
    ctx: AdapterContext,
    payload: {
      email: string
      type: number
      accessAll: boolean
      collections: VaultwardenCollectionAssignment[]
      externalId?: string | null
    },
  ): Promise<VaultwardenPublicMember | null>
  updateMember(
    ctx: AdapterContext,
    memberId: string,
    payload: {
      type: number
      accessAll: boolean
      collections: VaultwardenCollectionAssignment[]
      groups?: string[]
      externalId?: string | null
    },
  ): Promise<VaultwardenPublicMember | null>
  deleteMember(ctx: AdapterContext, memberId: string): Promise<void>
  /** Items in a collection, or null where the API cannot tell (Bitwarden Public API). */
  countCollectionItems(ctx: AdapterContext, collectionId: string): Promise<number | null>
}

const VAULTWARDEN_CAPABILITIES: AdapterCapabilities = {
  canList: true,
  canGrant: true,
  canRevoke: true,
  canUpdateRole: true,
  supportsDryRun: true,
}

export class VaultwardenApiError extends Error {
  readonly status: number
  readonly retryAfterSeconds?: number
  readonly responseBody?: string

  constructor(
    message: string,
    details: {
      status: number
      retryAfterSeconds?: number
      responseBody?: string
    },
  ) {
    super(message)
    this.name = "VaultwardenApiError"
    this.status = details.status
    this.retryAfterSeconds = details.retryAfterSeconds
    this.responseBody = details.responseBody
    Object.setPrototypeOf(this, new.target.prototype)
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function parseOptionalInt(value: string | null): number | undefined {
  if (!value) {
    return undefined
  }
  const parsed = Number.parseInt(value, 10)
  return Number.isFinite(parsed) ? parsed : undefined
}

async function readResponseTextSafe(response: Response): Promise<string> {
  try {
    return await response.text()
  } catch {
    return ""
  }
}

async function readJsonOptional(response: Response): Promise<unknown> {
  const text = await readResponseTextSafe(response)
  const trimmed = text.trim()
  if (!trimmed) {
    return null
  }
  try {
    return JSON.parse(trimmed) as unknown
  } catch {
    return null
  }
}

function extractApiErrorMessage(bodyText: string, fallback: string): string {
  const trimmed = bodyText.trim()
  if (!trimmed) {
    return fallback
  }
  try {
    const parsed: unknown = JSON.parse(trimmed)
    if (isRecord(parsed)) {
      if (
        typeof parsed.error_description === "string" &&
        parsed.error_description.trim()
      ) {
        return parsed.error_description.trim()
      }
      if (typeof parsed.message === "string" && parsed.message.trim()) {
        return parsed.message.trim()
      }
      if (typeof parsed.Message === "string" && parsed.Message.trim()) {
        return parsed.Message.trim()
      }
      if (typeof parsed.error === "string" && parsed.error.trim()) {
        return parsed.error.trim()
      }
      if (
        isRecord(parsed.error) &&
        typeof parsed.error.message === "string" &&
        parsed.error.message.trim()
      ) {
        return parsed.error.message.trim()
      }
    }
  } catch {
    // Non-JSON error body; fall back to raw snippet.
  }
  return trimmed.slice(0, 300)
}

function buildVaultwardenApiError(
  method: string,
  url: string,
  response: Response,
  bodyText: string,
): VaultwardenApiError {
  const retryAfterSeconds = parseOptionalInt(
    response.headers.get("retry-after"),
  )
  const apiMessage = extractApiErrorMessage(
    bodyText,
    response.statusText || `HTTP ${response.status}`,
  )
  const rateLimitNote =
    response.status === 429
      ? retryAfterSeconds !== undefined
        ? ` (rate limited; retry after ${retryAfterSeconds}s)`
        : " (rate limited)"
      : ""
  const publicApiNote =
    response.status === 404 && url.includes("/public/")
      ? " (note: upstream Vaultwarden does not ship all Bitwarden Organization Public API endpoints; use a Personal API Key with client_id user.<uuid> for native Vaultwarden API access)"
      : ""

  return new VaultwardenApiError(
    `Vaultwarden API ${method} ${url} failed with HTTP ${response.status}: ${apiMessage}${rateLimitNote}${publicApiNote}`,
    {
      status: response.status,
      retryAfterSeconds,
      responseBody: bodyText || undefined,
    },
  )
}

/**
 * A short code for a failed write, stored in the run log in place of the API response
 * (which may contain platform text). The dashboard turns it into a sentence.
 */
export function vaultwardenErrorCode(err: unknown): ProvisioningResultCode {
  if (!(err instanceof VaultwardenApiError)) return "adapter_failed"
  if (err.status === 429) return "rate_limited"
  if (err.status === 401 || err.status === 403) return "platform_denied"
  if (err.status === 404) return "platform_not_found"
  if (err.status >= 500) return "platform_error"
  return "platform_rejected"
}

function formatErrorDetails(err: unknown): string {
  if (err instanceof VaultwardenApiError) {
    return err.message
  }
  if (err instanceof Error) {
    return err.message
  }
  return String(err)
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
    case VAULTWARDEN_MANAGER_ALL_ROLE:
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

function normalizeCollectionAssignment(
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

function normalizeCollections(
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

function extractRequestedCollections(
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

function mergeCollections(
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

function resolveCollectionAssignmentForItem(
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

const BITWARDEN_CIPHER_STRING_PATTERN =
  /^[0-8]\.[A-Za-z0-9+/=]+\|[A-Za-z0-9+/=]+(?:\|[A-Za-z0-9+/=]+)?$/

function isBitwardenCipherString(value: string): boolean {
  return BITWARDEN_CIPHER_STRING_PATTERN.test(value.trim())
}

function normalizeCollectionDesiredRole(role: string): string {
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

function deriveCollectionMemberRole(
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

const NATIVE_DEVICE_NAME = "tbc-access-provisioning"
const NATIVE_DEVICE_TYPE = "21" // Bitwarden SDK / automated client

export function detectVaultwardenApiMode(
  clientId: string,
): VaultwardenApiMode {
  return clientId.trim().toLowerCase().startsWith("user.") ? "native" : "public"
}

export function deriveVaultwardenDeviceIdentifier(clientId: string): string {
  const hex = createHash("sha256")
    .update(`tbc-access-provisioning:${clientId.trim().toLowerCase()}`)
    .digest("hex")
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`
}

function resolveMemberAccessAll(member: VaultwardenPublicMember): boolean {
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

const MANAGE_ALL_COLLECTIONS = {
  editAnyCollection: true,
  deleteAnyCollection: true,
  createNewCollections: true,
} as const

/**
 * Vaultwarden has no Custom role. It stores a Manager and reports it as Custom (type 4),
 * with the three collection permissions set when the Manager may manage every
 * collection; a write of type 4 is stored as Manager again. Read as a Manager here, a
 * member the rules make a Manager matches instead of showing "Custom → Manager" after
 * every run.
 */
function normalizeNativeMember(member: VaultwardenPublicMember): VaultwardenPublicMember {
  if (mapVaultwardenMemberTypeToRole(member.type) !== "custom") return member
  const permissions = isRecord(member.permissions) ? member.permissions : {}
  const accessAll =
    typeof member.accessAll === "boolean"
      ? member.accessAll
      : Object.keys(MANAGE_ALL_COLLECTIONS).every((key) => permissions[key] === true)
  return { ...member, type: 3, accessAll }
}

/**
 * The type and permissions of a native write. A Manager who may manage every
 * collection can only be written the way Vaultwarden's web vault writes one: as
 * Custom with the three collection permissions. A plain type 3 would drop that access.
 */
function nativeTypeAndPermissions(
  type: number,
  accessAll: boolean,
): { type: number; permissions: Record<string, boolean> } {
  if ((type === 3 || type === 4) && accessAll) {
    return { type: 4, permissions: { ...MANAGE_ALL_COLLECTIONS } }
  }
  return { type: type === 4 ? 3 : type, permissions: {} }
}

function normalizeBaseUrl(rawBaseUrl: string): string {
  const trimmed = rawBaseUrl.trim().replace(/\/+$/, "")
  if (!trimmed) {
    throw new Error("Vaultwarden base_url secret must be non-empty.")
  }
  return trimmed
}

async function resolveVaultwardenCredentials(
  ctx: AdapterContext,
): Promise<VaultwardenCredentials> {
  const [rawBaseUrl, rawClientId, rawClientSecret, rawOrganizationId] =
    await Promise.all([
      ctx.secrets.requireSecret(
        VAULTWARDEN_SECRET_NAMES.baseUrl,
        VAULTWARDEN_ENV_VARS.baseUrl,
      ),
      ctx.secrets.requireSecret(
        VAULTWARDEN_SECRET_NAMES.clientId,
        VAULTWARDEN_ENV_VARS.clientId,
      ),
      ctx.secrets.requireSecret(
        VAULTWARDEN_SECRET_NAMES.clientSecret,
        VAULTWARDEN_ENV_VARS.clientSecret,
      ),
      ctx.secrets.getSecret(
        VAULTWARDEN_SECRET_NAMES.organizationId,
        VAULTWARDEN_ENV_VARS.organizationId,
      ),
    ])

  const clientId = rawClientId.trim()
  const organizationId = rawOrganizationId?.trim() || undefined

  return {
    baseUrl: normalizeBaseUrl(rawBaseUrl),
    clientId,
    clientSecret: rawClientSecret.trim(),
    ...(organizationId ? { organizationId } : {}),
    apiMode: detectVaultwardenApiMode(clientId),
  }
}

function extractListData<T>(payload: unknown): T[] {
  if (Array.isArray(payload)) {
    return payload as T[]
  }
  if (isRecord(payload) && Array.isArray(payload.data)) {
    return payload.data as T[]
  }
  return []
}

/**
 * Creates a lightweight authenticated Vaultwarden/Bitwarden organization API client.
 *
 * Supports two API modes selected automatically from `vaultwarden.client_id`:
 * - **Native Vaultwarden API (`user.<user-uuid>` Personal API Key)**: authenticates with
 *   `scope=api` and calls Vaultwarden's native `/api/organizations/{orgId}/*` endpoints
 *   directly (compatible with upstream `dani-garcia/vaultwarden`).
 * - **Bitwarden Organization Public API (`organization.<org-uuid>`)**: authenticates with
 *   `scope=api.organization` and calls `/public/members` and `/public/collections`.
 */
function createVaultwardenApiClient(options: {
  fetchFn?: VaultwardenFetchLike
  now?: () => Date
} = {}): VaultwardenApiClient {
  const fetchFn: VaultwardenFetchLike =
    options.fetchFn ?? ((input, init) => globalThis.fetch(input, init))
  const now = options.now ?? (() => new Date())

  let cachedToken: {
    cacheKey: string
    accessToken: string
    expiresAtMs: number
  } | null = null

  let cachedOrgId: {
    cacheKey: string
    organizationId: string
  } | null = null

  const getAccessToken = async (
    creds: VaultwardenCredentials,
    signal?: AbortSignal,
  ): Promise<string> => {
    const cacheKey = `${creds.baseUrl}\0${creds.clientId}\0${creds.clientSecret}`
    const currentMs = now().getTime()
    if (
      cachedToken &&
      cachedToken.cacheKey === cacheKey &&
      currentMs < cachedToken.expiresAtMs - TOKEN_REFRESH_BUFFER_MS
    ) {
      return cachedToken.accessToken
    }

    const tokenUrl = `${creds.baseUrl}/identity/connect/token`
    const formParams: Record<string, string> =
      creds.apiMode === "native"
        ? {
            grant_type: "client_credentials",
            scope: "api",
            client_id: creds.clientId,
            client_secret: creds.clientSecret,
            deviceType: NATIVE_DEVICE_TYPE,
            deviceIdentifier: deriveVaultwardenDeviceIdentifier(creds.clientId),
            deviceName: NATIVE_DEVICE_NAME,
          }
        : {
            grant_type: "client_credentials",
            scope: "api.organization",
            client_id: creds.clientId,
            client_secret: creds.clientSecret,
          }

    const formBody = new URLSearchParams(formParams)

    const response = await fetchFn(tokenUrl, {
      method: "POST",
      ...(signal ? { signal } : {}),
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
      },
      body: formBody.toString(),
    })

    if (!response.ok) {
      const bodyText = await readResponseTextSafe(response)
      throw buildVaultwardenApiError("POST", tokenUrl, response, bodyText)
    }

    const payload = (await readJsonOptional(response)) as
      | TokenResponsePayload
      | null
    const accessToken =
      payload && typeof payload.access_token === "string"
        ? payload.access_token.trim()
        : ""

    if (!accessToken) {
      throw new Error(
        `Vaultwarden token endpoint ${tokenUrl} returned a 2xx response without an access_token.`,
      )
    }

    const expiresInSeconds =
      payload &&
      typeof payload.expires_in === "number" &&
      Number.isFinite(payload.expires_in) &&
      payload.expires_in > 0
        ? payload.expires_in
        : DEFAULT_TOKEN_LIFETIME_SECONDS

    cachedToken = {
      cacheKey,
      accessToken,
      expiresAtMs: currentMs + expiresInSeconds * 1000,
    }

    return accessToken
  }

  const requestWithToken = async (
    baseUrl: string,
    accessToken: string,
    method: string,
    path: string,
    body?: unknown,
    signal?: AbortSignal,
  ): Promise<Response> => {
    const url = `${baseUrl}${path}`
    const hasBody = body !== undefined

    const response = await fetchFn(url, {
      method,
      ...(signal ? { signal } : {}),
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: "application/json",
        ...(hasBody ? { "Content-Type": "application/json" } : {}),
      },
      ...(hasBody ? { body: JSON.stringify(body) } : {}),
    })

    if (!response.ok) {
      const bodyText = await readResponseTextSafe(response)
      throw buildVaultwardenApiError(method, url, response, bodyText)
    }

    return response
  }

  const resolveNativeOrganizationId = async (
    creds: VaultwardenCredentials,
    accessToken: string,
    signal?: AbortSignal,
  ): Promise<string> => {
    if (creds.organizationId) {
      return creds.organizationId
    }

    const orgCacheKey = `${creds.baseUrl}\0${creds.clientId}`
    if (cachedOrgId && cachedOrgId.cacheKey === orgCacheKey) {
      return cachedOrgId.organizationId
    }

    const response = await requestWithToken(
      creds.baseUrl,
      accessToken,
      "GET",
      "/api/accounts/profile",
      undefined,
      signal,
    )
    const payload = await readJsonOptional(response)
    const rawOrgs =
      isRecord(payload) && Array.isArray(payload.organizations)
        ? (payload.organizations as ProfileOrganizationSummary[])
        : []

    const validOrgs = rawOrgs.filter(
      (org): org is ProfileOrganizationSummary & { id: string } =>
        isRecord(org) && typeof org.id === "string" && org.id.trim().length > 0,
    )

    let selectedId: string | undefined
    if (validOrgs.length === 1) {
      selectedId = validOrgs[0].id.trim()
    } else if (validOrgs.length > 1) {
      const adminOrgs = validOrgs.filter((org) => {
        const role = mapVaultwardenMemberTypeToRole(org.type)
        return role === "owner" || role === "admin"
      })
      if (adminOrgs.length === 1) {
        selectedId = adminOrgs[0].id.trim()
      } else {
        throw new Error(
          `Vaultwarden API user belongs to ${validOrgs.length} organizations; set secret "${VAULTWARDEN_SECRET_NAMES.organizationId}" to select one explicitly.`,
        )
      }
    } else {
      throw new Error(
        `Vaultwarden API user does not belong to any organization; create an organization or set "${VAULTWARDEN_SECRET_NAMES.organizationId}".`,
      )
    }

    cachedOrgId = { cacheKey: orgCacheKey, organizationId: selectedId }
    return selectedId
  }

  const requestApi = async (
    ctx: AdapterContext,
    method: string,
    publicPath: string,
    nativePathBuilder: (encodedOrgId: string) => string,
    body?: { publicBody?: unknown; nativeBody?: unknown },
  ): Promise<Response> => (await requestApiWithMode(ctx, method, publicPath, nativePathBuilder, body)).response

  const requestApiWithMode = async (
    ctx: AdapterContext,
    method: string,
    publicPath: string,
    nativePathBuilder: (encodedOrgId: string) => string,
    body?: { publicBody?: unknown; nativeBody?: unknown },
  ): Promise<{ response: Response; apiMode: VaultwardenApiMode }> => {
    const creds = await resolveVaultwardenCredentials(ctx)
    // Every request of an operation, the token included, stops when the caller aborts.
    const signal = ctx.signal
    const accessToken = await getAccessToken(creds, signal)

    if (creds.apiMode === "native") {
      const orgId = await resolveNativeOrganizationId(creds, accessToken, signal)
      const encodedOrgId = encodeURIComponent(orgId)
      const response = await requestWithToken(
        creds.baseUrl,
        accessToken,
        method,
        nativePathBuilder(encodedOrgId),
        body?.nativeBody,
        signal,
      )
      return { response, apiMode: creds.apiMode }
    }

    const response = await requestWithToken(
      creds.baseUrl,
      accessToken,
      method,
      publicPath,
      body?.publicBody,
      signal,
    )
    return { response, apiMode: creds.apiMode }
  }

  return {
    async listRawMembers(ctx: AdapterContext): Promise<VaultwardenPublicMember[]> {
      // Groups are read too: a native member update replaces the member's groups.
      const { response, apiMode } = await requestApiWithMode(
        ctx,
        "GET",
        "/public/members",
        (orgId) =>
          `/api/organizations/${orgId}/users?includeCollections=true&includeGroups=true`,
      )
      const payload = await readJsonOptional(response)
      const members = extractListData<VaultwardenPublicMember>(payload)
      return apiMode === "native" ? members.map(normalizeNativeMember) : members
    },

    async countCollectionItems(
      ctx: AdapterContext,
      collectionId: string,
    ): Promise<number | null> {
      const creds = await resolveVaultwardenCredentials(ctx)
      // The Bitwarden Public API lists no items; only the native API can count them.
      if (creds.apiMode !== "native") return null
      const response = await requestApi(
        ctx,
        "GET",
        "",
        (orgId) => `/api/ciphers/organization-details?organizationId=${orgId}`,
      )
      const items = extractListData<{ collectionIds?: unknown; deletedDate?: unknown }>(
        await readJsonOptional(response),
      )
      const target = collectionId.trim().toLowerCase()
      return items.filter(
        (item) =>
          !item.deletedDate &&
          Array.isArray(item.collectionIds) &&
          item.collectionIds.some(
            (id) => typeof id === "string" && id.trim().toLowerCase() === target,
          ),
      ).length
    },

    async listCollections(
      ctx: AdapterContext,
    ): Promise<VaultwardenPublicCollection[]> {
      const response = await requestApi(
        ctx,
        "GET",
        "/public/collections",
        (orgId) => `/api/organizations/${orgId}/collections`,
      )
      const payload = await readJsonOptional(response)
      return extractListData<VaultwardenPublicCollection>(payload)
    },

    async inviteMember(
      ctx: AdapterContext,
      payload: {
        email: string
        type: number
        accessAll: boolean
        collections: VaultwardenCollectionAssignment[]
        externalId?: string | null
      },
    ): Promise<VaultwardenPublicMember | null> {
      const nativeBody = {
        emails: [payload.email],
        groups: [],
        ...nativeTypeAndPermissions(payload.type, payload.accessAll),
        collections: payload.collections,
      }
      const response = await requestApi(
        ctx,
        "POST",
        "/public/members",
        (orgId) => `/api/organizations/${orgId}/users/invite`,
        { publicBody: payload, nativeBody },
      )
      const parsed = await readJsonOptional(response)
      return isRecord(parsed)
        ? (parsed as unknown as VaultwardenPublicMember)
        : null
    },

    async updateMember(
      ctx: AdapterContext,
      memberId: string,
      payload: {
        type: number
        accessAll: boolean
        collections: VaultwardenCollectionAssignment[]
        groups?: string[]
        externalId?: string | null
      },
    ): Promise<VaultwardenPublicMember | null> {
      const encodedMemberId = encodeURIComponent(memberId)
      const publicBody = {
        type: payload.type,
        accessAll: payload.accessAll,
        collections: payload.collections,
        ...(payload.externalId !== undefined
          ? { externalId: payload.externalId }
          : {}),
      }
      const nativeBody = {
        ...nativeTypeAndPermissions(payload.type, payload.accessAll),
        collections: payload.collections,
        groups: payload.groups ?? [],
      }
      const response = await requestApi(
        ctx,
        "PUT",
        `/public/members/${encodedMemberId}`,
        (orgId) => `/api/organizations/${orgId}/users/${encodedMemberId}`,
        { publicBody, nativeBody },
      )
      const parsed = await readJsonOptional(response)
      return isRecord(parsed)
        ? (parsed as unknown as VaultwardenPublicMember)
        : null
    },

    async deleteMember(ctx: AdapterContext, memberId: string): Promise<void> {
      const encodedMemberId = encodeURIComponent(memberId)
      await requestApi(
        ctx,
        "DELETE",
        `/public/members/${encodedMemberId}`,
        (orgId) => `/api/organizations/${orgId}/users/${encodedMemberId}`,
      )
    },
  }
}

/**
 * The member's organization role as rules see it: a Manager who manages every
 * collection is a role of its own, so a rule that makes someone a plain Manager plans
 * taking that access away instead of matching.
 */
function memberOrganizationRole(member: VaultwardenPublicMember): string {
  const role = mapVaultwardenMemberTypeToRole(member.type)
  return role === "manager" && resolveMemberAccessAll(member) ? VAULTWARDEN_MANAGER_ALL_ROLE : role
}

/**
 * Whether a member gets access to every collection. Only a write that names the role
 * decides it: owners and admins always have it, a Manager only with the
 * every-collection role. Access an old role implied is never carried into a new one,
 * so an Admin made Manager loses it.
 */
function accessAllForRole(
  desiredRole: string | undefined,
  nextType: number,
  existingMember?: VaultwardenPublicMember,
): boolean {
  if (nextType <= 1) return true
  if (desiredRole) return normalizeIdentifier(desiredRole) === VAULTWARDEN_MANAGER_ALL_ROLE
  return existingMember ? resolveMemberAccessAll(existingMember) : false
}

function mapRawMemberToActualRecord(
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
    role: memberOrganizationRole(member),
    status: mapVaultwardenMemberStatus(member.status),
    raw: {
      ...member,
      collections: normalizedCollections,
    },
  }
}

function buildMemberLookupIndex(members: readonly VaultwardenPublicMember[]): {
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

function resolveMemberFromIndex(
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

function createProtectionChecker(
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
        code: vaultwardenErrorCode(err),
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
            code: "access_all",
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
        code: vaultwardenErrorCode(err),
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
      if (config.dedicatedCollection) {
        const refuse = (code: ProvisioningResultCode, details: string) =>
          items.map((item): ProvisioningResult => ({
            adapterId: config.id,
            action: item.action,
            identifier: item.identifier,
            outcome: "failed",
            code,
            details,
          }))
        let itemCount: number | null
        try {
          itemCount = await client.countCollectionItems(ctx, collectionId)
        } catch (err) {
          return refuse(vaultwardenErrorCode(err), `Could not check what collection "${collectionId}" holds: ${formatErrorDetails(err)}`)
        }
        if (itemCount !== null && itemCount > 1) {
          return refuse(
            "shared_collection",
            `Vaultwarden collection "${collectionId}" holds ${itemCount} items, not only the ${config.displayName} login. Move the login into its own collection and store that collection's ID.`,
          )
        }
      }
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
              requestedAccessAll ??
              accessAllForRole(item.desiredRole, nextType, existingMember)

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
              accessAll:
                requestedAccessAll ?? accessAllForRole(item.desiredRole, inviteType),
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
            code: vaultwardenErrorCode(err),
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
            code: vaultwardenErrorCode(err),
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
