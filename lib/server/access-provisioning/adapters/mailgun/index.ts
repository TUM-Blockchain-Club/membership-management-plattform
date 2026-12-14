import { computeAccessDiff } from "../../diff"
import type {
  AdapterRole,
  AccessAdapter,
  AccessDiff,
  AccessDiffItem,
  ActualAccessRecord,
  AdapterCapabilities,
  AdapterContext,
  AdapterHealthCheckResult,
  DesiredEntitlement,
  ProvisioningResult,
  SecretRequirement,
} from "../../types"

export const MAILGUN_ADAPTER_ID = "mailgun"
export const MAILGUN_DISPLAY_NAME = "Mailgun (EU Account Users)"

export const MAILGUN_API_KEY_SECRET_NAME = "mailgun.api_key"
export const MAILGUN_API_KEY_ENV_VAR = "MAILGUN_API_KEY"

export const MAILGUN_REGION_SECRET_NAME = "mailgun.region"
export const MAILGUN_REGION_ENV_VAR = "MAILGUN_REGION"

export const MAILGUN_EU_BASE_URL = "https://api.eu.mailgun.net"
export const MAILGUN_US_BASE_URL = "https://api.mailgun.net"
export const MAILGUN_DEFAULT_REGION = "eu"
export const MAILGUN_DEFAULT_PAGE_LIMIT = 100
export const MAILGUN_DEFAULT_MAX_PAGES = 100
export const MAILGUN_DEFAULT_OWNER_ROLE = "Head of IT"
export const MAILGUN_CONTROL_PANEL_USERS_URL =
  "https://app.mailgun.com/settings/users"

export const MAILGUN_DEFAULT_PROTECTED_IDENTIFIERS = [
  "it@tum-blockchain.com",
] as const

export const MAILGUN_ACCOUNT_ROLES = [
  "admin",
  "developer",
  "support",
  "billing",
  "basic",
] as const

// MAILGUN_ACCOUNT_ROLES with labels for the rulebook.
export const MAILGUN_ROLES: readonly AdapterRole[] = [
  { id: "basic", label: "Basic", privileged: false },
  { id: "support", label: "Support", privileged: false },
  { id: "billing", label: "Billing", privileged: true },
  { id: "developer", label: "Developer", privileged: true },
  { id: "admin", label: "Admin", privileged: true },
]

export type MailgunAccountRole = (typeof MAILGUN_ACCOUNT_ROLES)[number]
export type MailgunRegion = "eu" | "us"

export interface MailgunApiUser {
  id?: string | number
  email?: string
  role?: string
  name?: string
  [key: string]: unknown
}

export interface MailgunUsersPageResponse {
  users?: MailgunApiUser[]
  items?: MailgunApiUser[]
  total?: number
}

export interface MailgunAdapterOptions {
  fetchFn?: typeof fetch
  protectedIdentifiers?: readonly string[]
  protectedRoles?: readonly string[]
  ownerRole?: string
  pageLimit?: number
  maxPages?: number
  controlPanelUrl?: string
  bulkRevokeApprovalThreshold?: number
  requiresApproval?: (item: AccessDiffItem) => boolean
  now?: () => Date
}

export const MAILGUN_REQUIRED_SECRETS: readonly SecretRequirement[] = [
  {
    name: MAILGUN_API_KEY_SECRET_NAME,
    description:
      "Mailgun API key owned by it@tum-blockchain.com for automated GET /v5/users audit and health checks",
    envVar: MAILGUN_API_KEY_ENV_VAR,
    required: true,
  },
  {
    name: MAILGUN_REGION_SECRET_NAME,
    description:
      "Mailgun API region ('eu' default for TBC -> https://api.eu.mailgun.net, or 'us' -> https://api.mailgun.net)",
    envVar: MAILGUN_REGION_ENV_VAR,
    required: false,
  },
]

const MAILGUN_CAPABILITIES: AdapterCapabilities = {
  canList: true,
  canGrant: false,
  canRevoke: false,
  canUpdateRole: false,
  supportsDryRun: true,
}

export function resolveMailgunRegion(region?: string | null): MailgunRegion {
  if (typeof region === "string" && region.trim().toLowerCase() === "us") {
    return "us"
  }
  return MAILGUN_DEFAULT_REGION
}

export function resolveMailgunBaseUrl(region?: string | null): string {
  return resolveMailgunRegion(region) === "us"
    ? MAILGUN_US_BASE_URL
    : MAILGUN_EU_BASE_URL
}

export function buildMailgunAuthHeader(apiKey: string): string {
  return `Basic ${Buffer.from(`api:${apiKey}`, "utf8").toString("base64")}`
}

function normalizeMailgunRole(rawRole: unknown): string {
  if (typeof rawRole === "string") {
    const normalized = rawRole.trim().toLowerCase()
    if (normalized.length > 0) {
      return normalized
    }
  }
  return "basic"
}

function mapMailgunUserToRecord(
  user: MailgunApiUser,
): ActualAccessRecord | null {
  const email = typeof user.email === "string" ? user.email.trim() : ""
  const rawId =
    user.id !== undefined && user.id !== null ? String(user.id).trim() : ""
  const externalId = rawId || email
  if (!externalId) {
    return null
  }

  return {
    externalId,
    ...(email ? { email } : {}),
    role: normalizeMailgunRole(user.role),
    status: "active",
    raw: { ...user },
  }
}

async function readSafeErrorBody(response: Response): Promise<string> {
  try {
    const text = (await response.text()).trim()
    if (!text) {
      return ""
    }
    return text.length > 300 ? `${text.slice(0, 300)}...` : text
  } catch {
    return ""
  }
}

function buildManualPanelInstruction(
  verb: "grant" | "revoke",
  item: AccessDiffItem,
  ownerRole: string,
  controlPanelUrl: string,
): string {
  const originalAction =
    typeof item.metadata?.originalAction === "string"
      ? item.metadata.originalAction
      : undefined

  let actionText: string
  if (verb === "revoke") {
    const roleSuffix = item.currentRole
      ? ` (current role "${item.currentRole}")`
      : ""
    actionText = `Remove user ${item.identifier}${roleSuffix} in Mailgun Control Panel > User Management (${controlPanelUrl}).`
  } else if (
    originalAction === "update" ||
    (Boolean(item.currentRole) && Boolean(item.desiredRole))
  ) {
    actionText = `Update user ${item.identifier} role from "${item.currentRole ?? "existing"}" to "${item.desiredRole ?? "basic"}" in Mailgun Control Panel > User Management (${controlPanelUrl}).`
  } else {
    const roleSuffix = item.desiredRole
      ? ` with role "${item.desiredRole}"`
      : ""
    actionText = `Invite user ${item.identifier}${roleSuffix} in Mailgun Control Panel > User Management (${controlPanelUrl}).`
  }

  return `${actionText} Assign to ${ownerRole}. Mailgun's public REST API does not support POST/DELETE /v5/users; after completing the change in the Control Panel, re-run drift audit via GET /v5/users to verify.`
}

function extractMeIdentity(payload: unknown): string | null {
  if (!payload || typeof payload !== "object") {
    return null
  }
  const obj = payload as Record<string, unknown>
  const nestedUser =
    obj.user && typeof obj.user === "object"
      ? (obj.user as Record<string, unknown>)
      : obj
  if (typeof nestedUser.email === "string" && nestedUser.email.trim()) {
    return nestedUser.email.trim()
  }
  if (
    nestedUser.id !== undefined &&
    nestedUser.id !== null &&
    String(nestedUser.id).trim()
  ) {
    return String(nestedUser.id).trim()
  }
  return null
}

/**
 * Mailgun hybrid access provisioning adapter:
 * - Automated read-only audit & drift detection via `GET /v5/users` (EU default: `https://api.eu.mailgun.net`)
 * - Manual tasks for Control Panel dashboard user changes (Mailgun's public REST API does not expose POST/DELETE `/v5/users`)
 */
export function createMailgunAdapter(
  options: MailgunAdapterOptions = {},
): AccessAdapter {
  const protectedIdentifiers = options.protectedIdentifiers
    ? [...options.protectedIdentifiers]
    : [...MAILGUN_DEFAULT_PROTECTED_IDENTIFIERS]
  const protectedRoles = options.protectedRoles
    ? [...options.protectedRoles]
    : []
  const ownerRole = options.ownerRole?.trim() || MAILGUN_DEFAULT_OWNER_ROLE
  const pageLimit =
    typeof options.pageLimit === "number" &&
    Number.isInteger(options.pageLimit) &&
    options.pageLimit > 0
      ? options.pageLimit
      : MAILGUN_DEFAULT_PAGE_LIMIT
  const maxPages =
    typeof options.maxPages === "number" &&
    Number.isInteger(options.maxPages) &&
    options.maxPages > 0
      ? options.maxPages
      : MAILGUN_DEFAULT_MAX_PAGES
  const controlPanelUrl =
    options.controlPanelUrl?.trim() || MAILGUN_CONTROL_PANEL_USERS_URL

  const resolveFetch = (): typeof fetch => options.fetchFn ?? fetch

  const resolveConnection = async (ctx: AdapterContext) => {
    const apiKey = await ctx.secrets.requireSecret(
      MAILGUN_API_KEY_SECRET_NAME,
      MAILGUN_API_KEY_ENV_VAR,
    )
    const rawRegion = await ctx.secrets.getSecret(
      MAILGUN_REGION_SECRET_NAME,
      MAILGUN_REGION_ENV_VAR,
    )
    const region = resolveMailgunRegion(rawRegion)
    const baseUrl = resolveMailgunBaseUrl(region)
    const authHeader = buildMailgunAuthHeader(apiKey)
    return { region, baseUrl, authHeader }
  }

  const listAccess = async (
    ctx: AdapterContext,
  ): Promise<ActualAccessRecord[]> => {
    const { region, baseUrl, authHeader } = await resolveConnection(ctx)
    const fetchImpl = resolveFetch()
    const records: ActualAccessRecord[] = []
    let skip = 0

    for (let page = 0; page < maxPages; page += 1) {
      const url = `${baseUrl}/v5/users?limit=${pageLimit}&skip=${skip}`
      const response = await fetchImpl(url, {
        method: "GET",
        headers: {
          Authorization: authHeader,
          Accept: "application/json",
        },
      })

      if (!response.ok) {
        const errorBody = await readSafeErrorBody(response)
        throw new Error(
          `Mailgun GET /v5/users failed with HTTP ${response.status}${errorBody ? `: ${errorBody}` : ""}`,
        )
      }

      let payload: MailgunUsersPageResponse
      try {
        payload = (await response.json()) as MailgunUsersPageResponse
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err)
        throw new Error(
          `Mailgun GET /v5/users returned invalid JSON: ${detail}`,
        )
      }

      const pageUsers = Array.isArray(payload?.users)
        ? payload.users
        : Array.isArray(payload?.items)
          ? payload.items
          : null

      if (!pageUsers) {
        throw new Error(
          "Mailgun GET /v5/users returned an unexpected payload shape (expected users array)",
        )
      }

      for (const user of pageUsers) {
        const mapped = mapMailgunUserToRecord(user)
        if (mapped) {
          records.push(mapped)
        }
      }

      if (pageUsers.length === 0) {
        break
      }

      skip += pageUsers.length

      if (pageUsers.length < pageLimit) {
        break
      }

      if (typeof payload.total === "number" && skip >= payload.total) {
        break
      }
    }

    ctx.logger?.info("Listed Mailgun account users", {
      adapterId: MAILGUN_ADAPTER_ID,
      region,
      count: records.length,
    })

    return records
  }

  const dryRunDiff = async (
    desired: DesiredEntitlement[],
    ctx: AdapterContext,
  ): Promise<AccessDiff> => {
    const actual = await listAccess(ctx)
    return computeAccessDiff({
      adapterId: MAILGUN_ADAPTER_ID,
      identityKey: "email",
      desired,
      actual,
      protectedIdentifiers,
      protectedRoles,
      manualOnly: true,
      bulkRevokeApprovalThreshold: options.bulkRevokeApprovalThreshold,
      requiresApproval: options.requiresApproval,
      now: options.now,
    })
  }

  const queueManualTasks = async (
    verb: "grant" | "revoke",
    items: AccessDiffItem[],
    ctx: AdapterContext,
  ): Promise<ProvisioningResult[]> => {
    if (items.length === 0) {
      return []
    }

    return items.map((item) => {
      const details = buildManualPanelInstruction(
        verb,
        item,
        ownerRole,
        controlPanelUrl,
      )
      ctx.logger?.info("Queued manual Mailgun User Management task", {
        adapterId: MAILGUN_ADAPTER_ID,
        verb,
        identifier: item.identifier,
        ownerRole,
      })
      return {
        adapterId: MAILGUN_ADAPTER_ID,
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
    return queueManualTasks("grant", items, ctx)
  }

  const revokeAccess = async (
    items: AccessDiffItem[],
    ctx: AdapterContext,
  ): Promise<ProvisioningResult[]> => {
    return queueManualTasks("revoke", items, ctx)
  }

  const healthCheck = async (
    ctx: AdapterContext,
  ): Promise<AdapterHealthCheckResult> => {
    const apiKey = await ctx.secrets.getSecret(
      MAILGUN_API_KEY_SECRET_NAME,
      MAILGUN_API_KEY_ENV_VAR,
    )
    if (!apiKey) {
      return {
        ok: false,
        details: `Missing required secret "${MAILGUN_API_KEY_SECRET_NAME}" (env: ${MAILGUN_API_KEY_ENV_VAR}).`,
      }
    }

    const rawRegion = await ctx.secrets.getSecret(
      MAILGUN_REGION_SECRET_NAME,
      MAILGUN_REGION_ENV_VAR,
    )
    const region = resolveMailgunRegion(rawRegion)
    const baseUrl = resolveMailgunBaseUrl(region)
    const authHeader = buildMailgunAuthHeader(apiKey)
    const fetchImpl = resolveFetch()

    try {
      const response = await fetchImpl(`${baseUrl}/v5/users/me`, {
        method: "GET",
        headers: {
          Authorization: authHeader,
          Accept: "application/json",
        },
      })

      if (!response.ok) {
        const errorBody = await readSafeErrorBody(response)
        return {
          ok: false,
          details: `Mailgun GET /v5/users/me (${region}) failed with HTTP ${response.status}${errorBody ? `: ${errorBody}` : ""}`,
        }
      }

      let identity: string | null = null
      try {
        const payload = await response.json()
        identity = extractMeIdentity(payload)
      } catch {
        // 2xx without JSON body still indicates reachable credentials
      }

      return {
        ok: true,
        details: identity
          ? `Mailgun API (${region}: ${baseUrl}) reachable as ${identity}.`
          : `Mailgun API (${region}: ${baseUrl}) reachable via GET /v5/users/me.`,
      }
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err)
      return {
        ok: false,
        details: `Mailgun health check request to ${baseUrl}/v5/users/me failed: ${detail}`,
      }
    }
  }

  return {
    id: MAILGUN_ADAPTER_ID,
    displayName: MAILGUN_DISPLAY_NAME,
    mode: "hybrid",
    identityKey: "email",
    requiredSecrets: MAILGUN_REQUIRED_SECRETS.map((secret) => ({ ...secret })),
    roles: MAILGUN_ROLES,
    capabilities: { ...MAILGUN_CAPABILITIES },
    listAccess,
    dryRunDiff,
    grantAccess,
    revokeAccess,
    healthCheck,
  }
}

export const mailgunAdapter: AccessAdapter = createMailgunAdapter()
