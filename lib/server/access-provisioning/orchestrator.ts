// The only code that calls an adapter's grantAccess or revokeAccess. Everything
// else plans (dryRunDiff) or reads. A change runs only when it was planned into the
// run log, is `auto` or approved by a manager, both kill switches allow its
// platform, and it is still needed according to a fresh diff.

import { isAbortError } from "./abort"
import { resolveDesiredEntitlements } from "./desired"
import { computeAccessDiff, normalizeIdentifier } from "./diff"
import {
  createMemberMatcher,
  hasCredentials,
  intendedAction,
  type OverviewMember,
} from "./overview"
import { memberEmailField, normalizeGitHubHandle } from "./policy"
import type { AccessProvisioningState } from "./rulesStore"
import {
  RunStoreError,
  UNFINISHED_ACTION_STATUSES,
  type ActionClassification,
  type ActionFilter,
  type ActionKind,
  type ActionRow,
  type ActionStatus,
  type NewActionRow,
  type RunRow,
  type RunStatus,
  type RunStore,
  type RunTrigger,
} from "./runStore"
import type {
  AccessAdapter,
  AccessDiff,
  AccessDiffItem,
  ActualAccessRecord,
  AdapterLogger,
  DesiredEntitlement,
  ProvisioningResult,
  SecretProvider,
} from "./types"

/** Must be exactly "true" for any write to run. Unset means off. */
export const WRITES_ENABLED_ENV = "ACCESS_PROVISIONING_WRITES_ENABLED"
/** Comma-separated platform ids that may be written. Unset or empty means none. */
export const WRITE_PLATFORMS_ENV = "ACCESS_PROVISIONING_WRITE_PLATFORMS"

/** Changes after the 20th in one run need approval, however safe each one is. */
export const MAX_ACTIONS_PER_RUN = 20
export const PLAN_READ_TIMEOUT_MS = 30_000
export const WRITE_TIMEOUT_MS = 20_000
/**
 * A run still `executing` after this long has stopped (a server function lives at most
 * 5 minutes), so it may be cancelled. Its change that was running is marked
 * `failed` with `interrupted`: nobody knows whether the platform made it.
 */
export const STUCK_RUN_AFTER_MS = 15 * 60_000

export type Env = Readonly<Record<string, string | undefined>>
export type WriteBlock = "writes_disabled" | "platform_not_allowed"

export type ClassificationReason =
  | "manual_platform"
  | "manual_task"
  | "manual_result"
  | "revoke"
  | "privileged_role"
  | "privileged_access"
  | "unknown_role"
  | "adapter_requires_approval"
  | "member_editable_identifier"
  | "over_run_limit"

const PRIVILEGE_REASONS = new Set<string>(["privileged_role", "privileged_access", "unknown_role"])

export class ProvisioningRunError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string,
  ) {
    super(message)
    this.name = "ProvisioningRunError"
  }
}

/** Why writes to a platform are blocked right now, or null when they may run. Read it every time. */
export function writeBlockFor(platformId: string, env: Env): WriteBlock | null {
  if (env[WRITES_ENABLED_ENV]?.trim().toLowerCase() !== "true") return "writes_disabled"
  const allowed = new Set(
    (env[WRITE_PLATFORMS_ENV] ?? "")
      .split(/[\s,]+/)
      .map((id) => id.trim().toLowerCase())
      .filter(Boolean),
  )
  return allowed.has(platformId) ? null : "platform_not_allowed"
}

export type IdentifierSource = "github_username" | "university_email" | "club_email"

export function identifierSource(
  adapter: Pick<AccessAdapter, "id" | "identityKey">,
): IdentifierSource {
  if (adapter.identityKey === "externalHandle") return "github_username"
  return memberEmailField(adapter.id) === "University Email" ? "university_email" : "club_email"
}

/**
 * Identifiers a member can change on their own profile. A change keyed by one could
 * give access to an account the member chose, so it always needs approval. The club
 * email is not here: row-level security and the role trigger on `members_main`
 * stop members from changing it (checked against production on 2026-12-14).
 */
export const MEMBER_EDITABLE_IDENTIFIERS: ReadonlySet<IdentifierSource> = new Set([
  "github_username",
  "university_email",
])

type ChangeShape = Pick<AccessDiffItem, "action" | "identifier" | "desiredRole" | "currentRole" | "metadata">

/** Privileged roles come from the adapter's role catalog; a role it does not list counts as privileged. */
export function privilegeReasons(
  adapter: Pick<AccessAdapter, "roles" | "isPrivilegedItem">,
  item: ChangeShape,
): ClassificationReason[] {
  const reasons = new Set<ClassificationReason>()
  for (const role of [item.desiredRole, item.currentRole]) {
    const id = role?.trim().toLowerCase()
    if (!id) continue
    const known = adapter.roles.find((entry) => entry.id.toLowerCase() === id)
    if (!known) reasons.add("unknown_role")
    else if (known.privileged) reasons.add("privileged_role")
  }
  if (adapter.isPrivilegedItem?.(item as AccessDiffItem)) reasons.add("privileged_access")
  return [...reasons]
}

/**
 * auto: runs without a decision. approval: waits for a manager. manual: a person
 * makes the change on the platform. `nextIsOverLimit` is called once for every
 * change that is not manual, in plan order.
 */
export function classifyChange(
  adapter: Pick<AccessAdapter, "id" | "mode" | "identityKey" | "roles" | "isPrivilegedItem">,
  item: AccessDiffItem,
  nextIsOverLimit: () => boolean,
): { classification: ActionClassification; reasons: ClassificationReason[] } {
  if (adapter.mode === "manual") return { classification: "manual", reasons: ["manual_platform"] }
  if (item.action === "manual_task") return { classification: "manual", reasons: ["manual_task"] }

  const reasons = new Set<ClassificationReason>()
  if (item.action === "revoke") reasons.add("revoke")
  for (const reason of privilegeReasons(adapter, item)) reasons.add(reason)
  if (item.requiresApproval) reasons.add("adapter_requires_approval")
  if (MEMBER_EDITABLE_IDENTIFIERS.has(identifierSource(adapter))) reasons.add("member_editable_identifier")
  if (nextIsOverLimit()) reasons.add("over_run_limit")
  return { classification: reasons.size > 0 ? "approval" : "auto", reasons: [...reasons] }
}

const INITIAL_STATUS: Record<ActionClassification, ActionStatus> = {
  auto: "approved",
  approval: "pending_approval",
  manual: "open",
}

const changeKey = (row: { platform_id: string; action: string; identifier: string }) =>
  `${row.platform_id}\0${row.action}\0${row.identifier.trim().toLowerCase()}`

const clip = (text: string | undefined, max: number) =>
  text ? (text.length > max ? `${text.slice(0, max - 1)}…` : text) : null

export interface Decider {
  memberId: number
  /** The decider's own club email, university email and GitHub username. */
  identifiers: readonly (string | null | undefined)[]
}

export interface PlatformPlan {
  platformId: string
  status: "planned" | "not_connected" | "failed"
  reason?: "timeout" | "error"
  actionCount: number
  /** Changes left out because an earlier run already queued them. */
  alreadyQueued: number
  /** Members the platform cannot be checked for (missing identifier). */
  unmatched: number
}

export interface PlanRunInput {
  platformIds: readonly string[]
  memberIds?: readonly number[]
  trigger?: RunTrigger
  startedBy: number | null
  /**
   * Members deleted from members_main, rebuilt from the identifier snapshot. Their
   * accounts are matched by those identifiers, and they should have no access at all.
   */
  removedMembers?: readonly OverviewMember[]
  /**
   * Manual platforms cannot read who has access. When given, a manual platform plans
   * only these members, comparing the access they should have now with the access
   * they should have had as they were before their change (these records).
   */
  manualBaseline?: readonly OverviewMember[]
  /**
   * Members whose TBC Email, University Email or GitHub changed, with the identifiers
   * they had before (same id). Accounts under those identifiers are matched to the
   * member, so they are planned for removal; they never get access themselves. An
   * identifier that now belongs to someone else stays theirs.
   */
  formerIdentities?: readonly OverviewMember[]
  /**
   * Per member: a change already planned (in any status) at or after this time is not
   * planned again. Makes processing the same member change twice do nothing.
   */
  plannedSince?: ReadonlyMap<number, string>
}

export interface PlanRunResult {
  run: RunRow | null
  actions: ActionRow[]
  platforms: PlatformPlan[]
}

export interface ExecuteRunResult {
  run: RunRow | null
  succeeded: number
  failed: number
  skipped: number
  /** Platforms left untouched, and why. Their approved changes stay approved. */
  blocked: { platformId: string; reason: WriteBlock | "diff_failed" | "manual_platform" }[]
  /** Set when a kill switch turned off during the run; the remaining changes stay approved. */
  stoppedBy: WriteBlock | null
}

export interface SupersedeResult {
  /** Actions cancelled with error_code `superseded`. */
  cancelled: ActionRow[]
  /** The runs they belonged to. */
  runIds: string[]
}

export interface CancelRunResult {
  run: RunRow
  cancelledActions: number
  /** Changes that were running when the run stopped: check each on the platform by hand. */
  interruptedActions: number
}

export interface OrchestratorDeps {
  store: RunStore
  adapters: { require(id: string): AccessAdapter }
  secrets: SecretProvider
  loadMembers(): Promise<readonly OverviewMember[]>
  /** Rules and grants that decide who should have the platform (see `loadDesiredAccessState`). */
  loadState(platformId: string): Promise<AccessProvisioningState>
  /** Read on every check, so turning a switch off stops a run between two changes. */
  env?: () => Env
  now?: () => Date
  maxActionsPerRun?: number
  readTimeoutMs?: number
  writeTimeoutMs?: number
  logger?: AdapterLogger
}

function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  // Reads only: a write is cancelled through its signal and never raced.
  return new Promise<T>((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason)
    signal.addEventListener("abort", () => reject(signal.reason), { once: true })
    work.then(resolve, reject)
  })
}

export function createProvisioningOrchestrator(deps: OrchestratorDeps) {
  const { store, adapters, secrets } = deps
  const env = deps.env ?? (() => process.env)
  const now = deps.now ?? (() => new Date())
  const maxActions = deps.maxActionsPerRun ?? MAX_ACTIONS_PER_RUN
  const readTimeoutMs = deps.readTimeoutMs ?? PLAN_READ_TIMEOUT_MS
  const writeTimeoutMs = deps.writeTimeoutMs ?? WRITE_TIMEOUT_MS
  const iso = () => now().toISOString()

  const requireAdapter = (platformId: string) => {
    try {
      return adapters.require(platformId)
    } catch {
      throw new ProvisioningRunError("Unknown platform.", 400, "unknown_platform")
    }
  }

  const diffPlatform = async (
    adapter: AccessAdapter,
    members: readonly OverviewMember[],
    options: { removedIds?: ReadonlySet<number>; manualBaseline?: readonly OverviewMember[] } = {},
  ): Promise<{ diff: AccessDiff } | { diff: null; status: "not_connected" | "failed"; reason?: "timeout" | "error" }> => {
    if (!(await hasCredentials(adapter, secrets))) return { diff: null, status: "not_connected" }
    const signal = AbortSignal.timeout(readTimeoutMs)
    try {
      const state = await deps.loadState(adapter.id)
      const keep = (entitlement: DesiredEntitlement) => !options.removedIds?.has(entitlement.memberId)
      if (adapter.mode === "manual" && options.manualBaseline) {
        // Nothing to read: compare the access these members should have now with the
        // access they should have had before their change.
        const baselineIds = new Set(options.manualBaseline.map((member) => member.id))
        const desired = resolveDesiredEntitlements(members.filter((member) => baselineIds.has(member.id)), state, adapter, { now }).filter(keep)
        const assumed = resolveDesiredEntitlements(options.manualBaseline, state, adapter, { now })
        const actual: ActualAccessRecord[] = assumed.map((entitlement) => ({
          externalId: (adapter.identityKey === "externalHandle" ? entitlement.externalHandle : entitlement.email) ?? "",
          email: entitlement.email,
          externalHandle: entitlement.externalHandle,
          role: entitlement.targetRole,
          status: "active" as const,
        })).filter((record) => record.externalId !== "")
        const diff = computeAccessDiff({ adapterId: adapter.id, identityKey: adapter.identityKey, desired, actual, manualOnly: true, now })
        return { diff }
      }
      const desired = resolveDesiredEntitlements(members, state, adapter, { now }).filter(keep)
      const diff = await untilAborted(adapter.dryRunDiff(desired, { secrets, dryRun: true, signal }), signal)
      return { diff }
    } catch (error) {
      const timeout = isAbortError(error, signal)
      deps.logger?.error("Access plan diff failed", {
        platform: adapter.id,
        error: timeout ? "Timeout" : error instanceof Error ? error.name : "Unknown",
      })
      return { diff: null, status: "failed", reason: timeout ? "timeout" : "error" }
    }
  }

  const draftAction = (
    adapter: AccessAdapter,
    item: AccessDiffItem,
    memberId: number | null,
  ): Omit<NewActionRow, "classification" | "classification_reasons" | "status"> => {
    const kind = intendedAction(item) as ActionKind
    return {
      member_id: memberId,
      platform_id: adapter.id,
      action: kind,
      role: (kind === "revoke" ? item.currentRole : item.desiredRole) ?? null,
      previous_role: kind === "update" ? item.currentRole ?? null : null,
      identifier: item.identifier.trim(),
      reason: clip(item.reason, 500),
    }
  }

  /** Recounts the results and closes the run when nothing is left to do. */
  const settleRun = async (runId: string, from: readonly RunStatus[]) => {
    const all = await store.listActions({ runId, limit: 1000 })
    const count = (status: ActionStatus) => all.filter((action) => action.status === status).length
    const unfinished = all.some((action) =>
      (UNFINISHED_ACTION_STATUSES as readonly string[]).includes(action.status),
    )
    return store.updateRun(runId, from, {
      succeeded_count: count("succeeded") + count("done"),
      failed_count: count("failed"),
      skipped_count: count("skipped"),
      ...(unfinished ? { status: "planned" } : { status: "finished", finished_at: iso() }),
    })
  }

  /** True for a run that has been executing for longer than any server function lives. */
  const isStuck = (run: Pick<RunRow, "status" | "started_at" | "updated_at">) => {
    if (run.status !== "executing") return false
    const since = Date.parse(run.started_at ?? run.updated_at)
    return Number.isFinite(since) && now().getTime() - since >= STUCK_RUN_AFTER_MS
  }

  const loadAction = async (actionId: string) => {
    const [action] = await store.listActions({ id: actionId, limit: 1 })
    if (!action) throw new ProvisioningRunError("Change not found.", 404, "not_found")
    return action
  }

  /** Whether the change gives `decider` a privileged role or privileged access. Removing or lowering their own access is not. */
  const isOwnPrivilegedChange = (action: ActionRow, decider: Decider) => {
    if (action.action === "revoke") return false
    const adapter = requireAdapter(action.platform_id)
    // Only what the change gives counts, so the previous role is left out.
    const privileged = privilegeReasons(adapter, {
      action: action.action,
      identifier: action.identifier,
      desiredRole: action.role ?? undefined,
    }).some((reason) => PRIVILEGE_REASONS.has(reason))
    if (!privileged) return false
    if (action.member_id !== null && action.member_id === decider.memberId) return true
    const [account] = action.identifier.split("|")
    const target = normalizeIdentifier(account)
    return decider.identifiers.some((identifier) => {
      const own = normalizeIdentifier(normalizeGitHubHandle(identifier ?? "") || identifier || "")
      return own !== "" && own === target
    })
  }

  const decideOne = async (
    actionId: string,
    decision: "approve" | "reject",
    decider: Decider,
    { settle }: { settle: boolean },
  ): Promise<{ action: ActionRow; plannedRunId: string | null }> => {
    const action = await loadAction(actionId)
    if (action.status !== "pending_approval") throw new ProvisioningRunError("This change is not waiting for approval.", 409, "not_pending")
    const run = await store.getRun(action.run_id)
    if (!run || (run.status !== "planned" && run.status !== "executing")) {
      throw new ProvisioningRunError("This run is closed.", 409, "run_closed")
    }
    if (decision === "approve" && isOwnPrivilegedChange(action, decider)) {
      throw new ProvisioningRunError("You cannot approve privileged access for yourself. Ask another manager.", 403, "self_approval")
    }
    const [updated] = await store.updateActions({ id: actionId }, ["pending_approval"], {
      status: decision === "approve" ? "approved" : "rejected",
      decided_by: decider.memberId,
      decided_at: iso(),
    })
    if (!updated) throw new ProvisioningRunError("This change is not waiting for approval.", 409, "not_pending")
    const plannedRunId = run.status === "planned" ? run.id : null
    if (settle && plannedRunId) await settleRun(plannedRunId, ["planned"])
    return { action: updated, plannedRunId }
  }

  const decideAction = async (actionId: string, decision: "approve" | "reject", decider: Decider) => {
    const { action } = await decideOne(actionId, decision, decider, { settle: true })
    return action
  }

  const decideActions = async (actionIds: readonly string[], decision: "approve" | "reject", decider: Decider) => {
    const decided: ActionRow[] = []
    const refused: { id: string; code: string }[] = []
    const plannedRunIds = new Set<string>()
    for (const actionId of new Set(actionIds)) {
      try {
        const result = await decideOne(actionId, decision, decider, { settle: false })
        decided.push(result.action)
        if (result.plannedRunId) plannedRunIds.add(result.plannedRunId)
      } catch (error) {
        if (!(error instanceof ProvisioningRunError)) throw error
        refused.push({ id: actionId, code: error.code })
      }
    }
    for (const runId of plannedRunIds) await settleRun(runId, ["planned"])
    return { decided, refused }
  }

  const writeOne = async (
    adapter: AccessAdapter,
    item: AccessDiffItem,
  ): Promise<{ status: ActionStatus; errorCode: string | null; manual?: boolean }> => {
    // A real timeout: the signal cancels the request itself.
    const signal = AbortSignal.timeout(writeTimeoutMs)
    let result: ProvisioningResult | undefined
    try {
      const ctx = { secrets, dryRun: false, signal, logger: deps.logger }
      ;[result] =
        item.action === "revoke"
          ? await adapter.revokeAccess([item], ctx)
          : await adapter.grantAccess([item], ctx)
    } catch (error) {
      return { status: "failed", errorCode: isAbortError(error, signal) ? "timeout" : "adapter_error" }
    }
    if (!result) return { status: "failed", errorCode: "no_result" }
    switch (result.outcome) {
      case "applied":
        return { status: "succeeded", errorCode: null }
      case "skipped":
        return { status: "skipped", errorCode: result.code ?? "skipped" }
      case "queued_manual":
        return { status: "open", errorCode: null, manual: true }
      default:
        return { status: "failed", errorCode: result.code ?? (signal.aborted ? "timeout" : "adapter_failed") }
    }
  }

  return {
    writeBlockFor: (platformId: string) => writeBlockFor(platformId, env()),
    /** The global switch only; each platform also needs the allowlist. */
    writesEnabled: () => env()[WRITES_ENABLED_ENV]?.trim().toLowerCase() === "true",
    /** True when `decider` would approve privileged access for themselves. */
    isOwnPrivilegedChange,
    isStuck,

    /** Reads the platforms and records the changes they need. Never writes to a platform. */
    async planRun(input: PlanRunInput): Promise<PlanRunResult> {
      const platformIds = [...new Set(input.platformIds)]
      if (platformIds.length === 0) throw new ProvisioningRunError("Choose a platform.", 400, "no_platform")
      const planAdapters = platformIds.map(requireAdapter)
      const memberFilter = input.memberIds ? new Set(input.memberIds) : null
      const removed = input.removedMembers ?? []
      const removedIds = new Set(removed.map((member) => member.id))

      const [loaded, queued, earlier] = await Promise.all([
        deps.loadMembers(),
        store.listActions({ statuses: UNFINISHED_ACTION_STATUSES, platformIds, limit: 1000 }),
        input.plannedSince && input.plannedSince.size > 0
          ? store.listActions({ memberIds: [...input.plannedSince.keys()], platformIds, newestFirst: true, limit: 1000 })
          : Promise.resolve([] as ActionRow[]),
      ])
      // A deleted member is matched by the identifiers they had; nobody else has their id.
      const members = [...loaded.filter((member) => !removedIds.has(member.id)), ...removed]
      const queuedKeys = new Set(queued.map(changeKey))
      const plannedKeys = new Set(
        earlier
          .filter((action) => {
            const since = action.member_id === null ? undefined : input.plannedSince?.get(action.member_id)
            return since !== undefined && Date.parse(action.created_at) >= Date.parse(since)
          })
          .map((action) => `${action.member_id}\0${changeKey(action)}`),
      )

      const platforms: PlatformPlan[] = []
      const drafts: { adapter: AccessAdapter; item: AccessDiffItem; row: ReturnType<typeof draftAction> }[] = []
      for (const adapter of planAdapters) {
        const planned = await diffPlatform(adapter, members, { removedIds, manualBaseline: input.manualBaseline })
        if (!planned.diff) {
          platforms.push({ platformId: adapter.id, status: planned.status, ...(planned.reason ? { reason: planned.reason } : {}), actionCount: 0, alreadyQueued: 0, unmatched: 0 })
          continue
        }
        const { diff } = planned
        // Current members come last, so an old identifier now used by someone else maps to them.
        const findMember = createMemberMatcher(adapter.id, [...(input.formerIdentities ?? []), ...members])
        let actionCount = 0
        let alreadyQueued = 0
        for (const item of [...diff.toGrant, ...diff.toUpdate, ...diff.toRevoke, ...diff.manualTasks]) {
          const member = findMember(item.identifier, item.memberId)
          if (memberFilter && (!member || !memberFilter.has(member.id))) continue
          const row = draftAction(adapter, item, member?.id ?? null)
          if (queuedKeys.has(changeKey(row)) || plannedKeys.has(`${row.member_id}\0${changeKey(row)}`)) {
            alreadyQueued += 1
            continue
          }
          queuedKeys.add(changeKey(row))
          drafts.push({ adapter, item, row })
          actionCount += 1
        }
        platforms.push({
          platformId: adapter.id,
          status: "planned",
          actionCount,
          alreadyQueued,
          unmatched: memberFilter
            ? diff.unmappedIdentities.filter((identity) => memberFilter.has(identity.memberId)).length
            : diff.unmappedIdentities.length,
        })
      }

      if (drafts.length === 0) return { run: null, actions: [], platforms }

      let changes = 0
      const rows: NewActionRow[] = drafts.map(({ adapter, item, row }) => {
        const { classification, reasons } = classifyChange(adapter, item, () => ++changes > maxActions)
        return { ...row, classification, classification_reasons: reasons, status: INITIAL_STATUS[classification] }
      })
      const count = (classification: ActionClassification) =>
        rows.filter((row) => row.classification === classification).length

      const run = await store.insertRun({
        trigger: input.trigger ?? "manual",
        started_by: input.startedBy,
        platform_ids: platforms.filter((p) => p.status === "planned").map((p) => p.platformId),
        action_count: rows.length,
        auto_count: count("auto"),
        approval_count: count("approval"),
        manual_count: count("manual"),
      })
      try {
        const actions = await store.insertActions(run.id, rows)
        return { run, actions, platforms }
      } catch (error) {
        // Nothing is deleted: the empty run is closed instead.
        await store.updateRun(run.id, ["planned"], { status: "cancelled", cancelled_at: iso(), cancelled_by: input.startedBy })
        if (error instanceof RunStoreError && error.code === "duplicate_action") {
          throw new ProvisioningRunError("Another plan queued the same change just now. Plan again.", 409, "duplicate_action")
        }
        throw error
      }
    },

    /**
     * Runs the run's approved changes (auto ones are approved from the start), one at a
     * time and never twice. Each change is claimed before it runs and its result is
     * recorded right after. Nothing is retried.
     */
    async executeRun(runId: string, { executedBy }: { executedBy: number | null }): Promise<ExecuteRunResult> {
      if (env()[WRITES_ENABLED_ENV]?.trim().toLowerCase() !== "true") {
        throw new ProvisioningRunError("Changes are switched off on this server.", 423, "writes_disabled")
      }
      const run = await store.getRun(runId)
      if (!run) throw new ProvisioningRunError("Run not found.", 404, "not_found")
      if (run.status === "executing") throw new ProvisioningRunError("This run is already running.", 409, "run_executing")
      if (run.status !== "planned") throw new ProvisioningRunError("This run is closed.", 409, "run_closed")
      // started_at is when the latest execution began; a stuck run is measured from it.
      const claimed = await store.updateRun(runId, ["planned"], { status: "executing", started_at: iso() })
      if (!claimed) throw new ProvisioningRunError("The run changed. Reload and try again.", 409, "run_changed")

      const result: ExecuteRunResult = { run: null, succeeded: 0, failed: 0, skipped: 0, blocked: [], stoppedBy: null }
      try {
        const approved = await store.listActions({ runId, statuses: ["approved"], limit: 1000 })
        const byPlatform = new Map<string, ActionRow[]>()
        for (const action of approved) {
          byPlatform.set(action.platform_id, [...(byPlatform.get(action.platform_id) ?? []), action])
        }
        let members: readonly OverviewMember[] | null = null

        platforms: for (const [platformId, actions] of byPlatform) {
          const block = writeBlockFor(platformId, env())
          if (block) {
            result.blocked.push({ platformId, reason: block })
            if (block === "writes_disabled") {
              result.stoppedBy = block
              break
            }
            continue
          }
          const adapter = requireAdapter(platformId)
          if (adapter.mode === "manual") {
            result.blocked.push({ platformId, reason: "manual_platform" })
            continue
          }

          // One fresh diff per platform: a change that is no longer needed is skipped.
          members ??= await deps.loadMembers()
          const fresh = await diffPlatform(adapter, members)
          if (!fresh.diff) {
            result.blocked.push({ platformId, reason: "diff_failed" })
            continue
          }
          const live = new Map<string, AccessDiffItem>()
          for (const item of [...fresh.diff.toGrant, ...fresh.diff.toUpdate, ...fresh.diff.toRevoke]) {
            live.set(changeKey({ platform_id: platformId, action: item.action, identifier: item.identifier }), item)
          }

          for (const action of actions) {
            // Both switches are read again before every single write.
            const stop = writeBlockFor(platformId, env())
            if (stop) {
              result.stoppedBy = stop
              break platforms
            }
            // Claim it: only a change that is still approved right now runs.
            const [mine] = await store.updateActions({ id: action.id }, ["approved"], {
              status: "executing",
              executed_by: executedBy,
            })
            if (!mine) continue

            const item = live.get(changeKey(action))
            const role = item ? (item.action === "revoke" ? item.currentRole : item.desiredRole) ?? null : null
            const outcome =
              !item || (role ?? "").toLowerCase() !== (action.role ?? "").toLowerCase()
                ? { status: "skipped" as const, errorCode: "no_longer_needed" }
                : await writeOne(adapter, item)

            await store.updateActions({ id: action.id }, ["executing"], {
              status: outcome.status,
              error_code: outcome.errorCode,
              executed_at: iso(),
              ...("manual" in outcome && outcome.manual
                ? { classification: "manual", classification_reasons: [...action.classification_reasons, "manual_result"] }
                : {}),
            })
            if (outcome.status === "succeeded") result.succeeded += 1
            else if (outcome.status === "failed") result.failed += 1
            else if (outcome.status === "skipped") result.skipped += 1
          }
        }
      } finally {
        result.run = await settleRun(runId, ["executing"])
      }
      return result
    },

    /**
     * Closes a run: every change not yet made is cancelled. A running run can be
     * cancelled only once it is stuck (see STUCK_RUN_AFTER_MS); a change it was making
     * becomes `failed` with `interrupted`, because nobody knows whether it happened.
     */
    async cancelRun(runId: string, { cancelledBy }: { cancelledBy: number | null }): Promise<CancelRunResult> {
      const run = await store.getRun(runId)
      if (!run) throw new ProvisioningRunError("Run not found.", 404, "not_found")
      const stuck = isStuck(run)
      if (run.status === "executing" && !stuck) {
        throw new ProvisioningRunError("This run is running. It can be cancelled if it is still running after 15 minutes.", 409, "run_executing")
      }
      if (run.status !== "planned" && !stuck) throw new ProvisioningRunError("This run is closed.", 409, "run_closed")
      const cancelled = await store.updateRun(runId, [run.status], { status: "cancelled", cancelled_at: iso(), cancelled_by: cancelledBy })
      if (!cancelled) throw new ProvisioningRunError("The run changed. Reload and try again.", 409, "run_changed")
      const actions = await store.updateActions({ runId }, ["pending_approval", "approved", "open"], { status: "cancelled" })
      const interrupted = stuck
        ? await store.updateActions({ runId }, ["executing"], { status: "failed", error_code: "interrupted", executed_at: iso() })
        : []
      if (interrupted.length > 0) {
        const recount = await store.listActions({ runId, limit: 1000 })
        await store.updateRun(runId, ["cancelled"], { failed_count: recount.filter((action) => action.status === "failed").length })
      }
      return { run: cancelled, cancelledActions: actions.length, interruptedActions: interrupted.length }
    },

    decideAction,
    decideActions,

    /**
     * The member changed after these actions were planned, so they no longer describe
     * what the member needs. Per member, every action planned before `changedAt` that has
     * not run (waiting, approved or an open manual task) is cancelled with error_code
     * `superseded`. A running action is left alone.
     */
    async supersedeMemberActions(changedAt: ReadonlyMap<number, string>): Promise<SupersedeResult> {
      if (changedAt.size === 0) return { cancelled: [], runIds: [] }
      const waiting = ["pending_approval", "approved", "open"] as const
      const candidates = await store.listActions({ memberIds: [...changedAt.keys()], statuses: waiting, limit: 1000 })
      const cancelled: ActionRow[] = []
      for (const action of candidates) {
        const since = action.member_id === null ? undefined : changedAt.get(action.member_id)
        if (since === undefined || Date.parse(action.created_at) >= Date.parse(since)) continue
        const [updated] = await store.updateActions({ id: action.id }, waiting, { status: "cancelled", error_code: "superseded" })
        if (updated) cancelled.push(updated)
      }
      const runIds = [...new Set(cancelled.map((action) => action.run_id))]
      // A run left with nothing to do is closed.
      for (const runId of runIds) await settleRun(runId, ["planned"])
      return { cancelled, runIds }
    },

    /**
     * "Approve all for this member": approves only the member's removals that wait for
     * approval, one by one through decideOne, so every check still applies.
     */
    async approveMemberRevokes(memberId: number, decider: Decider) {
      const waiting = await store.listActions({ memberIds: [memberId], statuses: ["pending_approval"], limit: 200 })
      const { decided, refused } = await decideActions(
        waiting.filter((row) => row.action === "revoke").map((row) => row.id),
        "approve",
        decider,
      )
      return { approved: decided, refused }
    },

    /** A person made a manual change on the platform. */
    async completeManualAction(actionId: string, { memberId }: { memberId: number }) {
      const action = await loadAction(actionId)
      if (action.status !== "open") throw new ProvisioningRunError("This task is not open.", 409, "not_open")
      const [updated] = await store.updateActions({ id: actionId }, ["open"], {
        status: "done",
        decided_by: memberId,
        decided_at: iso(),
      })
      if (!updated) throw new ProvisioningRunError("This task is not open.", 409, "not_open")
      await settleRun(action.run_id, ["planned"])
      return updated
    },

    listActions: (
      statuses: readonly ActionStatus[],
      options: Pick<ActionFilter, "errorCode" | "newestFirst" | "limit" | "memberIds"> = {},
    ) => store.listActions({ statuses, limit: 200, ...options }),
    listRuns: (limit = 20) => store.listRuns(limit),
  }
}

export type ProvisioningOrchestrator = ReturnType<typeof createProvisioningOrchestrator>
