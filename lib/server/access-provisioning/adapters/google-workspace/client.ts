import 'server-only'

import { createSign } from "node:crypto"

export type GoogleWorkspaceFetchLike = (
  input: string,
  init?: RequestInit,
) => Promise<Response>

export interface GoogleServiceAccountCredentials {
  serviceAccountEmail: string
  privateKey: string
  delegatedAdminEmail: string
}

export interface GoogleWorkspaceClientOptions {
  fetchFn?: GoogleWorkspaceFetchLike
  directoryApiBaseUrl?: string
  tokenUrl?: string
  scopes?: readonly string[]
  now?: () => number
  jwtTtlSeconds?: number
  maxPages?: number
  pageSize?: number
}

export type GoogleGroupMemberRole = "MEMBER" | "MANAGER" | "OWNER"

export interface GoogleDirectoryGroup {
  id?: string
  email?: string
  name?: string
  description?: string
  directMembersCount?: string
  [key: string]: unknown
}

export interface GoogleDirectoryGroupMember {
  id?: string
  email?: string
  role?: string
  type?: string
  status?: string
  delivery_settings?: string
  [key: string]: unknown
}

export interface GoogleDirectoryUser {
  primaryEmail?: string
  isAdmin?: boolean
  isDelegatedAdmin?: boolean
  suspended?: boolean
  [key: string]: unknown
}

export interface GoogleAccessToken {
  accessToken: string
  expiresAt: string
}

export interface GoogleWorkspaceClient {
  getAccessToken(): Promise<GoogleAccessToken>
  getGroup(groupKey: string): Promise<GoogleDirectoryGroup>
  /** Every group of the domain. Needs only the group read scope. */
  listGroups(domain: string): Promise<GoogleDirectoryGroup[]>
  /** The user, or null when there is none (HTTP 404). Reads `isAdmin` for super admins. */
  /** Every user account of the domain with its suspended and admin flags. Read-only. */
  listUsers(domain: string): Promise<GoogleDirectoryUser[]>
  getUser(userKey: string): Promise<GoogleDirectoryUser | null>
  listGroupMembers(groupKey: string): Promise<GoogleDirectoryGroupMember[]>
  /** The live membership, or null when the address is not in the group (HTTP 404). */
  getGroupMember(
    groupKey: string,
    memberKey: string,
  ): Promise<GoogleDirectoryGroupMember | null>
  addGroupMember(
    groupKey: string,
    email: string,
    role?: GoogleGroupMemberRole,
  ): Promise<GoogleDirectoryGroupMember>
  updateGroupMember(
    groupKey: string,
    memberKey: string,
    role: GoogleGroupMemberRole,
  ): Promise<GoogleDirectoryGroupMember>
  removeGroupMember(groupKey: string, memberKey: string): Promise<void>
  /**
   * Suspends the account (users.patch `{ suspended: true }`). Needs the
   * GOOGLE_WORKSPACE_USER_WRITE_SCOPE, which the default read scopes leave out.
   */
  suspendUser(userKey: string): Promise<GoogleDirectoryUser>
}

export const DEFAULT_GOOGLE_DIRECTORY_API_BASE_URL =
  "https://admin.googleapis.com/admin/directory/v1"
export const DEFAULT_GOOGLE_OAUTH_TOKEN_URL =
  "https://oauth2.googleapis.com/token"
export const GOOGLE_JWT_BEARER_GRANT_TYPE =
  "urn:ietf:params:oauth:grant-type:jwt-bearer"
export const DEFAULT_GOOGLE_WORKSPACE_SCOPES = [
  "https://www.googleapis.com/auth/admin.directory.group.readonly",
  "https://www.googleapis.com/auth/admin.directory.group.member",
  "https://www.googleapis.com/auth/admin.directory.user.readonly",
] as const
/**
 * Changes user accounts. Requested only by the client that suspends an account, so every
 * read keeps the read-only user scope. Must be authorised in domain-wide delegation.
 */
export const GOOGLE_WORKSPACE_USER_WRITE_SCOPE = "https://www.googleapis.com/auth/admin.directory.user"
export const DEFAULT_GOOGLE_JWT_TTL_SECONDS = 3600

const DEFAULT_MAX_PAGES = 100
const DEFAULT_PAGE_SIZE = 200
const TOKEN_REFRESH_BUFFER_MS = 60_000
const DEFAULT_TOKEN_LIFETIME_MS = 55 * 60_000
const USER_AGENT = "tbc-membership-access-provisioning"

export class GoogleWorkspaceApiError extends Error {
  readonly status: number
  readonly reason?: string
  readonly responseBody?: string

  constructor(
    message: string,
    details: {
      status: number
      reason?: string
      responseBody?: string
    },
  ) {
    super(message)
    this.name = "GoogleWorkspaceApiError"
    this.status = details.status
    this.reason = details.reason
    this.responseBody = details.responseBody
    Object.setPrototypeOf(this, new.target.prototype)
  }
}

export function normalizePrivateKeyPem(privateKey: string): string {
  return privateKey.replace(/\\n/g, "\n").trim()
}

export interface SignGoogleServiceAccountJwtInput {
  serviceAccountEmail: string
  privateKey: string
  delegatedAdminEmail: string
  scopes?: readonly string[]
  tokenUrl?: string
  nowMs?: number
  ttlSeconds?: number
}

export function signGoogleServiceAccountJwt(
  input: SignGoogleServiceAccountJwtInput,
): string {
  const serviceAccountEmail = input.serviceAccountEmail.trim()
  if (!serviceAccountEmail) {
    throw new Error(
      "Google Service Account email is required to sign a domain-wide delegation JWT.",
    )
  }

  const delegatedAdminEmail = input.delegatedAdminEmail.trim()
  if (!delegatedAdminEmail) {
    throw new Error(
      "Google delegated admin email (sub) is required to sign a domain-wide delegation JWT.",
    )
  }

  const normalizedKey = normalizePrivateKeyPem(input.privateKey)
  if (!normalizedKey) {
    throw new Error(
      "Google Service Account private key is required to sign a domain-wide delegation JWT.",
    )
  }

  const scopes =
    input.scopes && input.scopes.length > 0
      ? input.scopes
      : DEFAULT_GOOGLE_WORKSPACE_SCOPES
  const scopeStr = scopes
    .map((scope) => scope.trim())
    .filter(Boolean)
    .join(" ")
  if (!scopeStr) {
    throw new Error("At least one Google OAuth scope is required.")
  }

  const audience = (input.tokenUrl ?? DEFAULT_GOOGLE_OAUTH_TOKEN_URL).trim()
  const nowMs = input.nowMs ?? Date.now()
  const ttlSeconds = input.ttlSeconds ?? DEFAULT_GOOGLE_JWT_TTL_SECONDS
  const iat = Math.floor(nowMs / 1000)
  const exp = iat + ttlSeconds

  const encodedHeader = Buffer.from(
    JSON.stringify({ alg: "RS256", typ: "JWT" }),
    "utf8",
  ).toString("base64url")
  const encodedPayload = Buffer.from(
    JSON.stringify({
      iss: serviceAccountEmail,
      sub: delegatedAdminEmail,
      scope: scopeStr,
      aud: audience,
      iat,
      exp,
    }),
    "utf8",
  ).toString("base64url")

  const signingInput = `${encodedHeader}.${encodedPayload}`
  const signer = createSign("RSA-SHA256")
  signer.update(signingInput)
  signer.end()
  const signature = signer.sign(normalizedKey, "base64url")

  return `${signingInput}.${signature}`
}

async function readResponseTextSafe(response: Response): Promise<string> {
  try {
    return await response.text()
  } catch {
    return ""
  }
}

function parseGoogleErrorBody(
  bodyText: string,
  fallback: string,
): { message: string; reason?: string } {
  const trimmed = bodyText.trim()
  if (!trimmed) {
    return { message: fallback }
  }

  try {
    const parsed = JSON.parse(trimmed) as {
      error?:
        | string
        | {
            message?: unknown
            errors?: Array<{ reason?: unknown; message?: unknown }>
          }
      error_description?: unknown
      message?: unknown
    }

    if (parsed.error && typeof parsed.error === "object") {
      const firstError = Array.isArray(parsed.error.errors)
        ? parsed.error.errors[0]
        : undefined
      const reason =
        typeof firstError?.reason === "string" && firstError.reason.trim()
          ? firstError.reason.trim()
          : undefined
      const message =
        typeof parsed.error.message === "string" && parsed.error.message.trim()
          ? parsed.error.message.trim()
          : typeof firstError?.message === "string" && firstError.message.trim()
            ? firstError.message.trim()
            : fallback
      return { message, reason }
    }

    if (typeof parsed.error === "string" && parsed.error.trim()) {
      const desc =
        typeof parsed.error_description === "string" &&
        parsed.error_description.trim()
          ? `${parsed.error.trim()}: ${parsed.error_description.trim()}`
          : parsed.error.trim()
      return { message: desc, reason: parsed.error.trim() }
    }

    if (typeof parsed.message === "string" && parsed.message.trim()) {
      return { message: parsed.message.trim() }
    }
  } catch {
    // Non-JSON response body; fall back to raw snippet.
  }

  return { message: trimmed.slice(0, 300) }
}

function buildGoogleApiError(
  method: string,
  url: string,
  response: Response,
  bodyText: string,
): GoogleWorkspaceApiError {
  const { message, reason } = parseGoogleErrorBody(
    bodyText,
    response.statusText || `HTTP ${response.status}`,
  )
  return new GoogleWorkspaceApiError(
    `Google Workspace API ${method} ${url} failed with HTTP ${response.status}: ${message}`,
    {
      status: response.status,
      reason,
      responseBody: bodyText || undefined,
    },
  )
}

export function createGoogleWorkspaceClient(
  credentials: GoogleServiceAccountCredentials,
  options: GoogleWorkspaceClientOptions = {},
): GoogleWorkspaceClient {
  const fetchFn: GoogleWorkspaceFetchLike =
    options.fetchFn ?? ((input, init) => globalThis.fetch(input, init))
  const directoryApiBaseUrl = (
    options.directoryApiBaseUrl ?? DEFAULT_GOOGLE_DIRECTORY_API_BASE_URL
  ).replace(/\/+$/, "")
  const tokenUrl = (
    options.tokenUrl ?? DEFAULT_GOOGLE_OAUTH_TOKEN_URL
  ).trim()
  const scopes = options.scopes ?? DEFAULT_GOOGLE_WORKSPACE_SCOPES
  const now = options.now ?? (() => Date.now())
  const jwtTtlSeconds = options.jwtTtlSeconds ?? DEFAULT_GOOGLE_JWT_TTL_SECONDS
  const maxPages = options.maxPages ?? DEFAULT_MAX_PAGES
  const pageSize = options.pageSize ?? DEFAULT_PAGE_SIZE

  let cachedToken: {
    accessToken: string
    expiresAt: string
    expiresAtMs: number
  } | null = null
  let inflightTokenPromise: Promise<GoogleAccessToken> | null = null

  const getAccessToken = async (): Promise<GoogleAccessToken> => {
    const currentMs = now()
    if (
      cachedToken &&
      cachedToken.expiresAtMs - TOKEN_REFRESH_BUFFER_MS > currentMs
    ) {
      return {
        accessToken: cachedToken.accessToken,
        expiresAt: cachedToken.expiresAt,
      }
    }

    if (inflightTokenPromise) {
      return inflightTokenPromise
    }

    inflightTokenPromise = (async () => {
      const assertion = signGoogleServiceAccountJwt({
        serviceAccountEmail: credentials.serviceAccountEmail,
        privateKey: credentials.privateKey,
        delegatedAdminEmail: credentials.delegatedAdminEmail,
        scopes,
        tokenUrl,
        nowMs: now(),
        ttlSeconds: jwtTtlSeconds,
      })

      const formBody = new URLSearchParams({
        grant_type: GOOGLE_JWT_BEARER_GRANT_TYPE,
        assertion,
      }).toString()

      const response = await fetchFn(tokenUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Accept: "application/json",
          "User-Agent": USER_AGENT,
        },
        body: formBody,
      })

      if (!response.ok) {
        const bodyText = await readResponseTextSafe(response)
        throw buildGoogleApiError("POST", tokenUrl, response, bodyText)
      }

      const data = (await response.json()) as {
        access_token?: unknown
        expires_in?: unknown
      }

      if (typeof data.access_token !== "string" || !data.access_token.trim()) {
        throw new Error(
          "Google OAuth token response did not include a valid access_token.",
        )
      }

      const expiresInSeconds =
        typeof data.expires_in === "number" &&
        Number.isFinite(data.expires_in) &&
        data.expires_in > 0
          ? data.expires_in
          : DEFAULT_TOKEN_LIFETIME_MS / 1000
      const expiresAtMs = now() + expiresInSeconds * 1000
      const expiresAt = new Date(expiresAtMs).toISOString()

      cachedToken = {
        accessToken: data.access_token,
        expiresAt,
        expiresAtMs,
      }

      return {
        accessToken: data.access_token,
        expiresAt,
      }
    })()

    try {
      return await inflightTokenPromise
    } finally {
      inflightTokenPromise = null
    }
  }

  const requestWithToken = async (
    method: string,
    url: string,
    body?: unknown,
  ): Promise<Response> => {
    const { accessToken } = await getAccessToken()
    const hasBody = body !== undefined
    const response = await fetchFn(url, {
      method,
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: "application/json",
        "User-Agent": USER_AGENT,
        ...(hasBody ? { "Content-Type": "application/json" } : {}),
      },
      ...(hasBody ? { body: JSON.stringify(body) } : {}),
    })

    if (!response.ok) {
      const bodyText = await readResponseTextSafe(response)
      throw buildGoogleApiError(method, url, response, bodyText)
    }

    return response
  }

  return {
    getAccessToken,

    async getGroup(groupKey: string): Promise<GoogleDirectoryGroup> {
      const encodedGroup = encodeURIComponent(groupKey.trim().toLowerCase())
      const url = `${directoryApiBaseUrl}/groups/${encodedGroup}`
      const response = await requestWithToken("GET", url)
      return (await response.json()) as GoogleDirectoryGroup
    },

    async listGroups(domain: string): Promise<GoogleDirectoryGroup[]> {
      const groups: GoogleDirectoryGroup[] = []
      let pageToken: string | undefined
      let pageCount = 0
      do {
        if (pageCount >= maxPages) {
          throw new Error(`Google Directory pagination exceeded maximum page limit (${maxPages}) for groups of "${domain}"`)
        }
        pageCount += 1
        const params = new URLSearchParams({ domain: domain.trim().toLowerCase(), maxResults: String(pageSize) })
        if (pageToken) params.set("pageToken", pageToken)
        const response = await requestWithToken("GET", `${directoryApiBaseUrl}/groups?${params.toString()}`)
        const payload = (await response.json()) as { groups?: unknown; nextPageToken?: unknown }
        if (Array.isArray(payload.groups)) groups.push(...(payload.groups as GoogleDirectoryGroup[]))
        pageToken =
          typeof payload.nextPageToken === "string" && payload.nextPageToken.trim()
            ? payload.nextPageToken.trim()
            : undefined
      } while (pageToken)
      return groups
    },

    async listUsers(domain: string): Promise<GoogleDirectoryUser[]> {
      const users: GoogleDirectoryUser[] = []
      let pageToken: string | undefined
      let pageCount = 0
      do {
        if (pageCount >= maxPages) {
          throw new Error(`Google Directory pagination exceeded maximum page limit (${maxPages}) for users of "${domain}"`)
        }
        pageCount += 1
        const params = new URLSearchParams({
          domain: domain.trim().toLowerCase(),
          maxResults: String(pageSize),
          fields: "users(primaryEmail,suspended,isAdmin,isDelegatedAdmin),nextPageToken",
        })
        if (pageToken) params.set("pageToken", pageToken)
        const response = await requestWithToken("GET", `${directoryApiBaseUrl}/users?${params.toString()}`)
        const payload = (await response.json()) as { users?: unknown; nextPageToken?: unknown }
        if (Array.isArray(payload.users)) users.push(...(payload.users as GoogleDirectoryUser[]))
        pageToken =
          typeof payload.nextPageToken === "string" && payload.nextPageToken.trim()
            ? payload.nextPageToken.trim()
            : undefined
      } while (pageToken)
      return users
    },

    async getUser(userKey: string): Promise<GoogleDirectoryUser | null> {
      const url = `${directoryApiBaseUrl}/users/${encodeURIComponent(userKey.trim().toLowerCase())}`
      try {
        const response = await requestWithToken("GET", url)
        return (await response.json()) as GoogleDirectoryUser
      } catch (err) {
        if (err instanceof GoogleWorkspaceApiError && err.status === 404) return null
        throw err
      }
    },

    async listGroupMembers(
      groupKey: string,
    ): Promise<GoogleDirectoryGroupMember[]> {
      const encodedGroup = encodeURIComponent(groupKey.trim().toLowerCase())
      const members: GoogleDirectoryGroupMember[] = []
      let pageToken: string | undefined
      let pageCount = 0

      do {
        if (pageCount >= maxPages) {
          throw new Error(
            `Google Directory pagination exceeded maximum page limit (${maxPages}) for group "${groupKey}"`,
          )
        }
        pageCount += 1

        const params = new URLSearchParams({
          maxResults: String(pageSize),
        })
        if (pageToken) {
          params.set("pageToken", pageToken)
        }

        const url = `${directoryApiBaseUrl}/groups/${encodedGroup}/members?${params.toString()}`
        const response = await requestWithToken("GET", url)
        const payload = (await response.json()) as {
          members?: unknown
          nextPageToken?: unknown
        }

        if (Array.isArray(payload.members)) {
          members.push(...(payload.members as GoogleDirectoryGroupMember[]))
        }

        pageToken =
          typeof payload.nextPageToken === "string" &&
          payload.nextPageToken.trim()
            ? payload.nextPageToken.trim()
            : undefined
      } while (pageToken)

      return members
    },

    async addGroupMember(
      groupKey: string,
      email: string,
      role: GoogleGroupMemberRole = "MEMBER",
    ): Promise<GoogleDirectoryGroupMember> {
      const encodedGroup = encodeURIComponent(groupKey.trim().toLowerCase())
      const url = `${directoryApiBaseUrl}/groups/${encodedGroup}/members`
      const response = await requestWithToken("POST", url, {
        email: email.trim().toLowerCase(),
        role,
      })
      return (await response.json()) as GoogleDirectoryGroupMember
    },

    async updateGroupMember(
      groupKey: string,
      memberKey: string,
      role: GoogleGroupMemberRole,
    ): Promise<GoogleDirectoryGroupMember> {
      const encodedGroup = encodeURIComponent(groupKey.trim().toLowerCase())
      const encodedMember = encodeURIComponent(memberKey.trim().toLowerCase())
      const url = `${directoryApiBaseUrl}/groups/${encodedGroup}/members/${encodedMember}`
      const response = await requestWithToken("PUT", url, { role })
      return (await response.json()) as GoogleDirectoryGroupMember
    },

    async getGroupMember(
      groupKey: string,
      memberKey: string,
    ): Promise<GoogleDirectoryGroupMember | null> {
      const encodedGroup = encodeURIComponent(groupKey.trim().toLowerCase())
      const encodedMember = encodeURIComponent(memberKey.trim().toLowerCase())
      const url = `${directoryApiBaseUrl}/groups/${encodedGroup}/members/${encodedMember}`
      try {
        const response = await requestWithToken("GET", url)
        return (await response.json()) as GoogleDirectoryGroupMember
      } catch (err) {
        if (
          err instanceof GoogleWorkspaceApiError &&
          (err.status === 404 || err.reason?.toLowerCase() === "notfound")
        ) {
          return null
        }
        throw err
      }
    },

    async removeGroupMember(
      groupKey: string,
      memberKey: string,
    ): Promise<void> {
      const encodedGroup = encodeURIComponent(groupKey.trim().toLowerCase())
      const encodedMember = encodeURIComponent(memberKey.trim().toLowerCase())
      const url = `${directoryApiBaseUrl}/groups/${encodedGroup}/members/${encodedMember}`
      await requestWithToken("DELETE", url)
    },

    async suspendUser(userKey: string): Promise<GoogleDirectoryUser> {
      const url = `${directoryApiBaseUrl}/users/${encodeURIComponent(userKey.trim().toLowerCase())}`
      const response = await requestWithToken("PATCH", url, { suspended: true })
      return (await response.json()) as GoogleDirectoryUser
    },
  }
}
