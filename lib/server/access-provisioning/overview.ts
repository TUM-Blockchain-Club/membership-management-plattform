import 'server-only'

import type {
  AccessOverviewEntry,
  AccessOverviewResult,
  AccessOverviewSummary,
  ConnectionStatus,
} from "@/lib/accessOverview"
import { resolveDesiredEntitlements } from "./desired"
import { normalizeIdentifier } from "./diff"
import { normalizeGitHubHandle, type PolicyMember } from "./policy"
import type { AccessProvisioningState } from "./rulesStore"
import type {
  AccessAdapter,
  AccessDiff,
  AccessDiffItem,
  DesiredEntitlement,
  SecretProvider,
} from "./types"

const PLATFORM_CHECK_TIMEOUT_MS = 30_000
const CONNECTION_CHECK_TIMEOUT_MS = 10_000

export type OverviewMember = PolicyMember & { Name?: string | null }

export interface PlatformCheckErrorDetails {
  platform: string
  error: string
  httpStatus?: number
}

interface CheckPlatformAccessOptions {
  adapter: AccessAdapter
  secrets: SecretProvider
  members: readonly OverviewMember[]
  state: AccessProvisioningState
  timeoutMs?: number
  onError?: (details: PlatformCheckErrorDetails) => void
}

class PlatformTimeoutError extends Error {
  readonly name = "Timeout"
}

class HealthCheckError extends Error {
  readonly name = "HealthCheckFailed"
}

async function withTimeout<T>(work: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new PlatformTimeoutError()), timeoutMs)
  })
  try {
    return await Promise.race([work, timeout])
  } finally {
    clearTimeout(timer)
  }
}

/** Messages can contain API response bodies, so only the type and status are kept. */
function safeErrorDetails(
  platform: string,
  error: unknown,
): PlatformCheckErrorDetails {
  const { name, status } = (error ?? {}) as { name?: string; status?: unknown }
  return {
    platform,
    error: name ?? "Unknown",
    ...(typeof status === "number" ? { httpStatus: status } : {}),
  }
}

/** What a diff item does; a manual task keeps the change it stands for. */
export function intendedAction(item: AccessDiffItem): string {
  if (item.action !== "manual_task") return item.action
  const original = item.metadata?.originalAction
  if (typeof original === "string") return original
  if (!item.desiredRole) return "revoke"
  return item.currentRole ? "update" : "grant"
}

function missingFieldLabel(adapterId: string, field: string): string {
  if (field === "externalHandle") return "GitHub username"
  return adapterId === "notion" ? "University email" : "Club email"
}

/**
 * Finds the member a platform account belongs to: by the diff's member id, else by
 * the account (GitHub username, or club or university email).
 */
export function createMemberMatcher<M extends OverviewMember>(
  adapterId: string,
  members: readonly M[],
): (identifier: string, memberId?: number) => M | undefined {
  const byId = new Map(members.map((member) => [member.id, member]))
  const byAccount = new Map<string, M>()
  for (const member of members) {
    const accounts =
      adapterId === "github"
        ? [normalizeGitHubHandle(member.GitHub)]
        : [member["TBC Email"], member["University Email"]]
    for (const account of accounts) {
      if (account?.trim()) byAccount.set(normalizeIdentifier(account), member)
    }
  }
  return (identifier, memberId) => {
    // Google Workspace identifiers are "<member email>|<group email>".
    const [account] = identifier.split("|")
    return (
      (memberId === undefined ? undefined : byId.get(memberId)) ??
      byAccount.get(normalizeIdentifier(account))
    )
  }
}

/**
 * Reduces a diff to the few fields the browser may see. `memberKey` is the
 * `members_main.id`; the page joins it with the member directory it already has.
 */
export function summarizeAccessDiff(
  diff: AccessDiff,
  members: readonly OverviewMember[],
  desired: readonly Pick<DesiredEntitlement, "memberId">[] = [],
): AccessOverviewSummary {
  const byId = new Map(members.map((member) => [member.id, member]))
  const findMember = createMemberMatcher(diff.adapterId, members)

  const describe = (
    identifier: string,
    memberId?: number,
  ): AccessOverviewEntry => {
    const [account, group] = identifier.split("|")
    const member = findMember(identifier, memberId)
    return {
      memberKey: typeof member?.id === "number" ? member.id : null,
      name: member?.Name?.trim() || null,
      memberStatus: member?.Status?.trim() || null,
      // Shown in the lists so access can be adjusted per department (e.g. Notion teamspaces).
      ...(member?.Department?.trim() ? { department: member.Department.trim() } : {}),
      account: account || null,
      ...(group ? { group } : {}),
    }
  }

  const toEntry = (item: AccessDiffItem): AccessOverviewEntry => {
    const entry = describe(item.identifier, item.memberId)
    // GitHub gives no username for invitations sent to an email address, so the
    // diff falls back to the invitation id.
    if (diff.adapterId === "github" && item.identifier === item.externalId) {
      entry.account = "Pending email invitation"
    }
    return {
      ...entry,
      ...(item.currentRole ? { currentRole: item.currentRole } : {}),
      ...(item.desiredRole ? { expectedRole: item.desiredRole } : {}),
    }
  }

  const byName = (a: AccessOverviewEntry, b: AccessOverviewEntry) =>
    (a.name ?? a.account ?? "").localeCompare(b.name ?? b.account ?? "") ||
    (a.group ?? "").localeCompare(b.group ?? "")

  const items = [
    ...diff.toGrant,
    ...diff.toRevoke,
    ...diff.toUpdate,
    ...diff.manualTasks,
  ]
  const entriesFor = (action: string) =>
    items
      .filter((item) => intendedAction(item) === action)
      .map(toEntry)
      .sort(byName)

  const unmatchedById = new Map(
    diff.unmappedIdentities.map((identity) => [identity.memberId, identity]),
  )

  const summary = {
    missing: entriesFor("grant"),
    remove: entriesFor("revoke"),
    wrongRole: entriesFor("update"),
    unmatched: [...unmatchedById.values()]
      .map((identity) => ({
        ...describe("", identity.memberId),
        missingField: missingFieldLabel(diff.adapterId, identity.missingField),
      }))
      .sort(byName),
    protectedAccounts: diff.protectedSkipped
      .map((identifier) => describe(identifier))
      .sort(byName),
  }

  // Correct: should have access, and nothing about them is listed above.
  const listed = new Set(
    Object.values(summary)
      .flat()
      .map((entry) => entry.memberKey)
      .filter((key): key is number => key !== null),
  )
  const correctMemberKeys = [...new Set(desired.map((entitlement) => entitlement.memberId))]
    .filter((id) => byId.has(id) && !listed.has(id))
    .sort((a, b) => a - b)

  return {
    status: "checked",
    checkedAt: diff.generatedAt,
    correct: diff.unchangedCount,
    correctMemberKeys,
    ...summary,
  }
}

/**
 * Every required secret, plus Notion's token: it is optional for the adapter, but
 * without it the adapter lists nobody and the diff would call everyone missing.
 */
export async function hasCredentials(
  adapter: AccessAdapter,
  secrets: SecretProvider,
): Promise<boolean> {
  const needed = adapter.requiredSecrets.filter(
    (secret) => secret.required !== false || adapter.id === "notion",
  )
  const present = await Promise.all(
    needed.map((secret) => secrets.hasSecret(secret.name, secret.envVar)),
  )
  return present.every(Boolean)
}

/**
 * Read-only check of one platform. Never throws: a slow or failing platform is
 * reported as failed, without the adapter's error text.
 */
export async function checkPlatformAccess({
  adapter,
  secrets,
  members,
  state,
  timeoutMs = PLATFORM_CHECK_TIMEOUT_MS,
  onError,
}: CheckPlatformAccessOptions): Promise<AccessOverviewResult> {
  const check = async (): Promise<AccessOverviewResult> => {
    if (!(await hasCredentials(adapter, secrets))) {
      return { status: "not_connected" }
    }
    const desired = resolveDesiredEntitlements(members, state, adapter)
    const diff = await adapter.dryRunDiff(desired, { secrets, dryRun: true })
    return summarizeAccessDiff(diff, members, desired)
  }

  try {
    return await withTimeout(check(), timeoutMs)
  } catch (error) {
    onError?.(safeErrorDetails(adapter.id, error))
    return {
      status: "failed",
      reason: error instanceof PlatformTimeoutError ? "timeout" : "error",
    }
  }
}

const AUTOMATIC_ACCESS_PLATFORMS = new Set(["pitch", "access-management"])

/**
 * Live connection status. "connected" means the platform accepted the stored
 * credentials just now, not only that credentials exist. Never throws.
 */
export async function checkPlatformConnection({
  adapter,
  secrets,
  timeoutMs = CONNECTION_CHECK_TIMEOUT_MS,
  onError,
}: Pick<
  CheckPlatformAccessOptions,
  "adapter" | "secrets" | "timeoutMs" | "onError"
>): Promise<ConnectionStatus> {
  if (AUTOMATIC_ACCESS_PLATFORMS.has(adapter.id)) return "automatic"
  if (adapter.mode === "manual") return "manual"

  const check = async (): Promise<ConnectionStatus> => {
    if (!(await hasCredentials(adapter, secrets))) return "setup_needed"
    const health = await adapter.healthCheck?.({ secrets, dryRun: true })
    if (!health?.ok) throw new HealthCheckError()
    return "connected"
  }

  try {
    return await withTimeout(check(), timeoutMs)
  } catch (error) {
    onError?.(safeErrorDetails(adapter.id, error))
    return "failed"
  }
}
