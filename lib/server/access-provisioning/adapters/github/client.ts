import { createSign } from "node:crypto"

export type GitHubFetchLike = (
  input: string,
  init?: RequestInit,
) => Promise<Response>

export interface GitHubAppCredentials {
  appId: string
  installationId: string
  privateKey: string
  org: string
}

export interface GitHubClientOptions {
  fetchFn?: GitHubFetchLike
  apiBaseUrl?: string
  apiVersion?: string
  now?: () => number
  jwtTtlSeconds?: number
  maxPages?: number
}

export interface GitHubOrg {
  id: number
  login: string
  name?: string | null
}

export interface GitHubMember {
  id: number
  login: string
  type?: string
  site_admin?: boolean
}

export interface GitHubTeam {
  id: number
  slug: string
  name?: string | null
  description?: string | null
  privacy?: string | null
}

export interface GitHubInvitation {
  id: number
  login?: string | null
  email?: string | null
  role?: string | null
  created_at?: string
}

export interface GitHubMembershipResponse {
  state?: string
  role?: string
  organization_url?: string
  user?: {
    id?: number
    login?: string
  }
}

export type GitHubRepoPermission =
  | "pull"
  | "triage"
  | "push"
  | "maintain"
  | "admin"

export interface GitHubInstallationToken {
  token: string
  expiresAt: string
}

export interface GitHubClient {
  getInstallationToken(): Promise<GitHubInstallationToken>
  getOrg(): Promise<GitHubOrg>
  listOrgMembers(role?: "all" | "admin" | "member"): Promise<GitHubMember[]>
  listOrgInvitations(): Promise<GitHubInvitation[]>
  listTeamMembers(teamSlug: string): Promise<GitHubMember[]>
  /** Every team of the organization. */
  listTeams(): Promise<GitHubTeam[]>
  listOutsideCollaborators(): Promise<GitHubMember[]>
  /** The live membership, or null when the user is neither a member nor invited (HTTP 404). */
  getOrgMembership(username: string): Promise<GitHubMembershipResponse | null>
  setOrgMembership(
    username: string,
    role: "member" | "admin",
  ): Promise<GitHubMembershipResponse>
  setTeamMembership(
    teamSlug: string,
    username: string,
    role?: "member" | "maintainer",
  ): Promise<void>
  addRepoCollaborator(
    repo: string,
    username: string,
    permission?: GitHubRepoPermission,
  ): Promise<void>
  removeRepoCollaborator(repo: string, username: string): Promise<void>
  removeOrgMembership(username: string): Promise<void>
  cancelOrgInvitation(invitationId: string | number): Promise<void>
}

export const DEFAULT_GITHUB_API_BASE_URL = "https://api.github.com"
export const DEFAULT_GITHUB_API_VERSION = "2022-11-28"
export const DEFAULT_GITHUB_JWT_TTL_SECONDS = 540
const DEFAULT_MAX_PAGES = 100
const TOKEN_REFRESH_BUFFER_MS = 60_000
const DEFAULT_TOKEN_LIFETIME_MS = 55 * 60_000
const USER_AGENT = "tbc-membership-access-provisioning"

export class GitHubApiError extends Error {
  readonly status: number
  readonly retryAfterSeconds?: number
  readonly rateLimitRemaining?: number
  readonly rateLimitReset?: number
  readonly responseBody?: string

  constructor(
    message: string,
    details: {
      status: number
      retryAfterSeconds?: number
      rateLimitRemaining?: number
      rateLimitReset?: number
      responseBody?: string
    },
  ) {
    super(message)
    this.name = "GitHubApiError"
    this.status = details.status
    this.retryAfterSeconds = details.retryAfterSeconds
    this.rateLimitRemaining = details.rateLimitRemaining
    this.rateLimitReset = details.rateLimitReset
    this.responseBody = details.responseBody
    Object.setPrototypeOf(this, new.target.prototype)
  }
}

export function normalizePrivateKeyPem(privateKey: string): string {
  return privateKey.replace(/\\n/g, "\n").trim()
}

export function signGitHubAppJwt(
  appId: string,
  privateKey: string,
  nowMs: number = Date.now(),
  ttlSeconds: number = DEFAULT_GITHUB_JWT_TTL_SECONDS,
): string {
  const trimmedAppId = appId.trim()
  if (!trimmedAppId) {
    throw new Error("GitHub App ID is required to sign an App JWT.")
  }

  const normalizedKey = normalizePrivateKeyPem(privateKey)
  if (!normalizedKey) {
    throw new Error("GitHub App private key is required to sign an App JWT.")
  }

  const nowSeconds = Math.floor(nowMs / 1000)
  const iat = nowSeconds - 60
  const exp = iat + ttlSeconds

  const encodedHeader = Buffer.from(
    JSON.stringify({ alg: "RS256", typ: "JWT" }),
    "utf8",
  ).toString("base64url")
  const encodedPayload = Buffer.from(
    JSON.stringify({ iat, exp, iss: trimmedAppId }),
    "utf8",
  ).toString("base64url")

  const signingInput = `${encodedHeader}.${encodedPayload}`
  const signer = createSign("RSA-SHA256")
  signer.update(signingInput)
  signer.end()
  const signature = signer.sign(normalizedKey, "base64url")

  return `${signingInput}.${signature}`
}

export function parseNextLink(linkHeader: string | null): string | null {
  if (!linkHeader) {
    return null
  }
  const segments = linkHeader.split(",")
  for (const segment of segments) {
    const match = segment.match(/<([^>]+)>\s*;\s*rel="([^"]+)"/)
    if (match && match[2] === "next" && match[1]) {
      return match[1]
    }
  }
  return null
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

function extractErrorMessage(bodyText: string, fallback: string): string {
  if (!bodyText) {
    return fallback
  }
  try {
    const parsed = JSON.parse(bodyText) as { message?: unknown }
    if (typeof parsed.message === "string" && parsed.message.trim()) {
      return parsed.message.trim()
    }
  } catch {
    // Non-JSON error body; fall back to raw snippet.
  }
  return bodyText.slice(0, 300)
}

function buildGitHubApiError(
  method: string,
  url: string,
  response: Response,
  bodyText: string,
): GitHubApiError {
  const retryAfterSeconds = parseOptionalInt(
    response.headers.get("retry-after"),
  )
  const rateLimitRemaining = parseOptionalInt(
    response.headers.get("x-ratelimit-remaining"),
  )
  const rateLimitReset = parseOptionalInt(
    response.headers.get("x-ratelimit-reset"),
  )
  const apiMessage = extractErrorMessage(
    bodyText,
    response.statusText || `HTTP ${response.status}`,
  )
  const rateLimitNote =
    response.status === 429 || rateLimitRemaining === 0
      ? retryAfterSeconds !== undefined
        ? ` (rate limited; retry after ${retryAfterSeconds}s)`
        : " (rate limited)"
      : ""

  return new GitHubApiError(
    `GitHub API ${method} ${url} failed with HTTP ${response.status}: ${apiMessage}${rateLimitNote}`,
    {
      status: response.status,
      retryAfterSeconds,
      rateLimitRemaining,
      rateLimitReset,
      responseBody: bodyText || undefined,
    },
  )
}

export function createGitHubClient(
  credentials: GitHubAppCredentials,
  options: GitHubClientOptions = {},
): GitHubClient {
  const fetchFn: GitHubFetchLike =
    options.fetchFn ?? ((input, init) => globalThis.fetch(input, init))
  const apiBaseUrl = (options.apiBaseUrl ?? DEFAULT_GITHUB_API_BASE_URL).replace(
    /\/+$/,
    "",
  )
  const apiVersion = options.apiVersion ?? DEFAULT_GITHUB_API_VERSION
  const now = options.now ?? (() => Date.now())
  const jwtTtlSeconds =
    options.jwtTtlSeconds ?? DEFAULT_GITHUB_JWT_TTL_SECONDS
  const maxPages = options.maxPages ?? DEFAULT_MAX_PAGES

  const encodedOrg = encodeURIComponent(credentials.org.trim())
  const encodedInstallationId = encodeURIComponent(
    credentials.installationId.trim(),
  )

  let cachedToken: { token: string; expiresAt: string; expiresAtMs: number } | null =
    null
  let inflightTokenPromise: Promise<GitHubInstallationToken> | null = null

  const buildHeaders = (
    bearerToken: string,
    hasBody: boolean,
  ): Record<string, string> => ({
    Authorization: `Bearer ${bearerToken}`,
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": apiVersion,
    "User-Agent": USER_AGENT,
    ...(hasBody ? { "Content-Type": "application/json" } : {}),
  })

  const getInstallationToken = async (): Promise<GitHubInstallationToken> => {
    const currentMs = now()
    if (
      cachedToken &&
      cachedToken.expiresAtMs - TOKEN_REFRESH_BUFFER_MS > currentMs
    ) {
      return {
        token: cachedToken.token,
        expiresAt: cachedToken.expiresAt,
      }
    }

    if (inflightTokenPromise) {
      return inflightTokenPromise
    }

    inflightTokenPromise = (async () => {
      const jwt = signGitHubAppJwt(
        credentials.appId,
        credentials.privateKey,
        now(),
        jwtTtlSeconds,
      )
      const url = `${apiBaseUrl}/app/installations/${encodedInstallationId}/access_tokens`
      const response = await fetchFn(url, {
        method: "POST",
        headers: buildHeaders(jwt, false),
      })

      if (!response.ok) {
        const bodyText = await readResponseTextSafe(response)
        throw buildGitHubApiError("POST", url, response, bodyText)
      }

      const data = (await response.json()) as {
        token?: unknown
        expires_at?: unknown
      }

      if (typeof data.token !== "string" || !data.token.trim()) {
        throw new Error(
          "GitHub installation access token response did not include a valid token.",
        )
      }

      const parsedExpiry =
        typeof data.expires_at === "string"
          ? Date.parse(data.expires_at)
          : Number.NaN
      const expiresAtMs = Number.isFinite(parsedExpiry)
        ? parsedExpiry
        : now() + DEFAULT_TOKEN_LIFETIME_MS
      const expiresAt =
        typeof data.expires_at === "string" && data.expires_at.trim()
          ? data.expires_at
          : new Date(expiresAtMs).toISOString()

      cachedToken = {
        token: data.token,
        expiresAt,
        expiresAtMs,
      }

      return {
        token: data.token,
        expiresAt,
      }
    })()

    try {
      return await inflightTokenPromise
    } finally {
      inflightTokenPromise = null
    }
  }

  const requestWithInstallationToken = async (
    method: string,
    url: string,
    body?: unknown,
  ): Promise<Response> => {
    const { token } = await getInstallationToken()
    const hasBody = body !== undefined
    const response = await fetchFn(url, {
      method,
      headers: buildHeaders(token, hasBody),
      ...(hasBody ? { body: JSON.stringify(body) } : {}),
    })

    if (!response.ok) {
      const bodyText = await readResponseTextSafe(response)
      throw buildGitHubApiError(method, url, response, bodyText)
    }

    return response
  }

  const fetchPaginated = async <T>(initialUrl: string): Promise<T[]> => {
    const results: T[] = []
    let nextUrl: string | null = initialUrl
    let pageCount = 0

    while (nextUrl) {
      if (pageCount >= maxPages) {
        throw new Error(
          `GitHub pagination exceeded maximum page limit (${maxPages}) for ${initialUrl}`,
        )
      }
      pageCount += 1

      const response = await requestWithInstallationToken("GET", nextUrl)
      const payload = (await response.json()) as unknown
      if (Array.isArray(payload)) {
        results.push(...(payload as T[]))
      }

      const nextLink = parseNextLink(response.headers.get("link"))
      if (nextLink && nextLink !== nextUrl) {
        nextUrl = nextLink
      } else {
        nextUrl = null
      }
    }

    return results
  }

  return {
    getInstallationToken,

    async getOrg(): Promise<GitHubOrg> {
      const url = `${apiBaseUrl}/orgs/${encodedOrg}`
      const response = await requestWithInstallationToken("GET", url)
      return (await response.json()) as GitHubOrg
    },

    async listOrgMembers(
      role?: "all" | "admin" | "member",
    ): Promise<GitHubMember[]> {
      const query = role ? `?role=${encodeURIComponent(role)}&per_page=100` : "?per_page=100"
      const url = `${apiBaseUrl}/orgs/${encodedOrg}/members${query}`
      return fetchPaginated<GitHubMember>(url)
    },

    async listOrgInvitations(): Promise<GitHubInvitation[]> {
      const url = `${apiBaseUrl}/orgs/${encodedOrg}/invitations?per_page=100`
      return fetchPaginated<GitHubInvitation>(url)
    },

    async listTeamMembers(teamSlug: string): Promise<GitHubMember[]> {
      const url = `${apiBaseUrl}/orgs/${encodedOrg}/teams/${encodeURIComponent(teamSlug)}/members?per_page=100`
      return fetchPaginated<GitHubMember>(url)
    },

    async listTeams(): Promise<GitHubTeam[]> {
      return fetchPaginated<GitHubTeam>(`${apiBaseUrl}/orgs/${encodedOrg}/teams?per_page=100`)
    },

    async listOutsideCollaborators(): Promise<GitHubMember[]> {
      const url = `${apiBaseUrl}/orgs/${encodedOrg}/outside_collaborators?per_page=100`
      return fetchPaginated<GitHubMember>(url)
    },

    async getOrgMembership(
      username: string,
    ): Promise<GitHubMembershipResponse | null> {
      const url = `${apiBaseUrl}/orgs/${encodedOrg}/memberships/${encodeURIComponent(username)}`
      try {
        const response = await requestWithInstallationToken("GET", url)
        return (await response.json()) as GitHubMembershipResponse
      } catch (err) {
        if (err instanceof GitHubApiError && err.status === 404) return null
        throw err
      }
    },

    async setOrgMembership(
      username: string,
      role: "member" | "admin",
    ): Promise<GitHubMembershipResponse> {
      const url = `${apiBaseUrl}/orgs/${encodedOrg}/memberships/${encodeURIComponent(username)}`
      const response = await requestWithInstallationToken("PUT", url, { role })
      return (await response.json()) as GitHubMembershipResponse
    },

    async setTeamMembership(
      teamSlug: string,
      username: string,
      role: "member" | "maintainer" = "member",
    ): Promise<void> {
      const url = `${apiBaseUrl}/orgs/${encodedOrg}/teams/${encodeURIComponent(teamSlug)}/memberships/${encodeURIComponent(username)}`
      await requestWithInstallationToken("PUT", url, { role })
    },

    async addRepoCollaborator(
      repo: string,
      username: string,
      permission: GitHubRepoPermission = "push",
    ): Promise<void> {
      const url = `${apiBaseUrl}/repos/${encodedOrg}/${encodeURIComponent(repo)}/collaborators/${encodeURIComponent(username)}`
      await requestWithInstallationToken("PUT", url, { permission })
    },

    async removeRepoCollaborator(
      repo: string,
      username: string,
    ): Promise<void> {
      const url = `${apiBaseUrl}/repos/${encodedOrg}/${encodeURIComponent(repo)}/collaborators/${encodeURIComponent(username)}`
      await requestWithInstallationToken("DELETE", url)
    },

    async removeOrgMembership(username: string): Promise<void> {
      const url = `${apiBaseUrl}/orgs/${encodedOrg}/memberships/${encodeURIComponent(username)}`
      await requestWithInstallationToken("DELETE", url)
    },

    async cancelOrgInvitation(invitationId: string | number): Promise<void> {
      const url = `${apiBaseUrl}/orgs/${encodedOrg}/invitations/${encodeURIComponent(String(invitationId))}`
      await requestWithInstallationToken("DELETE", url)
    },
  }
}
