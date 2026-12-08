import {
  DEFAULT_GOOGLE_DIRECTORY_API_BASE_URL,
  DEFAULT_GOOGLE_JWT_TTL_SECONDS,
  DEFAULT_GOOGLE_OAUTH_TOKEN_URL,
  GOOGLE_JWT_BEARER_GRANT_TYPE,
  GoogleWorkspaceApiError,
  signGoogleServiceAccountJwt,
} from "../access-provisioning/adapters/google-workspace/client"
import type {
  GoogleServiceAccountCredentials,
  GoogleWorkspaceFetchLike,
} from "../access-provisioning/adapters/google-workspace/client"
import {
  GOOGLE_WORKSPACE_DEFAULT_DOMAIN,
  GOOGLE_WORKSPACE_ENV_VARS,
  GOOGLE_WORKSPACE_SECRET_NAMES,
} from "../access-provisioning/adapters/google-workspace/index"
import type { SecretProvider } from "../access-provisioning/types"

export { GoogleWorkspaceApiError }

/**
 * Narrow OAuth scopes for the joiner account client: user creation/password
 * reset plus read-only group lookup for collision and existence checks.
 * Kept strictly isolated from `DEFAULT_GOOGLE_WORKSPACE_SCOPES` in client.ts.
 */
export const GOOGLE_ACCOUNT_CREATION_SCOPES = [
  "https://www.googleapis.com/auth/admin.directory.user",
  "https://www.googleapis.com/auth/admin.directory.group.readonly",
] as const

const JOINER_MARK_PREFIX = "tbc-joiner:"
const TOKEN_REFRESH_BUFFER_MS = 60_000
const DEFAULT_TOKEN_LIFETIME_MS = 55 * 60_000
const USER_AGENT = "tbc-membership-joiner-funnel"

export interface GoogleDirectoryExternalId {
  value?: string
  type?: string
  customType?: string
  [key: string]: unknown
}

export interface GoogleDirectoryUserName {
  givenName?: string
  familyName?: string
  fullName?: string
  [key: string]: unknown
}

export interface GoogleDirectoryUserSummary {
  id?: string
  primaryEmail?: string
  name?: GoogleDirectoryUserName
  aliases?: string[]
  nonEditableAliases?: string[]
  lastLoginTime?: string
  creationTime?: string
  suspended?: boolean
  changePasswordAtNextLogin?: boolean
  externalIds?: GoogleDirectoryExternalId[]
  [key: string]: unknown
}

export type GoogleAddressCheckResult =
  | { status: "free" }
  | { status: "group" }
  | { status: "user" | "alias"; user: GoogleDirectoryUserSummary }

export interface CreateGoogleUserInput {
  primaryEmail: string
  givenName: string
  familyName: string
  password: string
  memberId: number
  recoveryEmail?: string
}

export interface ResetGooglePasswordInput {
  email: string
  memberId: number
  password: string
}

export interface GoogleAccountClientOptions {
  fetchFn?: GoogleWorkspaceFetchLike
  directoryApiBaseUrl?: string
  tokenUrl?: string
  now?: () => number
  jwtTtlSeconds?: number
}

/**
 * Deliberately omits delete, suspend, and remove methods so this client can
 * never delete or suspend Google Workspace accounts.
 */
export interface GoogleAccountClient {
  checkAddressAvailability(email: string): Promise<GoogleAddressCheckResult>
  createUser(input: CreateGoogleUserInput): Promise<GoogleDirectoryUserSummary>
  resetPasswordIfNeverSignedIn(
    input: ResetGooglePasswordInput,
  ): Promise<GoogleDirectoryUserSummary>
  groupExists(groupEmail: string): Promise<boolean>
}

export class GoogleAccountOwnershipError extends Error {
  readonly email: string
  readonly memberId: number

  constructor(email: string, memberId: number, message?: string) {
    super(
      message ??
        `Google Workspace account "${email}" does not carry joiner mark "${formatJoinerMark(memberId)}".`,
    )
    this.name = "GoogleAccountOwnershipError"
    this.email = email
    this.memberId = memberId
    Object.setPrototypeOf(this, new.target.prototype)
  }
}

export class GoogleAccountAlreadySignedInError extends Error {
  readonly email: string
  readonly lastLoginTime?: string

  constructor(email: string, lastLoginTime?: string, message?: string) {
    super(
      message ??
        `Google Workspace account "${email}" has already signed in and cannot have its starting password reset automatically.`,
    )
    this.name = "GoogleAccountAlreadySignedInError"
    this.email = email
    this.lastLoginTime = lastLoginTime
    Object.setPrototypeOf(this, new.target.prototype)
  }
}

/** Format the externalId mark linking a created Google account to a member row. */
export function formatJoinerMark(memberId: number): string {
  if (!Number.isInteger(memberId) || memberId <= 0) {
    throw new Error("memberId must be a positive integer.")
  }
  return `${JOINER_MARK_PREFIX}${memberId}`
}

/** Return true when `user.externalIds` contains the matching `tbc-joiner:<id>` mark. */
export function hasMatchingJoinerMark(
  user: GoogleDirectoryUserSummary,
  memberId: number,
): boolean {
  if (!Number.isInteger(memberId) || memberId <= 0) {
    return false
  }
  if (!Array.isArray(user.externalIds)) {
    return false
  }
  const expected = formatJoinerMark(memberId)
  return user.externalIds.some(
    (entry) =>
      entry !== null &&
      typeof entry === "object" &&
      typeof entry.value === "string" &&
      entry.value.trim() === expected,
  )
}

/**
 * Google Directory represents never-signed-in users by omitting `lastLoginTime`
 * or setting it to the Unix epoch (`1970-01-01...`).
 */
export function isNeverSignedIn(user: GoogleDirectoryUserSummary): boolean {
  if (typeof user.lastLoginTime !== "string") {
    return !user.lastLoginTime
  }
  const trimmed = user.lastLoginTime.trim()
  return !trimmed || trimmed.startsWith("1970-01-01")
}

function normalizeEmail(value: string, label: string): string {
  const normalized = typeof value === "string" ? value.trim().toLowerCase() : ""
  if (!normalized) {
    throw new Error(`${label} must be a non-empty email address.`)
  }
  return normalized
}

function assertNonEmptyPassword(password: string): void {
  if (typeof password !== "string" || password.length === 0) {
    throw new Error("A non-empty starting password is required.")
  }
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
    // Non-JSON response body; fall back to truncated raw snippet.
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

function isNotFoundError(err: unknown): boolean {
  if (!(err instanceof GoogleWorkspaceApiError)) {
    return false
  }
  return err.status === 404 || err.reason?.toLowerCase() === "notfound"
}

/**
 * Create a scoped Google Workspace Directory client for joiner account checks,
 * account creation, and guarded pre-login password resets.
 */
export function createGoogleAccountClient(
  credentials: GoogleServiceAccountCredentials,
  options: GoogleAccountClientOptions = {},
): GoogleAccountClient {
  const fetchFn: GoogleWorkspaceFetchLike =
    options.fetchFn ?? ((input, init) => globalThis.fetch(input, init))
  const directoryApiBaseUrl = (
    options.directoryApiBaseUrl ?? DEFAULT_GOOGLE_DIRECTORY_API_BASE_URL
  ).replace(/\/+$/, "")
  const tokenUrl = (
    options.tokenUrl ?? DEFAULT_GOOGLE_OAUTH_TOKEN_URL
  ).trim()
  const now = options.now ?? (() => Date.now())
  const jwtTtlSeconds = options.jwtTtlSeconds ?? DEFAULT_GOOGLE_JWT_TTL_SECONDS

  let cachedToken: {
    accessToken: string
    expiresAtMs: number
  } | null = null
  let inflightTokenPromise: Promise<string> | null = null

  const getAccessToken = async (): Promise<string> => {
    const currentMs = now()
    if (
      cachedToken &&
      cachedToken.expiresAtMs - TOKEN_REFRESH_BUFFER_MS > currentMs
    ) {
      return cachedToken.accessToken
    }

    if (inflightTokenPromise) {
      return inflightTokenPromise
    }

    inflightTokenPromise = (async () => {
      const assertion = signGoogleServiceAccountJwt({
        serviceAccountEmail: credentials.serviceAccountEmail,
        privateKey: credentials.privateKey,
        delegatedAdminEmail: credentials.delegatedAdminEmail,
        scopes: GOOGLE_ACCOUNT_CREATION_SCOPES,
        tokenUrl,
        nowMs: now(),
        ttlSeconds: jwtTtlSeconds,
      })

      const formBody =
        `grant_type=${encodeURIComponent(GOOGLE_JWT_BEARER_GRANT_TYPE)}` +
        `&assertion=${encodeURIComponent(assertion)}`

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

      cachedToken = {
        accessToken: data.access_token,
        expiresAtMs: now() + expiresInSeconds * 1000,
      }

      return data.access_token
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
    const accessToken = await getAccessToken()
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

  const getUser = async (
    email: string,
  ): Promise<GoogleDirectoryUserSummary> => {
    const normalized = normalizeEmail(email, "email")
    const url = `${directoryApiBaseUrl}/users/${encodeURIComponent(normalized)}`
    const response = await requestWithToken("GET", url)
    return (await response.json()) as GoogleDirectoryUserSummary
  }

  const groupExists = async (groupEmail: string): Promise<boolean> => {
    const normalized = normalizeEmail(groupEmail, "groupEmail")
    const url = `${directoryApiBaseUrl}/groups/${encodeURIComponent(normalized)}`
    try {
      await requestWithToken("GET", url)
      return true
    } catch (err) {
      if (isNotFoundError(err)) {
        return false
      }
      throw err
    }
  }

  return {
    groupExists,

    async checkAddressAvailability(
      email: string,
    ): Promise<GoogleAddressCheckResult> {
      const normalized = normalizeEmail(email, "email")
      try {
        const user = await getUser(normalized)
        const primary =
          typeof user.primaryEmail === "string"
            ? user.primaryEmail.trim().toLowerCase()
            : ""
        if (primary && primary !== normalized) {
          return { status: "alias", user }
        }
        return { status: "user", user }
      } catch (err) {
        if (!isNotFoundError(err)) {
          throw err
        }
      }

      if (await groupExists(normalized)) {
        return { status: "group" }
      }

      return { status: "free" }
    },

    async createUser(
      input: CreateGoogleUserInput,
    ): Promise<GoogleDirectoryUserSummary> {
      const primaryEmail = normalizeEmail(input.primaryEmail, "primaryEmail")
      const givenName =
        typeof input.givenName === "string" ? input.givenName.trim() : ""
      const familyName =
        typeof input.familyName === "string" ? input.familyName.trim() : ""
      if (!givenName || !familyName) {
        throw new Error(
          "Both givenName and familyName are required to create a Google Workspace user.",
        )
      }
      assertNonEmptyPassword(input.password)
      const mark = formatJoinerMark(input.memberId)

      const payload: Record<string, unknown> = {
        primaryEmail,
        name: {
          givenName,
          familyName,
        },
        password: input.password,
        changePasswordAtNextLogin: true,
        externalIds: [
          {
            value: mark,
            type: "organization",
          },
        ],
      }

      if (typeof input.recoveryEmail === "string" && input.recoveryEmail.trim()) {
        payload.recoveryEmail = input.recoveryEmail.trim().toLowerCase()
      }

      const url = `${directoryApiBaseUrl}/users`
      const response = await requestWithToken("POST", url, payload)
      return (await response.json()) as GoogleDirectoryUserSummary
    },

    async resetPasswordIfNeverSignedIn(
      input: ResetGooglePasswordInput,
    ): Promise<GoogleDirectoryUserSummary> {
      const email = normalizeEmail(input.email, "email")
      formatJoinerMark(input.memberId)
      assertNonEmptyPassword(input.password)

      const user = await getUser(email)
      if (!hasMatchingJoinerMark(user, input.memberId)) {
        throw new GoogleAccountOwnershipError(email, input.memberId)
      }
      if (!isNeverSignedIn(user)) {
        throw new GoogleAccountAlreadySignedInError(email, user.lastLoginTime)
      }

      const url = `${directoryApiBaseUrl}/users/${encodeURIComponent(email)}`
      const response = await requestWithToken("PUT", url, {
        password: input.password,
        changePasswordAtNextLogin: true,
      })
      return (await response.json()) as GoogleDirectoryUserSummary
    },
  }
}

/**
 * Resolve Google Workspace service-account credentials and primary domain from
 * the secret provider, returning `null` if required secrets are absent.
 */
export async function resolveGoogleAccountCredentials(
  secrets: SecretProvider,
): Promise<{
  credentials: GoogleServiceAccountCredentials
  domain: string
} | null> {
  const [serviceAccountEmail, privateKey, delegatedAdminEmail, rawDomain] =
    await Promise.all([
      secrets.getSecret(
        GOOGLE_WORKSPACE_SECRET_NAMES.serviceAccountEmail,
        GOOGLE_WORKSPACE_ENV_VARS.serviceAccountEmail,
      ),
      secrets.getSecret(
        GOOGLE_WORKSPACE_SECRET_NAMES.serviceAccountPrivateKey,
        GOOGLE_WORKSPACE_ENV_VARS.serviceAccountPrivateKey,
      ),
      secrets.getSecret(
        GOOGLE_WORKSPACE_SECRET_NAMES.delegatedAdminEmail,
        GOOGLE_WORKSPACE_ENV_VARS.delegatedAdminEmail,
      ),
      secrets.getSecret(
        GOOGLE_WORKSPACE_SECRET_NAMES.domain,
        GOOGLE_WORKSPACE_ENV_VARS.domain,
      ),
    ])

  const trimmedEmail = serviceAccountEmail?.trim() ?? ""
  const trimmedKey = privateKey?.trim() ?? ""
  const trimmedAdmin = delegatedAdminEmail?.trim() ?? ""

  if (!trimmedEmail || !trimmedKey || !trimmedAdmin || !privateKey) {
    return null
  }

  const trimmedDomain = rawDomain?.trim().toLowerCase() ?? ""
  const domain = trimmedDomain || GOOGLE_WORKSPACE_DEFAULT_DOMAIN

  return {
    credentials: {
      serviceAccountEmail: trimmedEmail,
      privateKey,
      delegatedAdminEmail: trimmedAdmin,
    },
    domain,
  }
}
