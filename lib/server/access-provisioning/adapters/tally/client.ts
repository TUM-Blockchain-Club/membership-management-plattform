import 'server-only'
import type {
AccessDiffItem,AdapterContext
} from "../../types"
import { TALLY_SECRET_NAMES,TALLY_ENV_VARS } from './constants'
import { dedupeStrings,parseTallyWorkspaceIds } from './mapping'


export const DEFAULT_MAX_WORKSPACE_PAGES = 50
export const USER_AGENT = "tbc-membership-access-provisioning"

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

export async function readResponseTextSafe(response: Response): Promise<string> {
  try {
    return await response.text()
  } catch {
    return ""
  }
}

export function extractTallyErrorMessage(bodyText: string, fallback: string): string {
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

export function formatErrorDetails(err: unknown): string {
  if (err instanceof TallyApiError) {
    return err.message
  }
  if (err instanceof Error) {
    return err.message
  }
  return String(err)
}

export function extractArrayPayload<T>(payload: unknown): T[] {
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

export interface ResolvedTallyConfig {
  apiKey: string
  organizationId?: string
  workspaceIds: string[]
}

export async function resolveTallyConfig(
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
