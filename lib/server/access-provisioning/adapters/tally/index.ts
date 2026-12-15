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

/**
 * Tally Forms AccessAdapter — backed by Tally's verified public REST API
 * (`https://api.tally.so`, docs: https://developers.tally.so).
 *
 * Verified endpoints used:
 * - `GET /users/me`
 *   Returns authenticated user profile including `organizationId`.
 * - `GET /organizations/{organizationId}/users`
 *   Returns a JSON array of organization users (`id`, `email`, `isDeleted`, ...).
 * - `GET /organizations/{organizationId}/invites`
 *   Returns a JSON array of pending organization invites (`id`, `email`, ...).
 * - `POST /organizations/{organizationId}/invites`
 *   Invites email(s) to specific workspaces: `{ workspaceIds: string[], emails: string }`.
 * - `DELETE /organizations/{organizationId}/users/{userId}`
 *   Removes a user from the organization (restricted by Tally to the organization
 *   creator, or users removing themselves).
 * - `DELETE /organizations/{organizationId}/invites/{inviteId}`
 *   Cancels a pending organization invitation.
 * - `GET /workspaces` (paginated `{ items, page, limit, total, hasMore }`) &
 *   `GET /workspaces/{workspaceId}`
 *   Resolves/verifies target workspace IDs for invitations.
 *
 * Note on roles & ownership:
 * - Tally's public API has no per-user role update endpoint (`canUpdateRole: false`);
 *   organization members share flat workspace access (`role: "member"`).
 * - Because `DELETE /organizations/{organizationId}/users/{userId}` requires the
 *   organization creator's API key, TBC must first transfer Tally organization
 *   ownership from a personal account to `it@tum-blockchain.com` and generate
 *   `tally.api_key` under `it@tum-blockchain.com`.
 */

export const TALLY_ADAPTER_ID = "tally"
export const TALLY_DISPLAY_NAME = "Tally Forms"
export const TALLY_DEFAULT_BASE_URL = "https://api.tally.so"
export const TALLY_DEFAULT_MEMBER_ROLE = "member"

export const TALLY_OWNER_ROLE = "owner"

// Tally has one membership level, so rules grant "member". The workspace is not owned by the
// club and nobody can be made owner, so that option is listed but disabled.
export const TALLY_ROLES: readonly AdapterRole[] = [
  { id: "member", label: "Member", privileged: false },
  {
    id: TALLY_OWNER_ROLE,
    label: "Owner",
    privileged: true,
    disabled: true,
    note: "Not available: the Tally workspace is not owned by the club, so nobody can be made owner.",
  },
]

/** Removing someone is a task for a person; adding is automatic. */
export const TALLY_MANUAL_REMOVAL_NOTE =
  "Removing someone from Tally is a manual task: the workspace is not owned by the club, and Tally lets only the organization's creator remove users through the API."

export const TALLY_OWNERSHIP_PREREQUISITE_NOTE =
  "Prerequisite: Tally organization ownership must be transferred from a personal account to the club role account (it@tum-blockchain.com), and tally.api_key must be created under it@tum-blockchain.com so DELETE /organizations/{organizationId}/users/{userId} is authorized by Tally."

export const TALLY_SECRET_NAMES = {
  apiKey: "tally.api_key",
  workspaceId: "tally.workspace_id",
  organizationId: "tally.organization_id",
  protectedEmails: "tally.protected_emails",
} as const

export const TALLY_ENV_VARS = {
  apiKey: "TALLY_API_KEY",
  workspaceId: "TALLY_WORKSPACE_ID",
  organizationId: "TALLY_ORGANIZATION_ID",
  protectedEmails: "TALLY_PROTECTED_EMAILS",
} as const

export const TALLY_DEFAULT_PROTECTED_IDENTIFIERS = [
  "it@tum-blockchain.com",
] as const

export const TALLY_REQUIRED_SECRETS: readonly SecretRequirement[] = [
  {
    name: TALLY_SECRET_NAMES.apiKey,
    description:
      "Tally API key (tly-...) generated under the club role account (it@tum-blockchain.com, org creator) at Settings -> API keys",
    envVar: TALLY_ENV_VARS.apiKey,
    required: true,
  },
  {
    name: TALLY_SECRET_NAMES.workspaceId,
    description:
      "Target Tally workspace ID (or comma-separated / JSON array of workspace IDs) for POST /organizations/{organizationId}/invites (optional; auto-discovers via GET /workspaces if omitted)",
    envVar: TALLY_ENV_VARS.workspaceId,
    required: false,
  },
  {
    name: TALLY_SECRET_NAMES.organizationId,
    description:
      "Target Tally organization ID (optional; auto-discovered from GET /users/me organizationId if omitted)",
    envVar: TALLY_ENV_VARS.organizationId,
    required: false,
  },
  {
    name: TALLY_SECRET_NAMES.protectedEmails,
    description:
      "Comma-separated emails of partner accounts that keep access without a members_main row",
    envVar: TALLY_ENV_VARS.protectedEmails,
    required: false,
  },
] as const

const TALLY_CAPABILITIES: AdapterCapabilities = {
  canList: true,
  canGrant: true,
  canRevoke: true,
  canUpdateRole: false,
  supportsDryRun: true,
}

const DEFAULT_MAX_WORKSPACE_PAGES = 50
const USER_AGENT = "tbc-membership-access-provisioning"
const USER_EXTERNAL_ID_PREFIX = "user:"
const INVITE_EXTERNAL_ID_PREFIX = "invite:"

export type TallyFetchLike = (
  input: string,
  init?: RequestInit,
) => Promise<Response>

export interface TallyUser {
  id?: string
  firstName?: string | null
  lastName?: string | null
  fullName?: string | null
  email?: string
  avatarUrl?: string | null
  organizationId?: string
  isDeleted?: boolean
  hasTwoFactorEnabled?: boolean
  subscriptionPlan?: string
  createdAt?: string
  updatedAt?: string
  [key: string]: unknown
}

export interface TallyOrganizationInvite {
  id?: string
  organizationId?: string
  email?: string
  createdAt?: string
  updatedAt?: string
  [key: string]: unknown
}

export interface TallyWorkspace {
  id?: string
  name?: string
  index?: number
  createdByUserId?: string
  createdAt?: string
  updatedAt?: string
  members?: TallyUser[]
  [key: string]: unknown
}

export interface TallyAdapterOptions {
  fetchFn?: TallyFetchLike
  baseUrl?: string
  organizationId?: string
  workspaceIds?: readonly string[]
  protectedIdentifiers?: readonly string[]
  protectedRoles?: readonly string[]
  bulkRevokeApprovalThreshold?: number
  requiresApproval?: (item: AccessDiffItem) => boolean
  maxWorkspacePages?: number
  now?: () => Date
}

export class TallyApiError extends Error {
  readonly status: number
  readonly responseBody?: string

  constructor(
    message: string,
    details: { status: number; responseBody?: string },
  ) {
    super(message)
    this.name = "TallyApiError"
    this.status = details.status
    this.responseBody = details.responseBody
    Object.setPrototypeOf(this, new.target.prototype)
  }
}

function dedupeStrings(values: readonly string[]): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const val of values) {
    const trimmed = val.trim()
    if (trimmed && !seen.has(trimmed)) {
      seen.add(trimmed)
      result.push(trimmed)
    }
  }
  return result
}

export function parseTallyWorkspaceIds(raw: string): string[] {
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
        `Invalid ${TALLY_SECRET_NAMES.workspaceId} JSON array: ${
          err instanceof Error ? err.message : String(err)
        }`,
      )
    }
    if (!Array.isArray(parsed)) {
      throw new Error(
        `${TALLY_SECRET_NAMES.workspaceId} must be a workspace ID string, comma-separated list, or JSON array.`,
      )
    }
    return dedupeStrings(
      parsed.filter((entry): entry is string => typeof entry === "string"),
    )
  }

  return dedupeStrings(trimmed.split(/[,;]/))
}

function extractItemWorkspaceIds(metadata?: Record<string, unknown>): string[] {
  if (!metadata) {
    return []
  }
  if (Array.isArray(metadata.workspaceIds)) {
    const ids = dedupeStrings(
      metadata.workspaceIds.filter(
        (entry): entry is string => typeof entry === "string",
      ),
    )
    if (ids.length > 0) {
      return ids
    }
  }
  if (
    typeof metadata.workspaceId === "string" &&
    metadata.workspaceId.trim()
  ) {
    return parseTallyWorkspaceIds(metadata.workspaceId)
  }
  return []
}

async function readResponseTextSafe(response: Response): Promise<string> {
  try {
    return await response.text()
  } catch {
    return ""
  }
}

function extractTallyErrorMessage(bodyText: string, fallback: string): string {
  const trimmed = bodyText.trim()
  if (!trimmed) {
    return fallback
  }
  try {
    const parsed = JSON.parse(trimmed) as {
      message?: unknown
      error?: unknown
    }
    if (typeof parsed.message === "string" && parsed.message.trim()) {
      return parsed.message.trim()
    }
    if (Array.isArray(parsed.message)) {
      const joined = parsed.message
        .filter((part): part is string => typeof part === "string")
        .join("; ")
      if (joined) {
        return joined
      }
    }
    if (typeof parsed.error === "string" && parsed.error.trim()) {
      return parsed.error.trim()
    }
  } catch {
    // Non-JSON error body; fall back to raw snippet.
  }
  return trimmed.slice(0, 300)
}

function formatErrorDetails(err: unknown): string {
  if (err instanceof TallyApiError) {
    return err.message
  }
  if (err instanceof Error) {
    return err.message
  }
  return String(err)
}

function extractArrayPayload<T>(payload: unknown): T[] {
  if (Array.isArray(payload)) {
    return payload as T[]
  }
  if (
    payload &&
    typeof payload === "object" &&
    Array.isArray((payload as { items?: unknown }).items)
  ) {
    return (payload as { items: T[] }).items
  }
  return []
}

function parseExternalIdTarget(
  externalId?: string,
): { kind: "user" | "invite"; id: string } | null {
  if (typeof externalId !== "string") {
    return null
  }
  const trimmed = externalId.trim()
  if (trimmed.startsWith(USER_EXTERNAL_ID_PREFIX)) {
    const id = trimmed.slice(USER_EXTERNAL_ID_PREFIX.length).trim()
    return id ? { kind: "user", id } : null
  }
  if (trimmed.startsWith(INVITE_EXTERNAL_ID_PREFIX)) {
    const id = trimmed.slice(INVITE_EXTERNAL_ID_PREFIX.length).trim()
    return id ? { kind: "invite", id } : null
  }
  return null
}

interface ResolvedTallyConfig {
  apiKey: string
  organizationId?: string
  workspaceIds: string[]
}

async function resolveTallyConfig(
  ctx: AdapterContext,
  options: TallyAdapterOptions,
): Promise<ResolvedTallyConfig> {
  const [apiKey, secretOrgId, secretWorkspaceId] = await Promise.all([
    ctx.secrets.requireSecret(
      TALLY_SECRET_NAMES.apiKey,
      TALLY_ENV_VARS.apiKey,
    ),
    ctx.secrets.getSecret(
      TALLY_SECRET_NAMES.organizationId,
      TALLY_ENV_VARS.organizationId,
    ),
    ctx.secrets.getSecret(
      TALLY_SECRET_NAMES.workspaceId,
      TALLY_ENV_VARS.workspaceId,
    ),
  ])

  const organizationId =
    (options.organizationId ?? secretOrgId ?? "").trim() || undefined

  let workspaceIds: string[] = []
  if (options.workspaceIds && options.workspaceIds.length > 0) {
    workspaceIds = dedupeStrings(options.workspaceIds)
  } else if (secretWorkspaceId && secretWorkspaceId.trim()) {
    workspaceIds = parseTallyWorkspaceIds(secretWorkspaceId)
  }

  return {
    apiKey: apiKey.trim(),
    organizationId,
    workspaceIds,
  }
}

export function createTallyAdapter(
  options: TallyAdapterOptions = {},
): AccessAdapter {
  const fetchFn: TallyFetchLike =
    options.fetchFn ?? ((input, init) => globalThis.fetch(input, init))
  const baseUrl = (options.baseUrl ?? TALLY_DEFAULT_BASE_URL).replace(
    /\/+$/,
    "",
  )
  const protectedIdentifiers =
    options.protectedIdentifiers !== undefined
      ? [...options.protectedIdentifiers]
      : [...TALLY_DEFAULT_PROTECTED_IDENTIFIERS]
  const protectedRoles =
    options.protectedRoles !== undefined ? [...options.protectedRoles] : []
  const maxWorkspacePages =
    options.maxWorkspacePages ?? DEFAULT_MAX_WORKSPACE_PAGES
  const now = options.now ?? (() => new Date())

  const resolveProtectedIdentifiers = async (
    ctx: AdapterContext,
  ): Promise<string[]> => {
    const raw = await ctx.secrets.getSecret(
      TALLY_SECRET_NAMES.protectedEmails,
      TALLY_ENV_VARS.protectedEmails,
    )
    return [
      ...protectedIdentifiers,
      ...(raw ?? "").split(",").map(normalizeIdentifier).filter(Boolean),
    ]
  }

  const tallyRequest = async (
    apiKey: string,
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
        Authorization: `Bearer ${apiKey}`,
        Accept: "application/json",
        "User-Agent": USER_AGENT,
        ...(hasBody ? { "Content-Type": "application/json" } : {}),
      },
      ...(hasBody ? { body: JSON.stringify(body) } : {}),
    })

    if (!response.ok) {
      const bodyText = await readResponseTextSafe(response)
      const apiMessage = extractTallyErrorMessage(
        bodyText,
        response.statusText || `HTTP ${response.status}`,
      )
      throw new TallyApiError(
        `Tally API ${method} ${url} failed with HTTP ${response.status}: ${apiMessage}`,
        {
          status: response.status,
          responseBody: bodyText || undefined,
        },
      )
    }

    return response
  }

  const getMe = async (apiKey: string): Promise<TallyUser> => {
    const response = await tallyRequest(apiKey, "GET", "/users/me")
    return (await response.json()) as TallyUser
  }

  const resolveOrganizationId = async (
    config: ResolvedTallyConfig,
  ): Promise<{ organizationId: string; me?: TallyUser }> => {
    if (config.organizationId) {
      return { organizationId: config.organizationId }
    }
    const me = await getMe(config.apiKey)
    const orgId =
      typeof me.organizationId === "string" ? me.organizationId.trim() : ""
    if (!orgId) {
      throw new Error(
        "Unable to determine Tally organizationId from GET /users/me; configure tally.organization_id.",
      )
    }
    return { organizationId: orgId, me }
  }

  const listAllWorkspaces = async (
    apiKey: string,
  ): Promise<TallyWorkspace[]> => {
    const workspaces: TallyWorkspace[] = []
    let page = 1
    let hasMore = true

    while (hasMore) {
      if (page > maxWorkspacePages) {
        throw new Error(
          `Tally workspaces pagination exceeded maximum page limit (${maxWorkspacePages}).`,
        )
      }
      const response = await tallyRequest(
        apiKey,
        "GET",
        `/workspaces?page=${page}`,
      )
      const payload = (await response.json()) as {
        items?: unknown
        hasMore?: unknown
      }
      if (Array.isArray(payload.items)) {
        workspaces.push(...(payload.items as TallyWorkspace[]))
      }
      hasMore = payload.hasMore === true
      page += 1
    }

    return workspaces
  }

  const fetchOrgUsersAndInvites = async (
    apiKey: string,
    organizationId: string,
  ): Promise<{
    users: TallyUser[]
    invites: TallyOrganizationInvite[]
  }> => {
    const encodedOrg = encodeURIComponent(organizationId)
    const [usersRes, invitesRes] = await Promise.all([
      tallyRequest(apiKey, "GET", `/organizations/${encodedOrg}/users`),
      tallyRequest(apiKey, "GET", `/organizations/${encodedOrg}/invites`),
    ])

    const [usersPayload, invitesPayload] = await Promise.all([
      usersRes.json(),
      invitesRes.json(),
    ])

    return {
      users: extractArrayPayload<TallyUser>(usersPayload),
      invites: extractArrayPayload<TallyOrganizationInvite>(invitesPayload),
    }
  }

  const mapOrgStateToRecords = (
    users: readonly TallyUser[],
    invites: readonly TallyOrganizationInvite[],
  ): ActualAccessRecord[] => {
    const records: ActualAccessRecord[] = []
    const activeEmails = new Set<string>()
    const seenUserIds = new Set<string>()

    for (const user of users) {
      const email =
        typeof user.email === "string" ? normalizeIdentifier(user.email) : ""
      if (!email) {
        continue
      }
      const userId =
        typeof user.id === "string" && user.id.trim()
          ? user.id.trim()
          : email
      if (seenUserIds.has(userId)) {
        continue
      }
      seenUserIds.add(userId)

      const isDeleted = user.isDeleted === true
      if (!isDeleted) {
        activeEmails.add(email)
      }

      records.push({
        externalId: `${USER_EXTERNAL_ID_PREFIX}${userId}`,
        email,
        role: TALLY_DEFAULT_MEMBER_ROLE,
        status: isDeleted ? "inactive" : "active",
        raw: {
          kind: "user",
          userId,
          ...user,
        },
      })
    }

    const seenInviteEmails = new Set<string>()
    for (const invite of invites) {
      const email =
        typeof invite.email === "string"
          ? normalizeIdentifier(invite.email)
          : ""
      if (!email || activeEmails.has(email) || seenInviteEmails.has(email)) {
        continue
      }
      seenInviteEmails.add(email)

      const inviteId =
        typeof invite.id === "string" && invite.id.trim()
          ? invite.id.trim()
          : email

      records.push({
        externalId: `${INVITE_EXTERNAL_ID_PREFIX}${inviteId}`,
        email,
        role: TALLY_DEFAULT_MEMBER_ROLE,
        status: "pending_invite",
        raw: {
          kind: "invite",
          inviteId,
          ...invite,
        },
      })
    }

    return records
  }

  const adapter: AccessAdapter = {
    id: TALLY_ADAPTER_ID,
    displayName: TALLY_DISPLAY_NAME,
    // Adding is automatic, removing is a manual task.
    mode: "hybrid",
    identityKey: "email",
    requiredSecrets: TALLY_REQUIRED_SECRETS,
    roles: TALLY_ROLES,
    capabilities: TALLY_CAPABILITIES,

    async listAccess(ctx: AdapterContext): Promise<ActualAccessRecord[]> {
      const config = await resolveTallyConfig(ctx, options)
      const { organizationId } = await resolveOrganizationId(config)
      const { users, invites } = await fetchOrgUsersAndInvites(
        config.apiKey,
        organizationId,
      )
      const records = mapOrgStateToRecords(users, invites)

      ctx.logger?.info("Listed Tally organization access", {
        adapterId: TALLY_ADAPTER_ID,
        organizationId,
        usersCount: users.length,
        pendingInvitesCount: invites.length,
        recordsCount: records.length,
      })

      return records
    },

    async dryRunDiff(
      desired: DesiredEntitlement[],
      ctx: AdapterContext,
    ): Promise<AccessDiff> {
      const actual = await adapter.listAccess(ctx)

      // Tally's public API has flat organization membership with no role-change API.
      // Normalize desired roles to "member" while preserving requestedRole in metadata.
      const normalizedDesired: DesiredEntitlement[] = desired.map((entry) => ({
        ...entry,
        targetRole: TALLY_DEFAULT_MEMBER_ROLE,
        metadata: {
          ...(entry.metadata ?? {}),
          ...(entry.targetRole &&
          normalizeIdentifier(entry.targetRole) !== TALLY_DEFAULT_MEMBER_ROLE
            ? { requestedRole: entry.targetRole }
            : {}),
        },
      }))

      const diff = computeAccessDiff({
        adapterId: TALLY_ADAPTER_ID,
        identityKey: adapter.identityKey,
        desired: normalizedDesired,
        actual,
        protectedIdentifiers: await resolveProtectedIdentifiers(ctx),
        protectedRoles,
        bulkRevokeApprovalThreshold: options.bulkRevokeApprovalThreshold,
        requiresApproval: options.requiresApproval,
        now,
      })

      // Adding is automatic; removing is a task for a person (TALLY_MANUAL_REMOVAL_NOTE).
      const removals = diff.toRevoke.map((item): AccessDiffItem => ({
        ...item,
        action: "manual_task",
        reason: `Remove ${item.identifier} from the Tally workspace by hand (Settings → Members)`,
        metadata: { ...(item.metadata ?? {}), originalAction: "revoke" },
      }))
      return { ...diff, toRevoke: [], manualTasks: [...diff.manualTasks, ...removals] }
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
          adapterId: TALLY_ADAPTER_ID,
          action: item.action,
          identifier: item.identifier,
          outcome: "skipped",
          details:
            "Dry-run mode enabled; no Tally organization invitations sent.",
        }))
      }

      const config = await resolveTallyConfig(ctx, options)
      const { organizationId } = await resolveOrganizationId(config)
      const encodedOrg = encodeURIComponent(organizationId)

      let discoveredWorkspaceIds: string[] | null = null
      const resolveDefaultWorkspaceIds = async (): Promise<string[]> => {
        if (config.workspaceIds.length > 0) {
          return config.workspaceIds
        }
        if (discoveredWorkspaceIds === null) {
          const workspaces = await listAllWorkspaces(config.apiKey)
          discoveredWorkspaceIds = dedupeStrings(
            workspaces
              .map((ws) => (typeof ws.id === "string" ? ws.id : ""))
              .filter(Boolean),
          )
        }
        return discoveredWorkspaceIds
      }

      const results: ProvisioningResult[] = []

      for (const item of items) {
        const email = normalizeIdentifier(item.identifier)
        if (!email) {
          results.push({
            adapterId: TALLY_ADAPTER_ID,
            action: item.action,
            identifier: item.identifier,
            outcome: "failed",
            details: "Missing email address for Tally organization invite.",
          })
          continue
        }

        const itemWorkspaceIds = extractItemWorkspaceIds(item.metadata)
        const targetWorkspaceIds =
          itemWorkspaceIds.length > 0
            ? itemWorkspaceIds
            : await resolveDefaultWorkspaceIds()

        if (targetWorkspaceIds.length === 0) {
          results.push({
            adapterId: TALLY_ADAPTER_ID,
            action: item.action,
            identifier: item.identifier,
            outcome: "failed",
            details:
              "No Tally workspace IDs configured or discovered. Configure tally.workspace_id or pass metadata.workspaceIds.",
          })
          continue
        }

        try {
          await tallyRequest(
            config.apiKey,
            "POST",
            `/organizations/${encodedOrg}/invites`,
            {
              workspaceIds: targetWorkspaceIds,
              emails: email,
            },
            ctx.signal,
          )

          results.push({
            adapterId: TALLY_ADAPTER_ID,
            action: item.action,
            identifier: item.identifier,
            outcome: "applied",
            details: `Invited ${email} to Tally organization ${organizationId} workspaces [${targetWorkspaceIds.join(", ")}].`,
          })
        } catch (err) {
          if (err instanceof TallyApiError && err.status === 409) {
            results.push({
              adapterId: TALLY_ADAPTER_ID,
              action: item.action,
              identifier: item.identifier,
              outcome: "skipped",
              details: `${email} is already invited or a member of Tally organization ${organizationId} (HTTP 409 treated idempotently).`,
            })
            continue
          }

          const message = formatErrorDetails(err)
          ctx.logger?.error("Failed to invite user to Tally organization", {
            adapterId: TALLY_ADAPTER_ID,
            organizationId,
            identifier: item.identifier,
            error: message,
          })
          results.push({
            adapterId: TALLY_ADAPTER_ID,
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
          adapterId: TALLY_ADAPTER_ID,
          action: item.action,
          identifier: item.identifier,
          outcome: "skipped",
          details:
            "Dry-run mode enabled; no Tally organization users or invites removed.",
        }))
      }

      const config = await resolveTallyConfig(ctx, options)
      const { organizationId } = await resolveOrganizationId(config)
      const encodedOrg = encodeURIComponent(organizationId)

      const protectedEmails = new Set(
        (await resolveProtectedIdentifiers(ctx)).map(normalizeIdentifier),
      )

      let cachedLookup: {
        usersByEmail: Map<string, string>
        invitesByEmail: Map<string, string>
      } | null = null

      const getEmailLookup = async () => {
        if (cachedLookup) {
          return cachedLookup
        }
        const { users, invites } = await fetchOrgUsersAndInvites(
          config.apiKey,
          organizationId,
        )
        const usersByEmail = new Map<string, string>()
        for (const user of users) {
          if (user.isDeleted === true) {
            continue
          }
          const email =
            typeof user.email === "string"
              ? normalizeIdentifier(user.email)
              : ""
          const id = typeof user.id === "string" ? user.id.trim() : ""
          if (email && id) {
            usersByEmail.set(email, id)
          }
        }
        const invitesByEmail = new Map<string, string>()
        for (const invite of invites) {
          const email =
            typeof invite.email === "string"
              ? normalizeIdentifier(invite.email)
              : ""
          const id = typeof invite.id === "string" ? invite.id.trim() : ""
          if (email && id) {
            invitesByEmail.set(email, id)
          }
        }
        cachedLookup = { usersByEmail, invitesByEmail }
        return cachedLookup
      }

      const results: ProvisioningResult[] = []

      for (const item of items) {
        const email = normalizeIdentifier(item.identifier)
        if (!email) {
          results.push({
            adapterId: TALLY_ADAPTER_ID,
            action: item.action,
            identifier: item.identifier,
            outcome: "failed",
            details: "Missing email address for Tally revocation.",
          })
          continue
        }

        if (protectedEmails.has(email)) {
          results.push({
            adapterId: TALLY_ADAPTER_ID,
            action: item.action,
            identifier: item.identifier,
            outcome: "skipped",
            details: `${email} is a protected Tally account and was not removed.`,
          })
          continue
        }

        let target = parseExternalIdTarget(item.externalId)
        if (!target) {
          try {
            const lookup = await getEmailLookup()
            const matchedUserId = lookup.usersByEmail.get(email)
            const matchedInviteId = lookup.invitesByEmail.get(email)
            if (matchedUserId) {
              target = { kind: "user", id: matchedUserId }
            } else if (matchedInviteId) {
              target = { kind: "invite", id: matchedInviteId }
            }
          } catch (err) {
            const message = formatErrorDetails(err)
            results.push({
              adapterId: TALLY_ADAPTER_ID,
              action: item.action,
              identifier: item.identifier,
              outcome: "failed",
              details: message,
            })
            continue
          }
        }

        if (!target) {
          results.push({
            adapterId: TALLY_ADAPTER_ID,
            action: item.action,
            identifier: item.identifier,
            outcome: "skipped",
            code: "absent",
            details: `${email} was not found as an active user or pending invite in Tally organization ${organizationId}.`,
          })
          continue
        }

        const deletePath =
          target.kind === "invite"
            ? `/organizations/${encodedOrg}/invites/${encodeURIComponent(target.id)}`
            : `/organizations/${encodedOrg}/users/${encodeURIComponent(target.id)}`

        try {
          await tallyRequest(config.apiKey, "DELETE", deletePath, undefined, ctx.signal)
          results.push({
            adapterId: TALLY_ADAPTER_ID,
            action: item.action,
            identifier: item.identifier,
            outcome: "applied",
            details:
              target.kind === "invite"
                ? `Cancelled pending Tally invite (${target.id}) for ${email} in organization ${organizationId}.`
                : `Removed Tally user (${target.id}) ${email} from organization ${organizationId}.`,
          })
        } catch (err) {
          if (err instanceof TallyApiError && err.status === 404) {
            results.push({
              adapterId: TALLY_ADAPTER_ID,
              action: item.action,
              identifier: item.identifier,
              outcome: "skipped",
              code: "absent",
              details: `Tally ${target.kind} (${target.id}) for ${email} was already removed (HTTP 404 treated idempotently).`,
            })
            continue
          }

          const baseMessage = formatErrorDetails(err)
          const message =
            err instanceof TallyApiError &&
            (err.status === 403 ||
              // Live response when the API key's user is not the organization owner.
              err.responseBody?.includes("UNAUTHORIZED_ACTION"))
              ? `${baseMessage} ${TALLY_OWNERSHIP_PREREQUISITE_NOTE}`
              : baseMessage

          ctx.logger?.error("Failed to revoke Tally organization access", {
            adapterId: TALLY_ADAPTER_ID,
            organizationId,
            identifier: item.identifier,
            targetKind: target.kind,
            targetId: target.id,
            error: message,
          })
          results.push({
            adapterId: TALLY_ADAPTER_ID,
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
        const config = await resolveTallyConfig(ctx, options)
        const me = await getMe(config.apiKey)
        const organizationId =
          config.organizationId ??
          (typeof me.organizationId === "string"
            ? me.organizationId.trim()
            : "")

        if (!organizationId) {
          return {
            ok: false,
            details:
              "Authenticated with Tally GET /users/me, but no organizationId was returned or configured.",
          }
        }

        let workspaceSummary = ""
        if (config.workspaceIds.length > 0) {
          const primaryWorkspaceId = config.workspaceIds[0]
          const wsRes = await tallyRequest(
            config.apiKey,
            "GET",
            `/workspaces/${encodeURIComponent(primaryWorkspaceId)}`,
          )
          const ws = (await wsRes.json()) as TallyWorkspace
          workspaceSummary = `; verified workspace ${ws.name ? `"${ws.name}" (${primaryWorkspaceId})` : primaryWorkspaceId}`
        }

        const accountEmail =
          typeof me.email === "string" && me.email.trim()
            ? me.email.trim()
            : "unknown"
        const ownershipWarning =
          normalizeIdentifier(accountEmail) !== "it@tum-blockchain.com"
            ? ` Warning: API key belongs to ${accountEmail} instead of it@tum-blockchain.com. ${TALLY_OWNERSHIP_PREREQUISITE_NOTE}`
            : ""

        return {
          ok: true,
          details: `Authenticated Tally API as ${accountEmail} in organization ${organizationId}${workspaceSummary}.${ownershipWarning}`,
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

export const tallyAdapter: AccessAdapter = createTallyAdapter()
