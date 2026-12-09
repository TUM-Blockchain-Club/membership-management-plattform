import { formatGroupMembershipId } from "../access-provisioning/adapters/google-workspace"
import {
  MANAGED_PLATFORM_IDS,
  resolveMemberEmail,
  type PolicyMember,
} from "../access-provisioning/policy"
import {
  evaluateEntitlementsFromStoredRules,
  type AccessProvisioningState,
} from "../access-provisioning/rulesStore"
import type {
  AccessAdapter,
  AccessDiffItem,
  DesiredEntitlement,
  ProvisioningResult,
  SecretProvider,
} from "../access-provisioning/types"
import type { JoinerManualTask } from "../../joiners/types"

const GOOGLE_WORKSPACE_PLATFORM = "google-workspace"
const TALLY_PLATFORM = "tally"
const DEFAULT_ALL_MEMBERS_GROUP = "members@tum-blockchain.com"
const TALLY_API_KEY_SECRET = "tally.api_key"
const TALLY_API_KEY_ENV = "TALLY_API_KEY"

export const DEFAULT_GOOGLE_PROPAGATION_RETRY_DELAYS_MS: readonly number[] = [
  1500, 3000,
]

export type PlannedJoinerAccess = {
  googleGroups: string[]
  tally: boolean
  manualTasks: JoinerManualTask[]
}

export type GrantJoinerAccessResult = {
  status: "done" | "partial"
  googleGroupsAdded: string[]
  tallyInvited: boolean
  manualTasks: JoinerManualTask[]
  errors: string[]
}

type GoogleGroupRole = "MEMBER" | "MANAGER" | "OWNER"

interface PlannedGoogleGroupTarget {
  groupEmail: string
  role: GoogleGroupRole
  requiresApproval: boolean
}

function normalizeEmail(value: string | null | undefined): string {
  return typeof value === "string" ? value.trim().toLowerCase() : ""
}

function dedupeEmails(values: readonly string[]): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const raw of values) {
    const normalized = normalizeEmail(raw)
    if (normalized && !seen.has(normalized)) {
      seen.add(normalized)
      result.push(normalized)
    }
  }
  return result
}

function normalizeGoogleRole(role: string | null | undefined): GoogleGroupRole {
  const normalized = typeof role === "string" ? role.trim().toUpperCase() : ""
  if (normalized === "OWNER") {
    return "OWNER"
  }
  if (
    normalized === "MANAGER" ||
    normalized === "ADMIN" ||
    normalized === "ADVISOR_MANAGER"
  ) {
    return "MANAGER"
  }
  return "MEMBER"
}

function extractDesiredGoogleGroups(entitlement: DesiredEntitlement): string[] {
  const metadata = entitlement.metadata
  if (metadata && Array.isArray(metadata.groups)) {
    const groups = dedupeEmails(
      metadata.groups.filter((g): g is string => typeof g === "string"),
    )
    if (groups.length > 0) {
      return groups
    }
  }

  if (metadata && typeof metadata.group === "string" && metadata.group.trim()) {
    return [normalizeEmail(metadata.group)]
  }

  if (
    metadata &&
    typeof metadata.groupEmail === "string" &&
    metadata.groupEmail.trim()
  ) {
    return [normalizeEmail(metadata.groupEmail)]
  }

  return [DEFAULT_ALL_MEMBERS_GROUP]
}

function resolveGoogleRoleForGroup(
  entitlement: DesiredEntitlement,
  groupEmail: string,
): GoogleGroupRole {
  const groupRoles = entitlement.metadata?.groupRoles
  if (groupRoles && typeof groupRoles === "object" && !Array.isArray(groupRoles)) {
    for (const [key, value] of Object.entries(
      groupRoles as Record<string, unknown>,
    )) {
      if (
        normalizeEmail(key) === groupEmail &&
        typeof value === "string" &&
        value.trim()
      ) {
        return normalizeGoogleRole(value)
      }
    }
  }
  return normalizeGoogleRole(entitlement.targetRole)
}

function isEntitlementApprovalRequired(entitlement: DesiredEntitlement): boolean {
  return entitlement.metadata?.requiresApproval === true
}

function buildGoogleGroupTargets(
  entitlement: DesiredEntitlement,
): PlannedGoogleGroupTarget[] {
  const groups = extractDesiredGoogleGroups(entitlement)
  const metaApproval = isEntitlementApprovalRequired(entitlement)

  return groups.map((groupEmail) => {
    const role = resolveGoogleRoleForGroup(entitlement, groupEmail)
    const requiresApproval =
      metaApproval || role === "OWNER" || role === "MANAGER"
    return {
      groupEmail,
      role,
      requiresApproval,
    }
  })
}

function buildManualTaskReason(
  platformId: string,
  entitlement: DesiredEntitlement,
  target: string,
): string {
  if (!target) {
    return `Missing target email for ${platformId} (${entitlement.targetRole}); grant manually`
  }
  return `Grant ${entitlement.targetRole} access on ${platformId} manually`
}

function collectOtherPlatformManualTasks(
  member: PolicyMember,
  state: AccessProvisioningState,
): JoinerManualTask[] {
  const tasks: JoinerManualTask[] = []

  for (const platformId of MANAGED_PLATFORM_IDS) {
    if (
      platformId === GOOGLE_WORKSPACE_PLATFORM ||
      platformId === TALLY_PLATFORM
    ) {
      continue
    }

    const entitlements = evaluateEntitlementsFromStoredRules(
      [member],
      state.rules,
      state.grants,
      platformId,
    )

    for (const entitlement of entitlements) {
      const target = resolveMemberEmail(member, platformId)
      tasks.push({
        platform: platformId,
        target,
        reason: buildManualTaskReason(platformId, entitlement, target),
      })
    }
  }

  return tasks
}

function defaultSleep(ms: number): Promise<void> {
  if (ms <= 0) {
    return Promise.resolve()
  }
  return new Promise((resolve) => {
    setTimeout(resolve, ms)
  })
}

function formatErrorMessage(err: unknown): string {
  if (err instanceof Error) {
    return err.message
  }
  return String(err)
}

function isTransientGoogleUserNotFoundError(
  message: string,
  err?: unknown,
): boolean {
  if (err && typeof err === "object") {
    const name = (err as { name?: unknown }).name
    if (name === "MissingSecretError") {
      return false
    }
    const status = (err as { status?: unknown }).status
    if (status === 404 || status === 400) {
      return true
    }
  }

  return (
    /\b(404|400)\b/.test(message) ||
    /not\s*found|does not exist|invalid input|userkey|memberkey/i.test(message)
  )
}

/**
 * Computes the planned automated grants and manual follow-up tasks for a single
 * joiner using the stored access-provisioning rules.
 */
export function planJoinerAccess(
  member: PolicyMember,
  state: AccessProvisioningState,
  options?: {
    tallyConnected?: boolean
    missingGoogleGroups?: ReadonlySet<string>
  },
): PlannedJoinerAccess {
  const missingGroups = new Set<string>()
  if (options?.missingGoogleGroups) {
    for (const group of options.missingGoogleGroups) {
      const normalized = normalizeEmail(group)
      if (normalized) {
        missingGroups.add(normalized)
      }
    }
  }

  const googleGroups: string[] = []
  let tally = false
  const manualTasks: JoinerManualTask[] = []

  const googleEntitlements = evaluateEntitlementsFromStoredRules(
    [member],
    state.rules,
    state.grants,
    GOOGLE_WORKSPACE_PLATFORM,
  )
  const googleEmail = normalizeEmail(
    resolveMemberEmail(member, GOOGLE_WORKSPACE_PLATFORM),
  )

  for (const entitlement of googleEntitlements) {
    for (const target of buildGoogleGroupTargets(entitlement)) {
      if (target.requiresApproval) {
        manualTasks.push({
          platform: GOOGLE_WORKSPACE_PLATFORM,
          target: target.groupEmail,
          reason: `Google Group ${target.groupEmail} (${target.role}) requires manual approval`,
        })
      } else if (missingGroups.has(target.groupEmail)) {
        manualTasks.push({
          platform: GOOGLE_WORKSPACE_PLATFORM,
          target: target.groupEmail,
          reason: googleEmail
            ? `Google Group ${target.groupEmail} does not exist in Workspace; add ${googleEmail} manually`
            : `Google Group ${target.groupEmail} does not exist in Workspace; add manually`,
        })
      } else if (!googleEmail) {
        manualTasks.push({
          platform: GOOGLE_WORKSPACE_PLATFORM,
          target: target.groupEmail,
          reason: `Missing club email for Google Group ${target.groupEmail}; add manually`,
        })
      } else {
        googleGroups.push(target.groupEmail)
      }
    }
  }

  const tallyEntitlements = evaluateEntitlementsFromStoredRules(
    [member],
    state.rules,
    state.grants,
    TALLY_PLATFORM,
  )
  if (tallyEntitlements.length > 0) {
    const tallyEntitlement = tallyEntitlements[0]
    const tallyTarget =
      tallyEntitlement.email?.trim() ||
      resolveMemberEmail(member, TALLY_PLATFORM)

    if (isEntitlementApprovalRequired(tallyEntitlement)) {
      manualTasks.push({
        platform: TALLY_PLATFORM,
        target: tallyTarget,
        reason: "Tally access requires manual approval",
      })
    } else if (options?.tallyConnected === false) {
      manualTasks.push({
        platform: TALLY_PLATFORM,
        target: tallyTarget,
        reason: "Tally API key is not configured; invite manually",
      })
    } else if (!tallyTarget) {
      manualTasks.push({
        platform: TALLY_PLATFORM,
        target: "",
        reason: "Missing club email for Tally invite; invite manually",
      })
    } else {
      tally = true
    }
  }

  manualTasks.push(...collectOtherPlatformManualTasks(member, state))

  const rawMemberName = (member as PolicyMember & { Name?: string | null }).Name
  const memberName =
    typeof rawMemberName === "string" ? rawMemberName.trim() || undefined : undefined
  const namedManualTasks = memberName
    ? manualTasks.map((task) => ({ ...task, memberName: task.memberName ?? memberName }))
    : manualTasks

  return {
    googleGroups: dedupeEmails(googleGroups),
    tally,
    manualTasks: namedManualTasks,
  }
}

async function grantGoogleGroupsForJoiner(input: {
  member: PolicyMember
  state: AccessProvisioningState
  secrets: SecretProvider
  googleAdapter: AccessAdapter
  groupExists: (groupEmail: string) => Promise<boolean>
  sleep: (ms: number) => Promise<void>
  retryDelaysMs: readonly number[]
}): Promise<{
  googleGroupsAdded: string[]
  manualTasks: JoinerManualTask[]
  errors: string[]
}> {
  const entitlements = evaluateEntitlementsFromStoredRules(
    [input.member],
    input.state.rules,
    input.state.grants,
    GOOGLE_WORKSPACE_PLATFORM,
  )
  if (entitlements.length === 0) {
    return { googleGroupsAdded: [], manualTasks: [], errors: [] }
  }

  const entitlement = entitlements[0]
  const memberEmail = normalizeEmail(
    entitlement.email || resolveMemberEmail(input.member, GOOGLE_WORKSPACE_PLATFORM),
  )
  const targets = buildGoogleGroupTargets(entitlement)
  const manualTasks: JoinerManualTask[] = []
  const errors: string[] = []
  const groupByIdentifier = new Map<string, string>()
  const pendingItems: AccessDiffItem[] = []

  for (const target of targets) {
    if (target.requiresApproval) {
      manualTasks.push({
        platform: GOOGLE_WORKSPACE_PLATFORM,
        target: target.groupEmail,
        reason: `Google Group ${target.groupEmail} (${target.role}) requires manual approval`,
      })
      continue
    }

    if (!memberEmail) {
      manualTasks.push({
        platform: GOOGLE_WORKSPACE_PLATFORM,
        target: target.groupEmail,
        reason: `Missing club email for Google Group ${target.groupEmail}; add manually`,
      })
      continue
    }

    // Check every group named by the rules directly via groupExists rather than
    // googleAdapter.dryRunDiff, which only inspects GOOGLE_WORKSPACE_DEFAULT_MANAGED_GROUPS.
    let exists = false
    try {
      exists = await input.groupExists(target.groupEmail)
    } catch (err) {
      const msg = formatErrorMessage(err)
      errors.push(
        `Failed to verify Google Group ${target.groupEmail}: ${msg}`,
      )
      continue
    }

    if (!exists) {
      manualTasks.push({
        platform: GOOGLE_WORKSPACE_PLATFORM,
        target: target.groupEmail,
        reason: `Google Group ${target.groupEmail} does not exist in Workspace; add ${memberEmail} manually`,
      })
      continue
    }

    const identifier = formatGroupMembershipId(memberEmail, target.groupEmail)
    groupByIdentifier.set(identifier, target.groupEmail)
    pendingItems.push({
      action: "grant",
      memberId: entitlement.memberId,
      identifier,
      desiredRole: target.role,
      reason: `Grant ${target.role} access to Google Group ${target.groupEmail}`,
      metadata: {
        ...(entitlement.metadata ?? {}),
        memberEmail,
        groupEmail: target.groupEmail,
      },
    })
  }

  if (pendingItems.length === 0) {
    return { googleGroupsAdded: [], manualTasks, errors }
  }

  const googleGroupsAdded: string[] = []
  let remainingItems = pendingItems

  // Newly created Google Workspace accounts can take a moment to propagate
  // across Directory API endpoints, producing transient 404/400 user-not-found errors.
  for (let attempt = 0; attempt <= input.retryDelaysMs.length; attempt += 1) {
    let results: ProvisioningResult[]
    try {
      results = await input.googleAdapter.grantAccess(remainingItems, {
        secrets: input.secrets,
        dryRun: false,
      })
    } catch (err) {
      const msg = formatErrorMessage(err)
      if (
        attempt < input.retryDelaysMs.length &&
        isTransientGoogleUserNotFoundError(msg, err)
      ) {
        await input.sleep(input.retryDelaysMs[attempt])
        continue
      }
      errors.push(`Google Workspace group grant failed: ${msg}`)
      remainingItems = []
      break
    }

    const retryItems: AccessDiffItem[] = []
    const itemByIdentifier = new Map(
      remainingItems.map((item) => [item.identifier, item]),
    )

    for (const res of results) {
      const groupEmail = groupByIdentifier.get(res.identifier) ?? res.identifier
      if (res.outcome === "applied") {
        googleGroupsAdded.push(groupEmail)
      } else if (res.outcome === "queued_manual") {
        manualTasks.push({
          platform: GOOGLE_WORKSPACE_PLATFORM,
          target: groupEmail,
          reason: res.details || `Add to Google Group ${groupEmail} manually`,
        })
      } else if (res.outcome === "failed") {
        const details = res.details || `Failed to add to Google Group ${groupEmail}`
        const originalItem = itemByIdentifier.get(res.identifier)
        if (
          originalItem &&
          attempt < input.retryDelaysMs.length &&
          isTransientGoogleUserNotFoundError(details)
        ) {
          retryItems.push(originalItem)
        } else {
          errors.push(details)
        }
      }
    }

    if (retryItems.length === 0) {
      remainingItems = []
      break
    }

    if (attempt < input.retryDelaysMs.length) {
      await input.sleep(input.retryDelaysMs[attempt])
      remainingItems = retryItems
    } else {
      for (const item of retryItems) {
        const groupEmail =
          groupByIdentifier.get(item.identifier) ?? item.identifier
        errors.push(`Failed to add to Google Group ${groupEmail} after retries`)
      }
      remainingItems = []
    }
  }

  return {
    googleGroupsAdded: dedupeEmails(googleGroupsAdded),
    manualTasks,
    errors,
  }
}

async function grantTallyForJoiner(input: {
  member: PolicyMember
  state: AccessProvisioningState
  secrets: SecretProvider
  tallyAdapter: AccessAdapter
}): Promise<{
  tallyInvited: boolean
  manualTasks: JoinerManualTask[]
  errors: string[]
}> {
  const entitlements = evaluateEntitlementsFromStoredRules(
    [input.member],
    input.state.rules,
    input.state.grants,
    TALLY_PLATFORM,
  )
  if (entitlements.length === 0) {
    return { tallyInvited: false, manualTasks: [], errors: [] }
  }

  const desired = entitlements[0]
  const memberEmail = normalizeEmail(
    desired.email || resolveMemberEmail(input.member, TALLY_PLATFORM),
  )

  if (isEntitlementApprovalRequired(desired)) {
    return {
      tallyInvited: false,
      manualTasks: [
        {
          platform: TALLY_PLATFORM,
          target: memberEmail,
          reason: "Tally access requires manual approval",
        },
      ],
      errors: [],
    }
  }

  const hasApiKey = await input.secrets.hasSecret(
    TALLY_API_KEY_SECRET,
    TALLY_API_KEY_ENV,
  )
  if (!hasApiKey) {
    return {
      tallyInvited: false,
      manualTasks: [
        {
          platform: TALLY_PLATFORM,
          target: memberEmail,
          reason: "Tally API key (tally.api_key) is not configured; invite manually",
        },
      ],
      errors: [],
    }
  }

  if (!memberEmail) {
    return {
      tallyInvited: false,
      manualTasks: [
        {
          platform: TALLY_PLATFORM,
          target: "",
          reason: "Missing club email for Tally invite; invite manually",
        },
      ],
      errors: [],
    }
  }

  const manualTasks: JoinerManualTask[] = []
  const errors: string[] = []
  let tallyInvited = false

  try {
    // Pass only this joiner to dryRunDiff and inspect only toGrant matching their email.
    // Never touch toRevoke / revokeAccess from a single-joiner pass.
    const diff = await input.tallyAdapter.dryRunDiff([desired], {
      secrets: input.secrets,
      dryRun: true,
    })

    const matchingGrants = diff.toGrant.filter(
      (item) => normalizeEmail(item.identifier) === memberEmail,
    )
    const approvedGrants: AccessDiffItem[] = []

    for (const item of matchingGrants) {
      if (item.requiresApproval === true || item.metadata?.requiresApproval === true) {
        manualTasks.push({
          platform: TALLY_PLATFORM,
          target: item.identifier,
          reason: item.reason || "Tally access requires manual approval",
        })
      } else {
        approvedGrants.push(item)
      }
    }

    for (const task of diff.manualTasks) {
      if (normalizeEmail(task.identifier) === memberEmail) {
        manualTasks.push({
          platform: TALLY_PLATFORM,
          target: task.identifier,
          reason: task.reason || "Invite to Tally manually",
        })
      }
    }

    if (approvedGrants.length > 0) {
      const results = await input.tallyAdapter.grantAccess(approvedGrants, {
        secrets: input.secrets,
        dryRun: false,
      })

      for (const res of results) {
        if (res.outcome === "applied") {
          tallyInvited = true
        } else if (res.outcome === "queued_manual") {
          manualTasks.push({
            platform: TALLY_PLATFORM,
            target: res.identifier,
            reason: res.details || "Invite to Tally manually",
          })
        } else if (res.outcome === "failed") {
          errors.push(res.details || `Failed to invite ${res.identifier} to Tally`)
        }
      }
    }
  } catch (err) {
    errors.push(`Tally access provisioning failed: ${formatErrorMessage(err)}`)
  }

  return { tallyInvited, manualTasks, errors }
}

/**
 * Plans and grants platform access for a single new joiner without ever
 * calling `revokeAccess` on any adapter.
 */
export async function grantJoinerAccess(input: {
  member: PolicyMember
  state: AccessProvisioningState
  secrets: SecretProvider
  googleAdapter: AccessAdapter
  tallyAdapter: AccessAdapter
  groupExists: (groupEmail: string) => Promise<boolean>
  sleep?: (ms: number) => Promise<void>
  retryDelaysMs?: readonly number[]
}): Promise<GrantJoinerAccessResult> {
  const sleep = input.sleep ?? defaultSleep
  const retryDelaysMs =
    input.retryDelaysMs ?? DEFAULT_GOOGLE_PROPAGATION_RETRY_DELAYS_MS

  const googleResult = await grantGoogleGroupsForJoiner({
    member: input.member,
    state: input.state,
    secrets: input.secrets,
    googleAdapter: input.googleAdapter,
    groupExists: input.groupExists,
    sleep,
    retryDelaysMs,
  })

  const tallyResult = await grantTallyForJoiner({
    member: input.member,
    state: input.state,
    secrets: input.secrets,
    tallyAdapter: input.tallyAdapter,
  })

  const otherManualTasks = collectOtherPlatformManualTasks(
    input.member,
    input.state,
  )

  const rawMemberName = (input.member as PolicyMember & { Name?: string | null }).Name
  const memberName =
    typeof rawMemberName === "string" ? rawMemberName.trim() || undefined : undefined

  const rawManualTasks = [
    ...googleResult.manualTasks,
    ...tallyResult.manualTasks,
    ...otherManualTasks,
  ]
  const manualTasks = memberName
    ? rawManualTasks.map((task) => ({ ...task, memberName: task.memberName ?? memberName }))
    : rawManualTasks
  const errors = [...googleResult.errors, ...tallyResult.errors]

  return {
    status: errors.length > 0 ? "partial" : "done",
    googleGroupsAdded: googleResult.googleGroupsAdded,
    tallyInvited: tallyResult.tallyInvited,
    manualTasks,
    errors,
  }
}
