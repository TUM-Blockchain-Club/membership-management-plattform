import { computeAccessDiff, normalizeIdentifier } from "../../diff"
import type {
  AccessAdapter,
  AccessDiff,
  AccessDiffItem,
  ActualAccessRecord,
  ActualAccessStatus,
  AdapterCapabilities,
  AdapterContext,
  AdapterHealthCheckResult,
  DesiredEntitlement,
  ProvisioningResult,
  SecretRequirement,
} from "../../types"

export const STRAPI_ADAPTER_ID = "strapi"

export const STRAPI_SECRET_NAMES = {
  baseUrl: "strapi.base_url",
  adminToken: "strapi.admin_token",
  adminEmail: "strapi.admin_email",
  adminPassword: "strapi.admin_password",
} as const

export const STRAPI_ENV_VARS = {
  baseUrl: "STRAPI_BASE_URL",
  adminToken: "STRAPI_ADMIN_TOKEN",
  adminEmail: "STRAPI_ADMIN_EMAIL",
  adminPassword: "STRAPI_ADMIN_PASSWORD",
} as const

export const STRAPI_DEFAULT_PROTECTED_IDENTIFIERS = [
  "it@tum-blockchain.com",
] as const

export const STRAPI_PROTECTED_ROLES = ["Super Admin"] as const

const STRAPI_APPROVAL_REQUIRED_ROLES = new Set([
  "super admin",
  "strapi-super-admin",
])

const DEFAULT_PAGE_SIZE = 100
const MAX_PAGES = 1000

export interface StrapiAdapterOptions {
  fetchFn?: typeof fetch
  protectedIdentifiers?: readonly string[]
  protectedRoles?: readonly string[]
  pageSize?: number
  bulkRevokeApprovalThreshold?: number
}

interface StrapiRolePayload {
  id?: number | string
  name?: string
  code?: string
  [key: string]: unknown
}

interface StrapiAdminUserPayload {
  id?: number | string
  email?: string
  firstname?: string | null
  lastname?: string | null
  isActive?: boolean
  registrationToken?: string | null
  roles?: StrapiRolePayload[]
  [key: string]: unknown
}

interface StrapiPaginationPayload {
  page?: number
  pageSize?: number
  pageCount?: number
  total?: number
}

interface StrapiAuthSession {
  baseUrl: string
  token: string
  authMode: "admin_token" | "admin_jwt"
}

const STRAPI_REQUIRED_SECRETS: readonly SecretRequirement[] = [
  {
    name: STRAPI_SECRET_NAMES.baseUrl,
    description:
      "Base URL of the self-hosted Strapi CMS instance (e.g. https://cms.tum-blockchain.com)",
    envVar: STRAPI_ENV_VARS.baseUrl,
    required: true,
  },
  {
    name: STRAPI_SECRET_NAMES.adminToken,
    description:
      "Strapi v5 Admin Token for /admin/* endpoints (preferred when available)",
    envVar: STRAPI_ENV_VARS.adminToken,
    required: false,
  },
  {
    name: STRAPI_SECRET_NAMES.adminEmail,
    description:
      "Strapi v4 fallback Super Admin service account email (used with strapi.admin_password when strapi.admin_token is not set)",
    envVar: STRAPI_ENV_VARS.adminEmail,
    required: false,
  },
  {
    name: STRAPI_SECRET_NAMES.adminPassword,
    description:
      "Strapi v4 fallback Super Admin service account password (used with strapi.admin_email when strapi.admin_token is not set)",
    envVar: STRAPI_ENV_VARS.adminPassword,
    required: false,
  },
] as const

const STRAPI_CAPABILITIES: AdapterCapabilities = {
  canList: true,
  canGrant: true,
  canRevoke: true,
  canUpdateRole: true,
  supportsDryRun: true,
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function normalizeBaseUrl(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, "")
  if (!trimmed) {
    throw new Error("Strapi base URL (strapi.base_url) must be non-empty")
  }
  return trimmed
}

function extractErrorMessage(bodyText: string, status: number): string {
  const trimmed = bodyText.trim()
  if (!trimmed) {
    return `HTTP ${status}`
  }

  try {
    const parsed: unknown = JSON.parse(trimmed)
    if (isRecord(parsed)) {
      if (
        isRecord(parsed.error) &&
        typeof parsed.error.message === "string" &&
        parsed.error.message.trim()
      ) {
        return `HTTP ${status}: ${parsed.error.message.trim()}`
      }
      if (typeof parsed.message === "string" && parsed.message.trim()) {
        return `HTTP ${status}: ${parsed.message.trim()}`
      }
      if (typeof parsed.error === "string" && parsed.error.trim()) {
        return `HTTP ${status}: ${parsed.error.trim()}`
      }
    }
  } catch {
    // Fall back to raw response snippet below.
  }

  const snippet = trimmed.length > 240 ? `${trimmed.slice(0, 240)}...` : trimmed
  return `HTTP ${status}: ${snippet}`
}

function formatThrownError(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function extractStrapiUsersPage(payload: unknown): {
  users: StrapiAdminUserPayload[]
  pagination?: StrapiPaginationPayload
} {
  if (Array.isArray(payload)) {
    return {
      users: payload.filter(isRecord) as StrapiAdminUserPayload[],
    }
  }

  if (isRecord(payload)) {
    if (isRecord(payload.data)) {
      const results = payload.data.results
      if (Array.isArray(results)) {
        return {
          users: results.filter(isRecord) as StrapiAdminUserPayload[],
          pagination: isRecord(payload.data.pagination)
            ? (payload.data.pagination as StrapiPaginationPayload)
            : undefined,
        }
      }
    }

    if (Array.isArray(payload.results)) {
      return {
        users: payload.results.filter(isRecord) as StrapiAdminUserPayload[],
        pagination: isRecord(payload.pagination)
          ? (payload.pagination as StrapiPaginationPayload)
          : undefined,
      }
    }

    if (Array.isArray(payload.data)) {
      return {
        users: payload.data.filter(isRecord) as StrapiAdminUserPayload[],
        pagination: isRecord(payload.meta) && isRecord(payload.meta.pagination)
          ? (payload.meta.pagination as StrapiPaginationPayload)
          : undefined,
      }
    }
  }

  throw new Error(
    "Unexpected Strapi /admin/users response format: expected paginated results array",
  )
}

function extractStrapiRoles(payload: unknown): StrapiRolePayload[] {
  if (Array.isArray(payload)) {
    return payload.filter(isRecord) as StrapiRolePayload[]
  }
  if (isRecord(payload)) {
    for (const key of ["data", "roles", "results"]) {
      const candidate = payload[key]
      if (Array.isArray(candidate)) {
        return candidate.filter(isRecord) as StrapiRolePayload[]
      }
    }
  }
  throw new Error(
    "Unexpected Strapi /admin/roles response format: expected an array of roles",
  )
}

function resolveStrapiStatus(user: StrapiAdminUserPayload): ActualAccessStatus {
  const hasRegistrationToken =
    typeof user.registrationToken === "string"
      ? user.registrationToken.trim().length > 0
      : Boolean(user.registrationToken)

  if (hasRegistrationToken && !user.isActive) {
    return "pending_invite"
  }
  if (user.isActive === false) {
    return "inactive"
  }
  return "active"
}

function resolveStrapiRoleName(user: StrapiAdminUserPayload): string {
  if (Array.isArray(user.roles) && user.roles.length > 0) {
    const primary = user.roles[0]
    if (primary && typeof primary.name === "string" && primary.name.trim()) {
      return primary.name.trim()
    }
    if (primary && typeof primary.code === "string" && primary.code.trim()) {
      return primary.code.trim()
    }
  }
  return "Unassigned"
}

function mapStrapiUser(user: StrapiAdminUserPayload): ActualAccessRecord {
  const externalId =
    user.id !== undefined && user.id !== null ? String(user.id).trim() : ""
  if (!externalId) {
    throw new Error("Strapi admin user record is missing id")
  }

  const email =
    typeof user.email === "string" && user.email.trim().length > 0
      ? user.email.trim()
      : undefined

  return {
    externalId,
    ...(email ? { email } : {}),
    role: resolveStrapiRoleName(user),
    status: resolveStrapiStatus(user),
    raw: { ...user },
  }
}

function capitalizeWord(word: string): string {
  if (!word) {
    return ""
  }
  return `${word[0].toUpperCase()}${word.slice(1).toLowerCase()}`
}

function deriveAdminNames(
  email: string,
  metadata?: Record<string, unknown>,
): { firstname: string; lastname: string } {
  const metaFirst =
    typeof metadata?.firstname === "string" && metadata.firstname.trim()
      ? metadata.firstname.trim()
      : typeof metadata?.firstName === "string" && metadata.firstName.trim()
        ? metadata.firstName.trim()
        : null
  const metaLast =
    typeof metadata?.lastname === "string" && metadata.lastname.trim()
      ? metadata.lastname.trim()
      : typeof metadata?.lastName === "string" && metadata.lastName.trim()
        ? metadata.lastName.trim()
        : null

  if (metaFirst && metaLast) {
    return { firstname: metaFirst, lastname: metaLast }
  }

  if (typeof metadata?.name === "string" && metadata.name.trim()) {
    const parts = metadata.name.trim().split(/\s+/)
    const first = metaFirst ?? parts[0] ?? "Member"
    const last =
      metaLast ?? (parts.length > 1 ? parts.slice(1).join(" ") : "Member")
    return { firstname: first, lastname: last }
  }

  const localPart = email.split("@")[0] ?? "member"
  const segments = localPart
    .split(/[._-]+/)
    .map((segment) => segment.trim())
    .filter(Boolean)

  const derivedFirst =
    metaFirst ?? (segments[0] ? capitalizeWord(segments[0]) : "Member")
  const derivedLast =
    metaLast ??
    (segments.length > 1
      ? segments.slice(1).map(capitalizeWord).join(" ")
      : "Member")

  return {
    firstname: derivedFirst,
    lastname: derivedLast,
  }
}

function extractLoginToken(payload: unknown): string | null {
  if (!isRecord(payload)) {
    return null
  }
  if (
    isRecord(payload.data) &&
    typeof payload.data.token === "string" &&
    payload.data.token.trim()
  ) {
    return payload.data.token.trim()
  }
  if (typeof payload.token === "string" && payload.token.trim()) {
    return payload.token.trim()
  }
  return null
}

export function createStrapiAdapter(
  options: StrapiAdapterOptions = {},
): AccessAdapter {
  const protectedIdentifiers = options.protectedIdentifiers
    ? [...options.protectedIdentifiers]
    : [...STRAPI_DEFAULT_PROTECTED_IDENTIFIERS]
  const protectedRoles = options.protectedRoles
    ? [...options.protectedRoles]
    : [...STRAPI_PROTECTED_ROLES]
  const pageSize =
    typeof options.pageSize === "number" && options.pageSize > 0
      ? Math.floor(options.pageSize)
      : DEFAULT_PAGE_SIZE

  const protectedIdSet = new Set(
    protectedIdentifiers.map(normalizeIdentifier).filter(Boolean),
  )
  const protectedRoleSet = new Set(
    protectedRoles.map(normalizeIdentifier).filter(Boolean),
  )

  const resolveFetch = (): typeof fetch => options.fetchFn ?? fetch

  const authenticate = async (
    ctx: AdapterContext,
  ): Promise<StrapiAuthSession> => {
    const rawBaseUrl = await ctx.secrets.requireSecret(
      STRAPI_SECRET_NAMES.baseUrl,
      STRAPI_ENV_VARS.baseUrl,
    )
    const baseUrl = normalizeBaseUrl(rawBaseUrl)

    const adminToken = await ctx.secrets.getSecret(
      STRAPI_SECRET_NAMES.adminToken,
      STRAPI_ENV_VARS.adminToken,
    )
    if (adminToken && adminToken.trim().length > 0) {
      return {
        baseUrl,
        token: adminToken.trim(),
        authMode: "admin_token",
      }
    }

    const adminEmail = await ctx.secrets.getSecret(
      STRAPI_SECRET_NAMES.adminEmail,
      STRAPI_ENV_VARS.adminEmail,
    )
    const adminPassword = await ctx.secrets.getSecret(
      STRAPI_SECRET_NAMES.adminPassword,
      STRAPI_ENV_VARS.adminPassword,
    )

    if (!adminEmail?.trim() || !adminPassword?.trim()) {
      throw new Error(
        `Strapi authentication is not configured: provide either "${STRAPI_SECRET_NAMES.adminToken}" (Strapi v5 Admin Token) or both "${STRAPI_SECRET_NAMES.adminEmail}" and "${STRAPI_SECRET_NAMES.adminPassword}" (Strapi v4 Admin JWT login).`,
      )
    }

    const fetchImpl = resolveFetch()
    const loginResponse = await fetchImpl(`${baseUrl}/admin/login`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        email: adminEmail.trim(),
        password: adminPassword,
      }),
    })

    const loginText = await loginResponse.text()
    if (!loginResponse.ok) {
      throw new Error(
        `Strapi admin login failed: ${extractErrorMessage(loginText, loginResponse.status)}`,
      )
    }

    let parsedLogin: unknown
    try {
      parsedLogin = JSON.parse(loginText)
    } catch {
      throw new Error("Strapi admin login returned invalid JSON")
    }

    const jwt = extractLoginToken(parsedLogin)
    if (!jwt) {
      throw new Error("Strapi admin login succeeded but did not return a token")
    }

    return {
      baseUrl,
      token: jwt,
      authMode: "admin_jwt",
    }
  }

  const requestJson = async (
    session: StrapiAuthSession,
    method: string,
    path: string,
    body?: Record<string, unknown>,
  ): Promise<unknown> => {
    const fetchImpl = resolveFetch()
    const headers: Record<string, string> = {
      Authorization: `Bearer ${session.token}`,
      Accept: "application/json",
    }
    const init: RequestInit = {
      method,
      headers,
    }

    if (body !== undefined) {
      headers["Content-Type"] = "application/json"
      init.body = JSON.stringify(body)
    }

    const response = await fetchImpl(`${session.baseUrl}${path}`, init)
    const responseText = await response.text()

    if (!response.ok) {
      throw new Error(extractErrorMessage(responseText, response.status))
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

  const fetchAllUsers = async (
    session: StrapiAuthSession,
  ): Promise<ActualAccessRecord[]> => {
    const records: ActualAccessRecord[] = []
    let page = 1

    while (page <= MAX_PAGES) {
      const payload = await requestJson(
        session,
        "GET",
        `/admin/users?page=${page}&pageSize=${pageSize}`,
      )
      const { users, pagination } = extractStrapiUsersPage(payload)
      for (const user of users) {
        records.push(mapStrapiUser(user))
      }

      if (
        typeof pagination?.pageCount === "number" &&
        Number.isFinite(pagination.pageCount)
      ) {
        if (page >= pagination.pageCount || pagination.pageCount === 0) {
          break
        }
      } else if (
        typeof pagination?.total === "number" &&
        Number.isFinite(pagination.total)
      ) {
        if (records.length >= pagination.total || users.length === 0) {
          break
        }
      } else if (users.length < pageSize) {
        break
      }

      page += 1
    }

    return records
  }

  const fetchRoleMap = async (
    session: StrapiAuthSession,
  ): Promise<Map<string, number | string>> => {
    const payload = await requestJson(session, "GET", "/admin/roles")
    const roles = extractStrapiRoles(payload)
    const roleMap = new Map<string, number | string>()

    for (const role of roles) {
      if (role.id === undefined || role.id === null) {
        continue
      }
      if (typeof role.name === "string" && role.name.trim()) {
        roleMap.set(normalizeIdentifier(role.name), role.id)
      }
      if (typeof role.code === "string" && role.code.trim()) {
        roleMap.set(normalizeIdentifier(role.code), role.id)
      }
      roleMap.set(normalizeIdentifier(String(role.id)), role.id)
    }

    return roleMap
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
    const session = await authenticate(ctx)
    ctx.logger?.info("Listing Strapi admin users", {
      adapterId: STRAPI_ADAPTER_ID,
      authMode: session.authMode,
    })
    return fetchAllUsers(session)
  }

  const dryRunDiff = async (
    desired: DesiredEntitlement[],
    ctx: AdapterContext,
  ): Promise<AccessDiff> => {
    const actual = await listAccess(ctx)
    const diff = computeAccessDiff({
      adapterId: STRAPI_ADAPTER_ID,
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
        return STRAPI_APPROVAL_REQUIRED_ROLES.has(desiredRole)
      },
    })

    const inactiveByEmail = new Map<string, ActualAccessRecord>()
    for (const record of actual) {
      if (record.status !== "inactive") {
        continue
      }
      const key = normalizeIdentifier(record.email ?? record.externalId)
      if (key) {
        inactiveByEmail.set(key, record)
      }
    }

    if (inactiveByEmail.size === 0 || diff.toGrant.length === 0) {
      return diff
    }

    const enrichedGrants = diff.toGrant.map((item) => {
      if (item.externalId) {
        return item
      }
      const inactiveRecord = inactiveByEmail.get(
        normalizeIdentifier(item.identifier),
      )
      if (!inactiveRecord) {
        return item
      }
      return {
        ...item,
        externalId: inactiveRecord.externalId,
        metadata: {
          ...(item.metadata ?? {}),
          reactivate: true,
        },
      }
    })

    return {
      ...diff,
      toGrant: enrichedGrants,
    }
  }

  const grantAccess = async (
    items: AccessDiffItem[],
    ctx: AdapterContext,
  ): Promise<ProvisioningResult[]> => {
    if (items.length === 0) {
      return []
    }

    if (ctx.dryRun) {
      return items.map((item) => ({
        adapterId: STRAPI_ADAPTER_ID,
        action: item.action,
        identifier: item.identifier,
        outcome: "skipped",
        details: "Dry-run mode enabled; no Strapi admin user mutation performed.",
      }))
    }

    const session = await authenticate(ctx)

    let roleMap: Map<string, number | string> | null = null
    let roleLoadError: string | null = null
    let userIndex: Map<string, ActualAccessRecord> | null = null

    const ensureRoleMap = async (): Promise<Map<string, number | string>> => {
      if (roleMap) {
        return roleMap
      }
      if (roleLoadError) {
        throw new Error(roleLoadError)
      }
      try {
        roleMap = await fetchRoleMap(session)
        return roleMap
      } catch (error) {
        roleLoadError = `Failed to load Strapi admin roles: ${formatThrownError(error)}`
        throw new Error(roleLoadError)
      }
    }

    const ensureUserIndex = async (): Promise<
      Map<string, ActualAccessRecord>
    > => {
      if (userIndex) {
        return userIndex
      }
      const users = await fetchAllUsers(session)
      userIndex = new Map<string, ActualAccessRecord>()
      for (const user of users) {
        const key = normalizeIdentifier(user.email ?? user.externalId)
        if (key) {
          userIndex.set(key, user)
        }
      }
      return userIndex
    }

    const results: ProvisioningResult[] = []

    for (const item of items) {
      if (item.action !== "grant" && item.action !== "update") {
        results.push({
          adapterId: STRAPI_ADAPTER_ID,
          action: item.action,
          identifier: item.identifier,
          outcome: "skipped",
          details: `Unsupported action "${item.action}" for Strapi grantAccess.`,
        })
        continue
      }

      const desiredRole = item.desiredRole?.trim()
      if (!desiredRole) {
        results.push({
          adapterId: STRAPI_ADAPTER_ID,
          action: item.action,
          identifier: item.identifier,
          outcome: "failed",
          details: "Missing desiredRole for Strapi admin access grant.",
        })
        continue
      }

      try {
        const roles = await ensureRoleMap()
        const roleId = roles.get(normalizeIdentifier(desiredRole))
        if (roleId === undefined) {
          results.push({
            adapterId: STRAPI_ADAPTER_ID,
            action: item.action,
            identifier: item.identifier,
            outcome: "failed",
            details: `Unknown Strapi admin role "${desiredRole}".`,
          })
          continue
        }

        const existingId = item.externalId?.trim()

        if (item.action === "update" || existingId) {
          let targetId = existingId
          if (!targetId) {
            const users = await ensureUserIndex()
            targetId = users.get(normalizeIdentifier(item.identifier))?.externalId
          }

          if (!targetId) {
            results.push({
              adapterId: STRAPI_ADAPTER_ID,
              action: item.action,
              identifier: item.identifier,
              outcome: "failed",
              details: `Unable to resolve Strapi admin user ID for "${item.identifier}".`,
            })
            continue
          }

          await requestJson(
            session,
            "PUT",
            `/admin/users/${encodeURIComponent(targetId)}`,
            {
              roles: [roleId],
              isActive: true,
            },
          )

          results.push({
            adapterId: STRAPI_ADAPTER_ID,
            action: item.action,
            identifier: item.identifier,
            outcome: "applied",
            details:
              item.action === "grant"
                ? `Reactivated Strapi admin user ${item.identifier} with role "${desiredRole}".`
                : `Updated Strapi admin user ${item.identifier} to role "${desiredRole}".`,
          })
          continue
        }

        const { firstname, lastname } = deriveAdminNames(
          item.identifier,
          item.metadata,
        )

        await requestJson(session, "POST", "/admin/users", {
          email: item.identifier,
          firstname,
          lastname,
          roles: [roleId],
          isActive: true,
        })

        results.push({
          adapterId: STRAPI_ADAPTER_ID,
          action: item.action,
          identifier: item.identifier,
          outcome: "applied",
          details: `Created Strapi admin user ${item.identifier} with role "${desiredRole}".`,
        })
      } catch (error) {
        const message = formatThrownError(error)
        ctx.logger?.error("Strapi grantAccess item failed", {
          adapterId: STRAPI_ADAPTER_ID,
          action: item.action,
          identifier: item.identifier,
          error: message,
        })
        results.push({
          adapterId: STRAPI_ADAPTER_ID,
          action: item.action,
          identifier: item.identifier,
          outcome: "failed",
          details: message,
        })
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

    if (ctx.dryRun) {
      return items.map((item) => ({
        adapterId: STRAPI_ADAPTER_ID,
        action: item.action,
        identifier: item.identifier,
        outcome: "skipped",
        details:
          "Dry-run mode enabled; no Strapi admin user deactivation performed.",
      }))
    }

    const session = await authenticate(ctx)
    let userIndex: Map<string, ActualAccessRecord> | null = null

    const ensureUserIndex = async (): Promise<
      Map<string, ActualAccessRecord>
    > => {
      if (userIndex) {
        return userIndex
      }
      const users = await fetchAllUsers(session)
      userIndex = new Map<string, ActualAccessRecord>()
      for (const user of users) {
        const key = normalizeIdentifier(user.email ?? user.externalId)
        if (key) {
          userIndex.set(key, user)
        }
      }
      return userIndex
    }

    const results: ProvisioningResult[] = []

    for (const item of items) {
      if (isProtectedItem(item.identifier, item.currentRole)) {
        results.push({
          adapterId: STRAPI_ADAPTER_ID,
          action: item.action,
          identifier: item.identifier,
          outcome: "skipped",
          details: `Skipped deactivation of protected Strapi admin user or role (${item.currentRole ?? item.identifier}).`,
        })
        continue
      }

      try {
        let userId = item.externalId?.trim()
        let resolvedRecord: ActualAccessRecord | undefined

        if (!userId) {
          const users = await ensureUserIndex()
          resolvedRecord = users.get(normalizeIdentifier(item.identifier))
          userId = resolvedRecord?.externalId
        }

        if (
          resolvedRecord &&
          isProtectedItem(item.identifier, item.currentRole, resolvedRecord)
        ) {
          results.push({
            adapterId: STRAPI_ADAPTER_ID,
            action: item.action,
            identifier: item.identifier,
            outcome: "skipped",
            details: `Skipped deactivation of protected Strapi admin user or role (${resolvedRecord.role}).`,
          })
          continue
        }

        if (!userId) {
          results.push({
            adapterId: STRAPI_ADAPTER_ID,
            action: item.action,
            identifier: item.identifier,
            outcome: "failed",
            details: `Unable to resolve Strapi admin user ID for "${item.identifier}".`,
          })
          continue
        }

        // Safe deactivation ONLY: never hard-delete admin::user so createdBy/updatedBy references remain intact.
        await requestJson(
          session,
          "PUT",
          `/admin/users/${encodeURIComponent(userId)}`,
          {
            isActive: false,
          },
        )

        results.push({
          adapterId: STRAPI_ADAPTER_ID,
          action: item.action,
          identifier: item.identifier,
          outcome: "applied",
          details: `Deactivated Strapi admin user ${item.identifier} (isActive: false) to preserve content authorship history.`,
        })
      } catch (error) {
        const message = formatThrownError(error)
        ctx.logger?.error("Strapi revokeAccess item failed", {
          adapterId: STRAPI_ADAPTER_ID,
          action: item.action,
          identifier: item.identifier,
          error: message,
        })
        results.push({
          adapterId: STRAPI_ADAPTER_ID,
          action: item.action,
          identifier: item.identifier,
          outcome: "failed",
          details: message,
        })
      }
    }

    return results
  }

  const healthCheck = async (
    ctx: AdapterContext,
  ): Promise<AdapterHealthCheckResult> => {
    try {
      const session = await authenticate(ctx)
      const payload = await requestJson(session, "GET", "/admin/roles")
      const roles = extractStrapiRoles(payload)
      return {
        ok: true,
        details: `Connected to Strapi Admin API (${roles.length} roles, auth: ${session.authMode}).`,
      }
    } catch (error) {
      return {
        ok: false,
        details: formatThrownError(error),
      }
    }
  }

  return {
    id: STRAPI_ADAPTER_ID,
    displayName: "Strapi Admin Panel",
    mode: "automated",
    identityKey: "email",
    requiredSecrets: STRAPI_REQUIRED_SECRETS,
    capabilities: STRAPI_CAPABILITIES,
    listAccess,
    dryRunDiff,
    grantAccess,
    revokeAccess,
    healthCheck,
  }
}

export const strapiAdapter: AccessAdapter = createStrapiAdapter()
