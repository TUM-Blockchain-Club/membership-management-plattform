import 'server-only'
import { createHash } from "node:crypto"
import type {
AdapterContext
} from "../../types"
import { VaultwardenFetchLike,VaultwardenApiMode,VaultwardenCollectionAssignment,VaultwardenPublicMember,VaultwardenPublicCollection } from './types'
import { isRecord,mapVaultwardenMemberTypeToRole,buildNativeCustomPermissions } from './mapping'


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
export const TOKEN_REFRESH_BUFFER_MS = 60_000
export const DEFAULT_TOKEN_LIFETIME_SECONDS = 3600

export interface VaultwardenCredentials {
  baseUrl: string
  clientId: string
  clientSecret: string
  organizationId?: string
  apiMode: VaultwardenApiMode
}

export interface TokenResponsePayload {
  access_token?: unknown
  expires_in?: unknown
  token_type?: unknown
  error?: unknown
  error_description?: unknown
}

export interface ProfileOrganizationSummary {
  id?: unknown
  name?: unknown
  type?: unknown
  status?: unknown
}

export interface VaultwardenApiClient {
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

export function parseOptionalInt(value: string | null): number | undefined {
  if (!value) {
    return undefined
  }
  const parsed = Number.parseInt(value, 10)
  return Number.isFinite(parsed) ? parsed : undefined
}

export async function readResponseTextSafe(response: Response): Promise<string> {
  try {
    return await response.text()
  } catch {
    return ""
  }
}

export async function readJsonOptional(response: Response): Promise<unknown> {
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

export function extractApiErrorMessage(bodyText: string, fallback: string): string {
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

export function buildVaultwardenApiError(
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

export function formatErrorDetails(err: unknown): string {
  if (err instanceof VaultwardenApiError) {
    return err.message
  }
  if (err instanceof Error) {
    return err.message
  }
  return String(err)
}

export const NATIVE_DEVICE_NAME = "tbc-access-provisioning"
export const NATIVE_DEVICE_TYPE = "21" // Bitwarden SDK / automated client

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

export function normalizeBaseUrl(rawBaseUrl: string): string {
  const trimmed = rawBaseUrl.trim().replace(/\/+$/, "")
  if (!trimmed) {
    throw new Error("Vaultwarden base_url secret must be non-empty.")
  }
  return trimmed
}

export async function resolveVaultwardenCredentials(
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

export function extractListData<T>(payload: unknown): T[] {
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
export function createVaultwardenApiClient(options: {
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
  ): Promise<Response> => {
    const creds = await resolveVaultwardenCredentials(ctx)
    // Every request of an operation, the token included, stops when the caller aborts.
    const signal = ctx.signal
    const accessToken = await getAccessToken(creds, signal)

    if (creds.apiMode === "native") {
      const orgId = await resolveNativeOrganizationId(creds, accessToken, signal)
      const encodedOrgId = encodeURIComponent(orgId)
      return requestWithToken(
        creds.baseUrl,
        accessToken,
        method,
        nativePathBuilder(encodedOrgId),
        body?.nativeBody,
        signal,
      )
    }

    return requestWithToken(
      creds.baseUrl,
      accessToken,
      method,
      publicPath,
      body?.publicBody,
      signal,
    )
  }

  return {
    async listRawMembers(ctx: AdapterContext): Promise<VaultwardenPublicMember[]> {
      const response = await requestApi(
        ctx,
        "GET",
        "/public/members",
        (orgId) => `/api/organizations/${orgId}/users?includeCollections=true`,
      )
      const payload = await readJsonOptional(response)
      return extractListData<VaultwardenPublicMember>(payload)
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
        type: payload.type,
        collections: payload.collections,
        permissions: buildNativeCustomPermissions(
          payload.type,
          payload.accessAll,
        ),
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
        type: payload.type,
        collections: payload.collections,
        groups: payload.groups ?? [],
        permissions: buildNativeCustomPermissions(
          payload.type,
          payload.accessAll,
        ),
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
