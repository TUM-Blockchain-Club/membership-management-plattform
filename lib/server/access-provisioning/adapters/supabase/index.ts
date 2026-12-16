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

export const SUPABASE_ADAPTER_ID = "supabase"
export const SUPABASE_DEFAULT_BASE_URL = "https://api.supabase.com"

export const SUPABASE_SECRET_NAMES = {
  managementPat: "supabase.management_pat",
  orgSlug: "supabase.org_slug",
} as const

export const SUPABASE_ENV_VARS = {
  managementPat: "SUPABASE_MANAGEMENT_PAT",
  orgSlug: "SUPABASE_ORG_SLUG",
} as const

export const SUPABASE_DEFAULT_PROTECTED_IDENTIFIERS = [
  "it@tum-blockchain.com",
] as const

export const SUPABASE_PROTECTED_ROLES = ["Owner"] as const

// Organization roles accepted by the Management API, in the casing the rules use. Owner is protected.
export const SUPABASE_ROLES: readonly AdapterRole[] = [
  { id: "Read-only", label: "Read-only", privileged: false },
  { id: "Developer", label: "Developer", privileged: false },
  { id: "Administrator", label: "Administrator", privileged: true },
]

export const SUPABASE_MANUAL_TASK_OWNER_ROLE = "Head of IT"

/** Role names accepted by the Management API v2 invitation and role endpoints. */
const SUPABASE_API_ROLES = new Set([
  "owner",
  "administrator",
  "developer",
  "read-only",
])

const SUPABASE_APPROVAL_REQUIRED_ROLES = new Set(["owner", "administrator"])

export interface SupabaseAdapterOptions {
  fetchFn?: typeof fetch
  baseUrl?: string
  protectedIdentifiers?: readonly string[]
  protectedRoles?: readonly string[]
  bulkRevokeApprovalThreshold?: number
}

interface SupabaseOrgMemberPayload {
  user_id?: string | number
  id?: string | number
  user_name?: string
  email?: string
  role_name?: string
  role?: string
  mfa_enabled?: boolean
  invited_id?: string | number | null
  invited_at?: string | null
  [key: string]: unknown
}

interface SupabaseCredentials {
  pat: string
  orgSlug: string
}

const SUPABASE_REQUIRED_SECRETS: readonly SecretRequirement[] = [
  {
    name: SUPABASE_SECRET_NAMES.managementPat,
    description:
      "Scoped Supabase Management API Personal Access Token (sbp_...) owned by the club role account",
    envVar: SUPABASE_ENV_VARS.managementPat,
    required: true,
  },
  {
    name: SUPABASE_SECRET_NAMES.orgSlug,
    description: "Target Supabase organization slug",
    envVar: SUPABASE_ENV_VARS.orgSlug,
    required: true,
  },
] as const

const SUPABASE_CAPABILITIES: AdapterCapabilities = {
  canList: true,
  canGrant: true,
  canRevoke: true,
  canUpdateRole: true,
  supportsDryRun: true,
}

function normalizeBaseUrl(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, "")
  if (!trimmed) {
    throw new Error("Supabase adapter baseUrl must be non-empty")
  }
  return trimmed
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function extractErrorMessage(bodyText: string, status: number): string {
  const trimmed = bodyText.trim()
  if (!trimmed) {
    return `HTTP ${status}`
  }

  try {
    const parsed: unknown = JSON.parse(trimmed)
    if (isRecord(parsed)) {
      if (typeof parsed.message === "string" && parsed.message.trim()) {
        return `HTTP ${status}: ${parsed.message.trim()}`
      }
      if (typeof parsed.msg === "string" && parsed.msg.trim()) {
        return `HTTP ${status}: ${parsed.msg.trim()}`
      }
      if (typeof parsed.error === "string" && parsed.error.trim()) {
        return `HTTP ${status}: ${parsed.error.trim()}`
      }
      if (
        isRecord(parsed.error) &&
        typeof parsed.error.message === "string" &&
        parsed.error.message.trim()
      ) {
        return `HTTP ${status}: ${parsed.error.message.trim()}`
      }
    }
  } catch {
    // Fall back to raw response snippet below.
  }

  const snippet = trimmed.length > 240 ? `${trimmed.slice(0, 240)}...` : trimmed
  return `HTTP ${status}: ${snippet}`
}

class SupabaseApiError extends Error {
  readonly status: number

  constructor(status: number, bodyText: string) {
    super(extractErrorMessage(bodyText, status))
    this.name = "SupabaseApiError"
    this.status = status
  }
}

/**
 * Supabase answers 402 when the organization plan does not include an endpoint.
 * Invitations and role changes need Team or Enterprise; member removal does not.
 */
function isPlanGatedError(error: unknown): boolean {
  return error instanceof SupabaseApiError && error.status === 402
}

function buildManualTeamInstruction(
  item: AccessDiffItem,
  orgSlug: string,
): string {
  const teamUrl = `https://supabase.com/dashboard/org/${encodeURIComponent(orgSlug)}/team`
  let actionText: string
  if (item.action === "revoke") {
    actionText = `Remove ${item.identifier} from the Supabase organization`
  } else if (item.action === "update") {
    actionText = `Change ${item.identifier} from "${item.currentRole ?? "current role"}" to "${item.desiredRole}"`
  } else {
    actionText = `Invite ${item.identifier} with role "${item.desiredRole}"`
  }
  return `${actionText} at ${teamUrl}. Assign to ${SUPABASE_MANUAL_TASK_OWNER_ROLE}. The organization's Supabase plan does not allow this change through the API (HTTP 402); the next member scan verifies it.`
}

function formatThrownError(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function extractMembersArray(payload: unknown): SupabaseOrgMemberPayload[] {
  if (Array.isArray(payload)) {
    return payload.filter(isRecord) as SupabaseOrgMemberPayload[]
  }
  if (isRecord(payload)) {
    for (const key of ["members", "data"]) {
      const candidate = payload[key]
      if (Array.isArray(candidate)) {
        return candidate.filter(isRecord) as SupabaseOrgMemberPayload[]
      }
    }
  }
  throw new Error(
    "Unexpected Supabase organization members response format: expected an array",
  )
}

function mapSupabaseMember(
  member: SupabaseOrgMemberPayload,
): ActualAccessRecord {
  const email =
    typeof member.email === "string" && member.email.trim().length > 0
      ? member.email.trim()
      : undefined
  const rawExternalId = member.user_id ?? member.id ?? email ?? ""
  const externalId = String(rawExternalId).trim()

  if (!externalId) {
    throw new Error("Supabase organization member is missing user_id and email")
  }

  const rawRole =
    typeof member.role_name === "string" && member.role_name.trim().length > 0
      ? member.role_name.trim()
      : typeof member.role === "string" && member.role.trim().length > 0
        ? member.role.trim()
        : "Developer"

  return {
    externalId,
    ...(email ? { email } : {}),
    role: rawRole,
    status: "active",
    raw: { ...member },
  }
}

async function resolveCredentials(
  ctx: AdapterContext,
): Promise<SupabaseCredentials> {
  const pat = await ctx.secrets.requireSecret(
    SUPABASE_SECRET_NAMES.managementPat,
    SUPABASE_ENV_VARS.managementPat,
  )
  const orgSlug = await ctx.secrets.requireSecret(
    SUPABASE_SECRET_NAMES.orgSlug,
    SUPABASE_ENV_VARS.orgSlug,
  )
  return {
    pat: pat.trim(),
    orgSlug: orgSlug.trim(),
  }
}

export function createSupabaseAdapter(
  options: SupabaseAdapterOptions = {},
): AccessAdapter {
  const baseUrl = normalizeBaseUrl(options.baseUrl ?? SUPABASE_DEFAULT_BASE_URL)
  const protectedIdentifiers = options.protectedIdentifiers
    ? [...options.protectedIdentifiers]
    : [...SUPABASE_DEFAULT_PROTECTED_IDENTIFIERS]
  const protectedRoles = options.protectedRoles
    ? [...options.protectedRoles]
    : [...SUPABASE_PROTECTED_ROLES]

  const protectedIdSet = new Set(
    protectedIdentifiers.map(normalizeIdentifier).filter(Boolean),
  )
  const protectedRoleSet = new Set(
    protectedRoles.map(normalizeIdentifier).filter(Boolean),
  )

  const resolveFetch = (): typeof fetch => options.fetchFn ?? fetch

  const requestJson = async (
    creds: SupabaseCredentials,
    method: string,
    path: string,
    body?: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<unknown> => {
    const fetchImpl = resolveFetch()
    const headers: Record<string, string> = {
      Authorization: `Bearer ${creds.pat}`,
      Accept: "application/json",
    }

    const init: RequestInit = {
      method,
      headers,
      ...(signal ? { signal } : {}),
    }

    if (body !== undefined) {
      headers["Content-Type"] = "application/json"
      init.body = JSON.stringify(body)
    }

    const response = await fetchImpl(`${baseUrl}${path}`, init)
    const responseText = await response.text()

    if (!response.ok) {
      throw new SupabaseApiError(response.status, responseText)
    }

    if (!responseText.trim()) {
      return null
    }

    try {
      return JSON.parse(responseText) as unknown
    } catch {
      return responseText
    }
  }

  const fetchMembersWithCredentials = async (
    creds: SupabaseCredentials,
    signal?: AbortSignal,
  ): Promise<ActualAccessRecord[]> => {
    const encodedSlug = encodeURIComponent(creds.orgSlug)
    const payload = await requestJson(
      creds,
      "GET",
      `/v1/organizations/${encodedSlug}/members`,
      undefined,
      signal,
    )
    const members = extractMembersArray(payload)
    return members.map(mapSupabaseMember)
  }

  const toErrorResult = (
    item: AccessDiffItem,
    error: unknown,
    orgSlug: string,
    ctx: AdapterContext,
  ): ProvisioningResult => {
    const base = {
      adapterId: SUPABASE_ADAPTER_ID,
      action: item.action,
      identifier: item.identifier,
    }
    if (isPlanGatedError(error)) {
      ctx.logger?.info("Queued manual Supabase organization task", base)
      return {
        ...base,
        outcome: "queued_manual",
        details: buildManualTeamInstruction(item, orgSlug),
      }
    }
    const message = formatThrownError(error)
    ctx.logger?.error("Supabase organization change failed", {
      ...base,
      error: message,
    })
    return { ...base, outcome: "failed", details: message }
  }

  const isProtectedItem = (
    identifier: string,
    role?: string,
    record?: ActualAccessRecord,
  ): boolean => {
    if (protectedIdSet.has(normalizeIdentifier(identifier))) {
      return true
    }
    if (record?.email && protectedIdSet.has(normalizeIdentifier(record.email))) {
      return true
    }
    if (role && protectedRoleSet.has(normalizeIdentifier(role))) {
      return true
    }
    if (record?.role && protectedRoleSet.has(normalizeIdentifier(record.role))) {
      return true
    }
    return false
  }

  const listAccess = async (
    ctx: AdapterContext,
  ): Promise<ActualAccessRecord[]> => {
    const creds = await resolveCredentials(ctx)
    ctx.logger?.info("Listing Supabase organization members", {
      adapterId: SUPABASE_ADAPTER_ID,
      orgSlug: creds.orgSlug,
    })
    return fetchMembersWithCredentials(creds)
  }

  const dryRunDiff = async (
    desired: DesiredEntitlement[],
    ctx: AdapterContext,
  ): Promise<AccessDiff> => {
    const actual = await listAccess(ctx)
    return computeAccessDiff({
      adapterId: SUPABASE_ADAPTER_ID,
      identityKey: "email",
      desired,
      actual,
      protectedIdentifiers,
      protectedRoles,
      bulkRevokeApprovalThreshold: options.bulkRevokeApprovalThreshold,
      requiresApproval: (item: AccessDiffItem) => {
        if (item.action !== "grant" && item.action !== "update") {
          return false
        }
        const desiredRole = item.desiredRole
          ? normalizeIdentifier(item.desiredRole)
          : ""
        return SUPABASE_APPROVAL_REQUIRED_ROLES.has(desiredRole)
      },
    })
  }

  const grantAccess = async (
    items: AccessDiffItem[],
    ctx: AdapterContext,
  ): Promise<ProvisioningResult[]> => {
    if (items.length === 0) {
      return []
    }

    const creds = await resolveCredentials(ctx)

    if (ctx.dryRun) {
      return items.map((item) => ({
        adapterId: SUPABASE_ADAPTER_ID,
        action: item.action,
        identifier: item.identifier,
        outcome: "skipped",
        details: "Dry-run mode enabled; no Supabase organization mutation performed.",
      }))
    }

    const encodedSlug = encodeURIComponent(creds.orgSlug)
    let memberIndex: Map<string, ActualAccessRecord> | null = null

    const ensureMemberIndex = async (): Promise<
      Map<string, ActualAccessRecord>
    > => {
      if (memberIndex) {
        return memberIndex
      }
      const members = await fetchMembersWithCredentials(creds, ctx.signal)
      memberIndex = new Map<string, ActualAccessRecord>()
      for (const member of members) {
        const key = normalizeIdentifier(member.email ?? member.externalId)
        if (key) {
          memberIndex.set(key, member)
        }
      }
      return memberIndex
    }

    const results: ProvisioningResult[] = []

    for (const item of items) {
      if (item.action !== "grant" && item.action !== "update") {
        results.push({
          adapterId: SUPABASE_ADAPTER_ID,
          action: item.action,
          identifier: item.identifier,
          outcome: "skipped",
          details: `Unsupported action "${item.action}" for Supabase grantAccess.`,
        })
        continue
      }

      const desiredRole = item.desiredRole?.trim()
      if (!desiredRole) {
        results.push({
          adapterId: SUPABASE_ADAPTER_ID,
          action: item.action,
          identifier: item.identifier,
          outcome: "failed",
          details: "Missing desiredRole for Supabase organization access grant.",
        })
        continue
      }

      try {
        const apiRole = normalizeIdentifier(desiredRole)
        if (!SUPABASE_API_ROLES.has(apiRole)) {
          results.push({
            adapterId: SUPABASE_ADAPTER_ID,
            action: item.action,
            identifier: item.identifier,
            outcome: "failed",
            details: `Unknown Supabase organization role "${desiredRole}".`,
          })
          continue
        }

        if (item.action === "grant") {
          await requestJson(
            creds,
            "POST",
            `/v2/organizations/${encodedSlug}/members/invitations`,
            {
              data: [
                {
                  type: "organization_invitation",
                  attributes: { email: item.identifier, role: apiRole },
                },
              ],
            },
            ctx.signal,
          )
          results.push({
            adapterId: SUPABASE_ADAPTER_ID,
            action: item.action,
            identifier: item.identifier,
            outcome: "applied",
            details: `Invited ${item.identifier} to Supabase organization "${creds.orgSlug}" with role "${desiredRole}".`,
          })
          continue
        }

        // Re-checked at write time, not only in the diff: the plan may be old,
        // and the live role decides. A protected member's role is changed by hand.
        const live = (await ensureMemberIndex()).get(normalizeIdentifier(item.identifier))
        if (isProtectedItem(item.identifier, item.currentRole, live)) {
          results.push({
            adapterId: SUPABASE_ADAPTER_ID,
            action: item.action,
            identifier: item.identifier,
            outcome: "skipped",
            code: "protected",
            details: `Refused: ${item.identifier} is a protected Supabase member or role (${live?.role ?? item.currentRole ?? item.identifier}); its role is changed by hand.`,
          })
          continue
        }

        const memberId = item.externalId?.trim() || live?.externalId
        if (!memberId) {
          results.push({
            adapterId: SUPABASE_ADAPTER_ID,
            action: item.action,
            identifier: item.identifier,
            outcome: "failed",
            details: `Unable to resolve Supabase member ID for "${item.identifier}".`,
          })
          continue
        }

        await requestJson(
          creds,
          "PATCH",
          `/v2/organizations/${encodedSlug}/members/${encodeURIComponent(memberId)}/roles`,
          {
            data: {
              type: "organization_member_role",
              attributes: { role: apiRole },
            },
          },
          ctx.signal,
        )
        results.push({
          adapterId: SUPABASE_ADAPTER_ID,
          action: item.action,
          identifier: item.identifier,
          outcome: "applied",
          details: `Updated Supabase role for ${item.identifier} to "${desiredRole}".`,
        })
      } catch (error) {
        results.push(toErrorResult(item, error, creds.orgSlug, ctx))
      }
    }

    return results
  }

  const revokeAccess = async (
    items: AccessDiffItem[],
    ctx: AdapterContext,
  ): Promise<ProvisioningResult[]> => {
    if (items.length === 0) {
      return []
    }

    const creds = await resolveCredentials(ctx)

    if (ctx.dryRun) {
      return items.map((item) => ({
        adapterId: SUPABASE_ADAPTER_ID,
        action: item.action,
        identifier: item.identifier,
        outcome: "skipped",
        details:
          "Dry-run mode enabled; no Supabase organization member removal performed.",
      }))
    }

    const encodedSlug = encodeURIComponent(creds.orgSlug)
    let memberIndex: Map<string, ActualAccessRecord> | null = null

    const ensureMemberIndex = async (): Promise<
      Map<string, ActualAccessRecord>
    > => {
      if (memberIndex) {
        return memberIndex
      }
      const members = await fetchMembersWithCredentials(creds, ctx.signal)
      memberIndex = new Map<string, ActualAccessRecord>()
      for (const member of members) {
        const key = normalizeIdentifier(member.email ?? member.externalId)
        if (key) {
          memberIndex.set(key, member)
        }
      }
      return memberIndex
    }

    const results: ProvisioningResult[] = []

    for (const item of items) {
      if (isProtectedItem(item.identifier, item.currentRole)) {
        results.push({
          adapterId: SUPABASE_ADAPTER_ID,
          action: item.action,
          identifier: item.identifier,
          outcome: "skipped",
          details: `Skipped revocation of protected Supabase member or role (${item.currentRole ?? item.identifier}).`,
        })
        continue
      }

      try {
        let userId = item.externalId?.trim()
        let resolvedRecord: ActualAccessRecord | undefined

        if (!userId) {
          const members = await ensureMemberIndex()
          resolvedRecord = members.get(normalizeIdentifier(item.identifier))
          userId = resolvedRecord?.externalId
        }

        if (
          resolvedRecord &&
          isProtectedItem(item.identifier, item.currentRole, resolvedRecord)
        ) {
          results.push({
            adapterId: SUPABASE_ADAPTER_ID,
            action: item.action,
            identifier: item.identifier,
            outcome: "skipped",
            details: `Skipped revocation of protected Supabase member or role (${resolvedRecord.role}).`,
          })
          continue
        }

        // The index is the live member list, so not finding the address means the
        // access is already gone: the revoke is done, not failed.
        if (!userId) {
          results.push({
            adapterId: SUPABASE_ADAPTER_ID,
            action: item.action,
            identifier: item.identifier,
            outcome: "skipped",
            code: "absent",
            details: `${item.identifier} is not a member of Supabase organization "${creds.orgSlug}".`,
          })
          continue
        }

        try {
          await requestJson(
            creds,
            "DELETE",
            `/v2/organizations/${encodedSlug}/members/${encodeURIComponent(userId)}`,
            undefined,
            ctx.signal,
          )
        } catch (error) {
          if (!(error instanceof SupabaseApiError && error.status === 404)) throw error
          results.push({
            adapterId: SUPABASE_ADAPTER_ID,
            action: item.action,
            identifier: item.identifier,
            outcome: "skipped",
            code: "absent",
            details: `${item.identifier} was already removed from Supabase organization "${creds.orgSlug}".`,
          })
          continue
        }

        results.push({
          adapterId: SUPABASE_ADAPTER_ID,
          action: item.action,
          identifier: item.identifier,
          outcome: "applied",
          details: `Removed ${item.identifier} from Supabase organization "${creds.orgSlug}".`,
        })
      } catch (error) {
        results.push(toErrorResult(item, error, creds.orgSlug, ctx))
      }
    }

    return results
  }

  const healthCheck = async (
    ctx: AdapterContext,
  ): Promise<AdapterHealthCheckResult> => {
    try {
      const creds = await resolveCredentials(ctx)
      const members = await fetchMembersWithCredentials(creds)
      return {
        ok: true,
        details: `Connected to Supabase organization "${creds.orgSlug}" (${members.length} members).`,
      }
    } catch (error) {
      return {
        ok: false,
        details: formatThrownError(error),
      }
    }
  }

  return {
    id: SUPABASE_ADAPTER_ID,
    displayName: "Supabase Organization",
    mode: "hybrid",
    identityKey: "email",
    requiredSecrets: SUPABASE_REQUIRED_SECRETS,
    roles: SUPABASE_ROLES,
    capabilities: SUPABASE_CAPABILITIES,
    listAccess,
    dryRunDiff,
    grantAccess,
    revokeAccess,
    healthCheck,
  }
}

export const supabaseAdapter: AccessAdapter = createSupabaseAdapter()
