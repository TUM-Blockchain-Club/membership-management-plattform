import { computeAccessDiff, normalizeIdentifier } from "../../diff"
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

export const NOTION_ADAPTER_ID = "notion"
export const NOTION_DISPLAY_NAME =
  "Notion Workspaces (Teamspaces & Board Group)"

export const NOTION_BOARD_GROUP_ROLE = "board_group"
export const NOTION_TEAMSPACE_MEMBER_ROLE = "teamspace_member"

export const NOTION_ROLES: readonly AdapterRole[] = [
  { id: "teamspace_member", label: "Teamspace member", privileged: false },
  { id: "board_group", label: "Board group (all teamspaces)", privileged: true },
]
export const NOTION_AUDIT_FALLBACK_ROLE = "workspace_member"

export const NOTION_DEFAULT_OWNER_ROLE = "Board / Head of IT"
export const NOTION_DEFAULT_RUNBOOK_URL = "https://www.notion.so"
export const NOTION_DEFAULT_PROTECTED_IDENTIFIERS = [
  "it@tum-blockchain.com",
] as const

export const NOTION_API_BASE_URL = "https://api.notion.com"
export const NOTION_API_VERSION = "2022-06-28"
export const NOTION_DEFAULT_PAGE_SIZE = 100
export const NOTION_DEFAULT_MAX_PAGES = 100

export const NOTION_SECRET_NAMES = {
  apiToken: "notion.api_token",
} as const

export const NOTION_ENV_VARS = {
  apiToken: "NOTION_API_TOKEN",
} as const

export const NOTION_REQUIRED_SECRETS: readonly SecretRequirement[] = [
  {
    name: NOTION_SECRET_NAMES.apiToken,
    description:
      "Optional Notion internal integration token for read-only workspace user audit via GET /v1/users. Omit to run in pure manual mode.",
    envVar: NOTION_ENV_VARS.apiToken,
    required: false,
  },
] as const

export const NOTION_API_LIMITATION_NOTE =
  "Notion's public API cannot invite/remove workspace members or edit group/teamspace membership (SCIM requires Enterprise); execute membership changes manually in Notion Settings & members."

export interface NotionApiPerson {
  email?: string | null
  [key: string]: unknown
}

export interface NotionApiUser {
  object?: string
  id?: string
  type?: string
  name?: string | null
  avatar_url?: string | null
  person?: NotionApiPerson | null
  [key: string]: unknown
}

export interface NotionUsersPageResponse {
  object?: string
  results?: NotionApiUser[]
  has_more?: boolean
  next_cursor?: string | null
}

export interface NotionAdapterOptions {
  fetchFn?: typeof fetch
  baseUrl?: string
  apiVersion?: string
  ownerRole?: string
  runbookUrl?: string
  protectedIdentifiers?: readonly string[]
  protectedRoles?: readonly string[]
  pageSize?: number
  maxPages?: number
  bulkRevokeApprovalThreshold?: number
  requiresApproval?: (item: AccessDiffItem) => boolean
  now?: () => Date
}

const NOTION_CAPABILITIES: AdapterCapabilities = {
  canList: true,
  canGrant: false,
  canRevoke: false,
  canUpdateRole: false,
  supportsDryRun: true,
}

function mapNotionUserToRecord(user: NotionApiUser): ActualAccessRecord | null {
  if (user.type !== "person") {
    return null
  }

  const email =
    typeof user.person?.email === "string" ? user.person.email.trim() : ""
  const rawId = typeof user.id === "string" ? user.id.trim() : ""
  const externalId = rawId || email
  if (!externalId) {
    return null
  }

  return {
    externalId,
    ...(email ? { email } : {}),
    role: NOTION_AUDIT_FALLBACK_ROLE,
    status: "active",
    raw: { ...user },
  }
}

function extractTeamspaces(metadata?: Record<string, unknown>): string[] {
  if (!metadata) {
    return []
  }

  const rawTeamspaces = metadata.teamspaces
  const seen = new Set<string>()
  const result: string[] = []

  const addEntry = (value: unknown) => {
    if (typeof value !== "string") {
      return
    }
    const trimmed = value.trim()
    if (!trimmed) {
      return
    }
    const key = trimmed.toLowerCase()
    if (seen.has(key)) {
      return
    }
    seen.add(key)
    result.push(trimmed)
  }

  if (Array.isArray(rawTeamspaces)) {
    for (const entry of rawTeamspaces) {
      addEntry(entry)
    }
  } else if (typeof rawTeamspaces === "string") {
    addEntry(rawTeamspaces)
  }

  if (result.length === 0 && typeof metadata.teamspace === "string") {
    addEntry(metadata.teamspace)
  }

  return result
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

function extractBotIdentity(payload: unknown): string | null {
  if (!payload || typeof payload !== "object") {
    return null
  }
  const obj = payload as Record<string, unknown>
  if (typeof obj.name === "string" && obj.name.trim()) {
    return obj.name.trim()
  }
  if (typeof obj.id === "string" && obj.id.trim()) {
    return obj.id.trim()
  }
  return null
}

function isBoardGroupRole(role?: string): boolean {
  return (
    typeof role === "string" &&
    normalizeIdentifier(role) === NOTION_BOARD_GROUP_ROLE
  )
}

function buildNotionGrantInstruction(
  item: AccessDiffItem,
  ownerRole: string,
  runbookUrl: string,
): string {
  const originalAction =
    typeof item.metadata?.originalAction === "string"
      ? item.metadata.originalAction
      : undefined
  const isExistingMember =
    originalAction === "update" || Boolean(item.currentRole)
  const invitePrefix = isExistingMember
    ? `Update Notion access for existing workspace member ${item.identifier}`
    : `Invite ${item.identifier} to the TBC Notion workspace and configure access`

  if (isBoardGroupRole(item.desiredRole)) {
    return `${invitePrefix}: add ${item.identifier} to the Board group (Settings & members -> Groups -> Board), which grants access to all TBC Notion teamspaces and workspaces. Assign to ${ownerRole}. Runbook: ${runbookUrl} Note: ${NOTION_API_LIMITATION_NOTE}`
  }

  const teamspaces = extractTeamspaces(item.metadata)
  const roleLabel = item.desiredRole ?? NOTION_TEAMSPACE_MEMBER_ROLE
  const teamspaceDirective =
    teamspaces.length > 0
      ? `add ${item.identifier} individually to the following teamspace(s) only: ${teamspaces.join(", ")} (role "${roleLabel}"). Do NOT add them to the Board group or grant blanket workspace-wide access.`
      : `add ${item.identifier} individually to their assigned department teamspace(s) only (role "${roleLabel}"; no explicit metadata.teamspaces listed — verify department/grant before adding). Do NOT add them to the Board group or grant blanket workspace-wide access.`

  return `${invitePrefix}: ${teamspaceDirective} Assign to ${ownerRole}. Runbook: ${runbookUrl} Note: ${NOTION_API_LIMITATION_NOTE}`
}

function buildNotionRevokeInstruction(
  item: AccessDiffItem,
  ownerRole: string,
  runbookUrl: string,
): string {
  const teamspaces = extractTeamspaces(item.metadata)

  if (
    isBoardGroupRole(item.currentRole) ||
    isBoardGroupRole(item.desiredRole)
  ) {
    return `Remove ${item.identifier} from the Board group (revoking blanket access to all TBC Notion teamspaces and workspaces) and remove their account from the TBC Notion workspace (Settings & members -> People) if offboarded. Assign to ${ownerRole}. Runbook: ${runbookUrl} Note: ${NOTION_API_LIMITATION_NOTE}`
  }

  if (teamspaces.length > 0) {
    return `Remove ${item.identifier} individually from the following Notion teamspace(s): ${teamspaces.join(", ")}, and remove their account from the TBC Notion workspace (Settings & members -> People) if they have no remaining teamspace entitlements. Assign to ${ownerRole}. Runbook: ${runbookUrl} Note: ${NOTION_API_LIMITATION_NOTE}`
  }

  const roleSuffix = item.currentRole
    ? ` (current role "${item.currentRole}")`
    : ""
  return `Remove ${item.identifier}${roleSuffix} from the TBC Notion workspace (Settings & members -> People), ensuring removal from the Board group (if applicable) and all individual teamspaces. Assign to ${ownerRole}. Runbook: ${runbookUrl} Note: ${NOTION_API_LIMITATION_NOTE}`
}

/**
 * Notion Workspaces access provisioning adapter.
 *
 * TBC Notion access model:
 * - **Board group** (`targetRole: "board_group"`): Board members (incl. Head of IT,
 *   President, Vice President) belong to the Board group, granting access to everything
 *   across TBC Notion workspaces.
 * - **Individual teamspaces** (`targetRole: "teamspace_member"` + `metadata.teamspaces`):
 *   Non-board members are added only to their relevant teamspaces individually (never
 *   blanket workspace-wide access).
 *
 * Mode:
 * - Notion's public API cannot invite/remove users or edit group/teamspace membership
 *   (SCIM requires Enterprise), so all grants/revokes queue actionable manual tasks.
 * - When optional secret `notion.api_token` (`NOTION_API_TOKEN`) is configured,
 *   `listAccess` calls `GET https://api.notion.com/v1/users` (paginated) for read-only
 *   person-account drift auditing. When absent, `listAccess` returns `[]` cleanly.
 */
export function createNotionAdapter(
  options: NotionAdapterOptions = {},
): AccessAdapter {
  const baseUrl = (options.baseUrl?.trim() || NOTION_API_BASE_URL).replace(
    /\/+$/,
    "",
  )
  const apiVersion = options.apiVersion?.trim() || NOTION_API_VERSION
  const ownerRole = options.ownerRole?.trim() || NOTION_DEFAULT_OWNER_ROLE
  const runbookUrl = options.runbookUrl?.trim() || NOTION_DEFAULT_RUNBOOK_URL
  const protectedIdentifiers = options.protectedIdentifiers
    ? [...options.protectedIdentifiers]
    : [...NOTION_DEFAULT_PROTECTED_IDENTIFIERS]
  const protectedRoles = options.protectedRoles
    ? [...options.protectedRoles]
    : []
  const pageSize =
    typeof options.pageSize === "number" &&
    Number.isInteger(options.pageSize) &&
    options.pageSize > 0
      ? Math.min(options.pageSize, 100)
      : NOTION_DEFAULT_PAGE_SIZE
  const maxPages =
    typeof options.maxPages === "number" &&
    Number.isInteger(options.maxPages) &&
    options.maxPages > 0
      ? options.maxPages
      : NOTION_DEFAULT_MAX_PAGES

  const resolveFetch = (): typeof fetch => options.fetchFn ?? fetch

  const getOptionalToken = async (
    ctx: AdapterContext,
  ): Promise<string | null> => {
    const raw = await ctx.secrets.getSecret(
      NOTION_SECRET_NAMES.apiToken,
      NOTION_ENV_VARS.apiToken,
    )
    if (typeof raw !== "string") {
      return null
    }
    const trimmed = raw.trim()
    return trimmed.length > 0 ? trimmed : null
  }

  const listAccess = async (
    ctx: AdapterContext,
  ): Promise<ActualAccessRecord[]> => {
    const apiToken = await getOptionalToken(ctx)
    if (!apiToken) {
      ctx.logger?.info(
        "Notion api_token not configured; running in pure manual mode",
        {
          adapterId: NOTION_ADAPTER_ID,
        },
      )
      return []
    }

    const fetchImpl = resolveFetch()
    const records: ActualAccessRecord[] = []
    let startCursor: string | null = null
    const seenCursors = new Set<string>()

    for (let page = 0; page < maxPages; page += 1) {
      const params = new URLSearchParams({ page_size: String(pageSize) })
      if (startCursor) {
        params.set("start_cursor", startCursor)
      }

      const url = `${baseUrl}/v1/users?${params.toString()}`
      const response = await fetchImpl(url, {
        method: "GET",
        headers: {
          Authorization: `Bearer ${apiToken}`,
          "Notion-Version": apiVersion,
          Accept: "application/json",
        },
      })

      if (!response.ok) {
        const errorBody = await readSafeErrorBody(response)
        throw new Error(
          `Notion GET /v1/users failed with HTTP ${response.status}${errorBody ? `: ${errorBody}` : ""}`,
        )
      }

      let payload: NotionUsersPageResponse
      try {
        payload = (await response.json()) as NotionUsersPageResponse
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err)
        throw new Error(
          `Notion GET /v1/users returned invalid JSON: ${detail}`,
        )
      }

      if (!Array.isArray(payload?.results)) {
        throw new Error(
          "Notion GET /v1/users returned an unexpected payload shape (expected results array)",
        )
      }

      for (const user of payload.results) {
        const mapped = mapNotionUserToRecord(user)
        if (mapped) {
          records.push(mapped)
        }
      }

      const nextCursor =
        payload.has_more && typeof payload.next_cursor === "string"
          ? payload.next_cursor.trim()
          : ""
      if (!nextCursor || seenCursors.has(nextCursor)) {
        break
      }

      seenCursors.add(nextCursor)
      startCursor = nextCursor
    }

    ctx.logger?.info("Listed Notion workspace person accounts", {
      adapterId: NOTION_ADAPTER_ID,
      count: records.length,
    })

    return records
  }

  const dryRunDiff = async (
    desired: DesiredEntitlement[],
    ctx: AdapterContext,
  ): Promise<AccessDiff> => {
    // GET /v1/users shows who is in the workspace, not their groups or teamspaces.
    // Take the desired role for people already there, so the diff only reports
    // who is missing and who should leave.
    const desiredRoleByEmail = new Map(
      desired.map((entry) => [
        normalizeIdentifier(entry.email),
        entry.targetRole,
      ]),
    )
    const actual = (await listAccess(ctx)).map((record) => ({
      ...record,
      role:
        desiredRoleByEmail.get(normalizeIdentifier(record.email ?? "")) ??
        record.role,
    }))
    return computeAccessDiff({
      adapterId: NOTION_ADAPTER_ID,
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
      const details =
        verb === "grant"
          ? buildNotionGrantInstruction(item, ownerRole, runbookUrl)
          : buildNotionRevokeInstruction(item, ownerRole, runbookUrl)
      ctx.logger?.info("Queued manual Notion workspace access task", {
        adapterId: NOTION_ADAPTER_ID,
        verb,
        identifier: item.identifier,
        ownerRole,
        desiredRole: item.desiredRole,
        currentRole: item.currentRole,
      })
      return {
        adapterId: NOTION_ADAPTER_ID,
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
    const apiToken = await getOptionalToken(ctx)
    if (!apiToken) {
      return {
        ok: true,
        details: `Notion adapter healthy in pure manual mode (optional secret "${NOTION_SECRET_NAMES.apiToken}" / ${NOTION_ENV_VARS.apiToken} not configured; configure to enable read-only GET /v1/users audit). Owner: ${ownerRole}.`,
      }
    }

    const fetchImpl = resolveFetch()
    try {
      const response = await fetchImpl(`${baseUrl}/v1/users/me`, {
        method: "GET",
        headers: {
          Authorization: `Bearer ${apiToken}`,
          "Notion-Version": apiVersion,
          Accept: "application/json",
        },
      })

      if (!response.ok) {
        const errorBody = await readSafeErrorBody(response)
        return {
          ok: false,
          details: `Notion GET /v1/users/me failed with HTTP ${response.status}${errorBody ? `: ${errorBody}` : ""}`,
        }
      }

      let identity: string | null = null
      try {
        const payload = await response.json()
        identity = extractBotIdentity(payload)
      } catch {
        // 2xx response still indicates valid integration credentials
      }

      return {
        ok: true,
        details: identity
          ? `Notion API reachable as integration "${identity}" (read-only user audit enabled; mutations queued as manual tasks for ${ownerRole}).`
          : `Notion API reachable via GET /v1/users/me (read-only user audit enabled; mutations queued as manual tasks for ${ownerRole}).`,
      }
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err)
      return {
        ok: false,
        details: `Notion health check request to ${baseUrl}/v1/users/me failed: ${detail}`,
      }
    }
  }

  return {
    id: NOTION_ADAPTER_ID,
    displayName: NOTION_DISPLAY_NAME,
    mode: "hybrid",
    identityKey: "email",
    requiredSecrets: NOTION_REQUIRED_SECRETS.map((secret) => ({ ...secret })),
    roles: NOTION_ROLES,
    ruleMetadataLists: ["teamspaces"],
    capabilities: { ...NOTION_CAPABILITIES },
    listAccess,
    dryRunDiff,
    grantAccess,
    revokeAccess,
    healthCheck,
  }
}

export const notionAdapter: AccessAdapter = createNotionAdapter()
