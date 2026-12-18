import { normalizeIdentifier } from "../../diff"
import type {
  AdapterRole,
  AccessAdapter,
  AdapterContext,
  AdapterHealthCheckResult,
  SecretRequirement,
} from "../../types"
import {
  VAULTWARDEN_REQUIRED_SECRETS,
  createVaultwardenCollectionAdapter,
  type VaultwardenFetchLike,
} from "../vaultwarden"

export type VercelFetchLike = VaultwardenFetchLike

export const VERCEL_ADAPTER_ID = "vercel"
export const VERCEL_DISPLAY_NAME = "Vercel (via Vaultwarden Shared Seat)"
export const DEFAULT_VERCEL_API_BASE_URL = "https://api.vercel.com"
export const VERCEL_EXPECTED_SINGLE_SEAT_EMAIL = "it@tum-blockchain.com"

export const VERCEL_SECRET_NAMES = {
  vercelCollectionId: "vaultwarden.vercel_collection_id",
  apiToken: "vercel.api_token",
  teamId: "vercel.team_id",
} as const

export const VERCEL_ENV_VARS = {
  vercelCollectionId: "VAULTWARDEN_VERCEL_COLLECTION_ID",
  apiToken: "VERCEL_API_TOKEN",
  teamId: "VERCEL_TEAM_ID",
} as const

export const VERCEL_OPTIONAL_AUDIT_SECRETS: readonly SecretRequirement[] = [
  {
    name: VERCEL_SECRET_NAMES.apiToken,
    description:
      "Optional read-only Vercel API token owned by it@tum-blockchain.com for 1-seat Pro drift audits",
    envVar: VERCEL_ENV_VARS.apiToken,
    required: false,
  },
  {
    name: VERCEL_SECRET_NAMES.teamId,
    description:
      "Optional Vercel Team ID (e.g. team_...) for 1-seat Pro drift audits",
    envVar: VERCEL_ENV_VARS.teamId,
    required: false,
  },
] as const

export const VERCEL_REQUIRED_SECRETS: readonly SecretRequirement[] = [
  ...VAULTWARDEN_REQUIRED_SECRETS,
  {
    name: VERCEL_SECRET_NAMES.vercelCollectionId,
    description:
      "Vaultwarden collection UUID containing the shared Vercel Pro login (it@tum-blockchain.com)",
    envVar: VERCEL_ENV_VARS.vercelCollectionId,
    required: true,
  },
  ...VERCEL_OPTIONAL_AUDIT_SECRETS,
] as const

const DEFAULT_PROTECTED_IDENTIFIERS = [VERCEL_EXPECTED_SINGLE_SEAT_EMAIL] as const
const DEFAULT_PROTECTED_ROLES = ["owner"] as const
const DEFAULT_MAX_PAGES = 100

export interface VercelTeamMember {
  uid: string
  email: string
  username?: string
  role: string
  confirmed?: boolean
}

interface VercelMembersResponse {
  members?: VercelTeamMember[]
  pagination?: {
    count?: number
    next?: number | string | null
    prev?: number | string | null
  }
}

export interface VercelSingleSeatAuditOptions {
  apiBaseUrl?: string
  expectedOwnerEmail?: string
  maxPages?: number
}

export interface VercelSingleSeatAuditResult {
  ok: boolean
  teamId: string
  expectedOwnerEmail: string
  totalSeats: number
  ownerSeatPresent: boolean
  authorizedMembers: VercelTeamMember[]
  unauthorizedMembers: VercelTeamMember[]
  details: string
}

// The rules assign "vaultwarden_collection_member"; the collection adapter maps
// the other two to Vaultwarden's read-only and manage collection access.
export const VERCEL_ROLES: readonly AdapterRole[] = [
  { id: "vaultwarden_collection_member", label: "Shared login", privileged: false },
  { id: "read_only", label: "Shared login, view only", privileged: false },
  { id: "manage", label: "Manage the shared login", privileged: true },
]

export interface VercelAdapterOptions {
  fetchFn?: VercelFetchLike
  vercelFetchFn?: VercelFetchLike
  apiBaseUrl?: string
  expectedOwnerEmail?: string
  protectedIdentifiers?: readonly string[]
  protectedRoles?: readonly string[]
  bulkRevokeApprovalThreshold?: number
  readOnly?: boolean
  hidePasswords?: boolean
  manage?: boolean
  includeAccessAllMembers?: boolean
  now?: () => Date
  maxPages?: number
}

export class VercelApiError extends Error {
  readonly status: number
  readonly retryAfterSeconds?: number
  readonly rateLimitRemaining?: number
  readonly responseBody?: string

  constructor(
    message: string,
    details: {
      status: number
      retryAfterSeconds?: number
      rateLimitRemaining?: number
      responseBody?: string
    },
  ) {
    super(message)
    this.name = "VercelApiError"
    this.status = details.status
    this.retryAfterSeconds = details.retryAfterSeconds
    this.rateLimitRemaining = details.rateLimitRemaining
    this.responseBody = details.responseBody
    Object.setPrototypeOf(this, new.target.prototype)
  }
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

function extractVercelErrorMessage(bodyText: string, fallback: string): string {
  if (!bodyText) {
    return fallback
  }
  try {
    const parsed = JSON.parse(bodyText) as {
      error?: { message?: unknown; code?: unknown }
      message?: unknown
    }
    if (
      parsed.error &&
      typeof parsed.error.message === "string" &&
      parsed.error.message.trim()
    ) {
      return parsed.error.message.trim()
    }
    if (typeof parsed.message === "string" && parsed.message.trim()) {
      return parsed.message.trim()
    }
  } catch {
    // Non-JSON error body; fall back to raw snippet.
  }
  return bodyText.slice(0, 300)
}

function buildVercelApiError(
  method: string,
  url: string,
  response: Response,
  bodyText: string,
): VercelApiError {
  const retryAfterSeconds = parseOptionalInt(
    response.headers.get("retry-after"),
  )
  const rateLimitRemaining = parseOptionalInt(
    response.headers.get("ratelimit-remaining") ??
      response.headers.get("x-ratelimit-remaining"),
  )
  const apiMessage = extractVercelErrorMessage(
    bodyText,
    response.statusText || `HTTP ${response.status}`,
  )
  const rateLimitNote =
    response.status === 429 || rateLimitRemaining === 0
      ? retryAfterSeconds !== undefined
        ? ` (rate limited; retry after ${retryAfterSeconds}s)`
        : " (rate limited)"
      : ""

  return new VercelApiError(
    `Vercel API ${method} ${url} failed with HTTP ${response.status}: ${apiMessage}${rateLimitNote}`,
    {
      status: response.status,
      retryAfterSeconds,
      rateLimitRemaining,
      responseBody: bodyText || undefined,
    },
  )
}

function formatErrorDetails(err: unknown): string {
  if (err instanceof VercelApiError) {
    return err.message
  }
  if (err instanceof Error) {
    return err.message
  }
  return String(err)
}

/**
 * Read-only 1-seat Vercel Pro team drift audit.
 *
 * Calls `GET /v3/teams/{teamId}/members` to verify that ONLY the club role account
 * (`it@tum-blockchain.com`) holds a seat on the Vercel Pro team and flags any
 * unauthorized extra `$20/mo` seats.
 */
export async function auditVercelSingleSeat(
  ctx: AdapterContext,
  fetchFn: VercelFetchLike = (input, init) => globalThis.fetch(input, init),
  options: VercelSingleSeatAuditOptions = {},
): Promise<VercelSingleSeatAuditResult> {
  const [rawApiToken, rawTeamId] = await Promise.all([
    ctx.secrets.requireSecret(
      VERCEL_SECRET_NAMES.apiToken,
      VERCEL_ENV_VARS.apiToken,
    ),
    ctx.secrets.requireSecret(
      VERCEL_SECRET_NAMES.teamId,
      VERCEL_ENV_VARS.teamId,
    ),
  ])

  const apiToken = rawApiToken.trim()
  const teamId = rawTeamId.trim()
  const apiBaseUrl = (
    options.apiBaseUrl ?? DEFAULT_VERCEL_API_BASE_URL
  ).replace(/\/+$/, "")
  const expectedOwnerEmail = normalizeIdentifier(
    options.expectedOwnerEmail ?? VERCEL_EXPECTED_SINGLE_SEAT_EMAIL,
  )
  const maxPages = options.maxPages ?? DEFAULT_MAX_PAGES
  const encodedTeamId = encodeURIComponent(teamId)

  const members: VercelTeamMember[] = []
  let until: string | number | null = null
  let pageCount = 0

  while (true) {
    if (pageCount >= maxPages) {
      throw new Error(
        `Vercel pagination exceeded maximum page limit (${maxPages}) for team "${teamId}"`,
      )
    }
    pageCount += 1

    const untilQuery =
      until !== null ? `&until=${encodeURIComponent(String(until))}` : ""
    const url = `${apiBaseUrl}/v3/teams/${encodedTeamId}/members?limit=100${untilQuery}`
    const response = await fetchFn(url, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${apiToken}`,
        Accept: "application/json",
      },
    })

    if (!response.ok) {
      const bodyText = await readResponseTextSafe(response)
      throw buildVercelApiError("GET", url, response, bodyText)
    }

    const payload = (await response.json()) as VercelMembersResponse
    const pageMembers = Array.isArray(payload.members) ? payload.members : []
    members.push(...pageMembers)

    const nextCursor = payload.pagination?.next ?? null
    if (
      nextCursor === null ||
      nextCursor === undefined ||
      String(nextCursor) === "" ||
      String(nextCursor) === String(until)
    ) {
      break
    }
    until = nextCursor
  }

  const authorizedMembers: VercelTeamMember[] = []
  const unauthorizedMembers: VercelTeamMember[] = []

  for (const member of members) {
    const emailNorm =
      typeof member.email === "string" ? normalizeIdentifier(member.email) : ""
    if (emailNorm === expectedOwnerEmail) {
      authorizedMembers.push(member)
    } else {
      unauthorizedMembers.push(member)
    }
  }

  const ownerSeatPresent = authorizedMembers.length > 0
  const ok = ownerSeatPresent && unauthorizedMembers.length === 0

  let details: string
  if (ok) {
    details = `Verified Vercel 1-seat Pro policy for team "${teamId}": only "${expectedOwnerEmail}" holds a team seat.`
  } else if (unauthorizedMembers.length > 0) {
    const extras = unauthorizedMembers
      .map(
        (m) =>
          `${m.email || m.uid} (${typeof m.role === "string" && m.role ? m.role : "UNKNOWN"})`,
      )
      .join(", ")
    const missingOwnerNote = ownerSeatPresent
      ? ""
      : ` Expected owner "${expectedOwnerEmail}" was not found.`
    details = `Vercel 1-seat drift detected on team "${teamId}": unauthorized extra seat(s) beyond "${expectedOwnerEmail}": ${extras}.${missingOwnerNote}`
  } else {
    details = `Vercel 1-seat audit failed on team "${teamId}": expected owner seat "${expectedOwnerEmail}" was not found (${members.length} member(s) returned).`
  }

  ctx.logger?.info("Completed Vercel 1-seat drift audit", {
    adapterId: VERCEL_ADAPTER_ID,
    teamId,
    totalSeats: members.length,
    unauthorizedCount: unauthorizedMembers.length,
    ok,
  })

  return {
    ok,
    teamId,
    expectedOwnerEmail,
    totalSeats: members.length,
    ownerSeatPresent,
    authorizedMembers,
    unauthorizedMembers,
    details,
  }
}

/**
 * Vercel access provisioning adapter backed directly by TBC's Vaultwarden Vercel collection.
 *
 * TBC runs Vercel Pro on a single paid seat (`it@tum-blockchain.com`) whose login lives in
 * Vaultwarden. Granting/revoking Vercel access adds/removes ONLY the Vaultwarden Vercel
 * collection on the member's Vaultwarden account — this adapter NEVER invites additional
 * `$20/mo` Vercel team seats.
 */
export function createVercelAdapter(
  options: VercelAdapterOptions = {},
): AccessAdapter {
  const vaultwardenFetchFn = options.fetchFn
  const vercelFetchFn =
    options.vercelFetchFn ??
    options.fetchFn ??
    ((input, init) => globalThis.fetch(input, init))
  const expectedOwnerEmail =
    options.expectedOwnerEmail ?? VERCEL_EXPECTED_SINGLE_SEAT_EMAIL

  return createVaultwardenCollectionAdapter({
    id: VERCEL_ADAPTER_ID,
    displayName: VERCEL_DISPLAY_NAME,
    roles: VERCEL_ROLES,
    collectionIdSecretName: VERCEL_SECRET_NAMES.vercelCollectionId,
    collectionIdEnvVar: VERCEL_ENV_VARS.vercelCollectionId,
    collectionIdDescription:
      "Vaultwarden collection UUID containing the shared Vercel Pro login (it@tum-blockchain.com)",
    extraSecrets: VERCEL_OPTIONAL_AUDIT_SECRETS,
    fetchFn: vaultwardenFetchFn,
    protectedIdentifiers:
      options.protectedIdentifiers ?? DEFAULT_PROTECTED_IDENTIFIERS,
    protectedRoles: options.protectedRoles ?? DEFAULT_PROTECTED_ROLES,
    bulkRevokeApprovalThreshold: options.bulkRevokeApprovalThreshold,
    readOnly: options.readOnly,
    hidePasswords: options.hidePasswords,
    manage: options.manage,
    includeAccessAllMembers: options.includeAccessAllMembers,
    // The Vercel login gets its own collection (e.g. "IT & Development/Vercel"):
    // access to a collection that also holds IT passwords would expose them.
    dedicatedCollection: true,
    now: options.now,
    extraHealthCheck: async (
      ctx: AdapterContext,
    ): Promise<AdapterHealthCheckResult> => {
      const [apiToken, teamId] = await Promise.all([
        ctx.secrets.getSecret(
          VERCEL_SECRET_NAMES.apiToken,
          VERCEL_ENV_VARS.apiToken,
        ),
        ctx.secrets.getSecret(
          VERCEL_SECRET_NAMES.teamId,
          VERCEL_ENV_VARS.teamId,
        ),
      ])

      if (!apiToken?.trim() || !teamId?.trim()) {
        return {
          ok: true,
          details:
            "Optional Vercel 1-seat drift audit skipped (vercel.api_token and vercel.team_id not both configured).",
        }
      }

      try {
        const audit = await auditVercelSingleSeat(ctx, vercelFetchFn, {
          apiBaseUrl: options.apiBaseUrl,
          expectedOwnerEmail,
          maxPages: options.maxPages,
        })
        return {
          ok: audit.ok,
          details: audit.details,
        }
      } catch (err) {
        return {
          ok: false,
          details: `Vercel 1-seat drift audit error: ${formatErrorDetails(err)}`,
        }
      }
    },
  })
}

export const vercelAdapter: AccessAdapter = createVercelAdapter()
