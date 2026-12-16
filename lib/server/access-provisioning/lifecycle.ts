// Step 5: lifecycle automation. A trigger on members_main queues every change that
// can change a member's platform access (supabase/access_provisioning_lifecycle.sql).
// `processLifecycleQueue` turns the settled changes into ONE run, and
// `reconcileMembers` is the single entry point that plans for given members and runs
// the safe changes when the kill switches allow it. Neither ever calls an adapter's
// grantAccess or revokeAccess itself: only the orchestrator does.

import type { MemberEventRow, MemberEventStore } from "./lifecycleStore"
import {
  ProvisioningRunError,
  type ExecuteRunResult,
  type PlatformPlan,
  type ProvisioningOrchestrator,
} from "./orchestrator"
import type { OverviewMember } from "./overview"
import type { RunRow, RunTrigger } from "./runStore"
import type { AdapterLogger } from "./types"

/**
 * A change is processed once it has been quiet this long: quick edits merge into one
 * run, and a Google account created just before has time to propagate.
 */
export const LIFECYCLE_SETTLE_MS = 2 * 60_000
/** A processor that died holding a claim loses it after this long. */
export const LIFECYCLE_CLAIM_EXPIRES_MS = 15 * 60_000
export const LIFECYCLE_BATCH_SIZE = 200
/**
 * When a platform cannot be read, the member's change stays queued and is planned
 * again next cycle, for up to this long after the change.
 */
export const LIFECYCLE_RETRY_WINDOW_MS = 24 * 60 * 60_000

export interface ReconcileOptions {
  trigger: RunTrigger
  /** members_main.id of the person who started it; null for the cron. */
  startedBy: number | null
}

export interface ReconcileResult {
  run: RunRow | null
  actionCount: number
  platforms: PlatformPlan[]
  /** Earlier waiting actions of these members cancelled as `superseded`. */
  superseded: number
  events: { processed: number; requeued: number }
  execution: ExecuteRunResult | null
  /** Why no change ran: nothing was safe to run, the kill switch, or an execution error code. */
  notExecuted: string | null
}

export interface ProcessQueueResult extends ReconcileResult {
  /** Changes still settling, left for a later cycle. */
  waiting: number
}

export interface ReconcilerDeps {
  orchestrator: ProvisioningOrchestrator
  events: MemberEventStore
  loadMembers(): Promise<readonly OverviewMember[]>
  /** Every platform a lifecycle run plans. */
  platformIds: readonly string[]
  now?: () => Date
  logger?: Pick<AdapterLogger, "error">
}

const IDENTIFIERS = [
  ["TBC Email", "snapshot_tbc_email"],
  ["University Email", "snapshot_university_email"],
  ["GitHub", "snapshot_github"],
] as const

/**
 * The identifiers a member had before their pending change, for each one that changed.
 * Kept even when it was empty: an identifier set for the first time had no old account.
 */
function formerIdentifiers(event: MemberEventRow): Partial<Pick<OverviewMember, (typeof IDENTIFIERS)[number][0]>> {
  if (event.kind !== "update") return {}
  return Object.fromEntries(
    IDENTIFIERS.filter(([column]) => event.changed_columns.includes(column)).map(([column, field]) => [column, event[field]]),
  )
}

/**
 * The member under the identifiers they had before an update, so their old accounts
 * are planned for removal. Null when no identifier changed or none had a value.
 */
export function formerIdentity(event: MemberEventRow): OverviewMember | null {
  const former = formerIdentifiers(event)
  if (!Object.values(former).some((value) => value?.trim())) return null
  return {
    id: event.member_id,
    Name: null,
    Status: null,
    Role: null,
    Department: null,
    "TBC Email": former["TBC Email"] ?? null,
    "University Email": former["University Email"] ?? null,
    GitHub: former.GitHub ?? null,
  }
}

/** A deleted member, rebuilt from the identifiers the trigger kept. */
export function snapshotMember(event: MemberEventRow): OverviewMember {
  return {
    id: event.member_id,
    Name: null,
    Status: null,
    Role: null,
    Department: null,
    "TBC Email": event.snapshot_tbc_email,
    "University Email": event.snapshot_university_email,
    GitHub: event.snapshot_github,
  }
}

/**
 * The member as they were before their first queued change, for manual platforms,
 * which cannot read who has access. A new member had no access; a deleted one had
 * the Status, Role and Department of the deleted row; a changed identifier had its
 * old value.
 */
export function baselineMember(event: MemberEventRow, current: OverviewMember | undefined): OverviewMember | null {
  if (event.kind === "delete") {
    return { ...snapshotMember(event), Status: event.old_status, Role: event.old_role, Department: event.old_department }
  }
  if (!current) return null
  if (event.kind === "insert") return { ...current, Status: null, Role: null, Department: null }
  return {
    ...current,
    ...formerIdentifiers(event),
    Status: event.old_status,
    Role: event.old_role,
    Department: event.old_department,
  }
}

const EMPTY: Omit<ReconcileResult, "notExecuted"> = {
  run: null,
  actionCount: 0,
  platforms: [],
  superseded: 0,
  events: { processed: 0, requeued: 0 },
  execution: null,
}

export function createAccessReconciler(deps: ReconcilerDeps) {
  const { orchestrator, events } = deps
  const now = deps.now ?? (() => new Date())
  const iso = (offsetMs = 0) => new Date(now().getTime() - offsetMs).toISOString()

  /**
   * Plans every platform for these members only, and runs the safe changes if the
   * kill switches allow. Their queued changes are claimed and recorded with the run,
   * so the queue does not plan them again.
   */
  async function reconcileMembers(memberIds: readonly number[], { trigger, startedBy }: ReconcileOptions): Promise<ReconcileResult> {
    const ids = [...new Set(memberIds)].filter((id) => Number.isSafeInteger(id) && id > 0)
    if (ids.length === 0) return { ...EMPTY, notExecuted: "nothing_to_run" }

    const claimed = await events.claim(ids, iso(), iso(LIFECYCLE_CLAIM_EXPIRES_MS))
    let plan: Awaited<ReturnType<ProvisioningOrchestrator["planRun"]>>
    let superseded: Awaited<ReturnType<ProvisioningOrchestrator["supersedeMemberActions"]>>
    try {
      const members = await deps.loadMembers()
      const byId = new Map(members.map((member) => [member.id, member]))
      // Per member: the latest queued change. Anything planned before it is stale.
      const changedAt = new Map(claimed.map((event) => [event.member_id, event.changed_at]))
      const removedMembers = claimed
        .filter((event) => event.kind === "delete" && !byId.has(event.member_id))
        .map(snapshotMember)
      const manualBaseline = claimed
        .map((event) => baselineMember(event, byId.get(event.member_id)))
        .filter((member): member is OverviewMember => member !== null)
      // Old identifiers of members still here: their old accounts are removed.
      const formerIdentities = claimed
        .filter((event) => byId.has(event.member_id))
        .map(formerIdentity)
        .filter((member): member is OverviewMember => member !== null)

      superseded = await orchestrator.supersedeMemberActions(changedAt)
      plan = await orchestrator.planRun({
        platformIds: deps.platformIds,
        memberIds: ids,
        trigger,
        startedBy,
        removedMembers,
        manualBaseline,
        formerIdentities,
        plannedSince: changedAt,
      })
    } catch (error) {
      await events.release(claimed.map((event) => event.id)).catch(() => {})
      throw error
    }

    const run = plan.run
    if (run && superseded.runIds.length > 0) await events.markSuperseded(superseded.runIds, ids, run.id)

    // Record the events. A platform that could not be read keeps them queued, so the
    // next cycle plans that platform; what this run planned is not planned twice.
    const unreadable = plan.platforms.some((platform) => platform.status === "failed")
    const giveBack: string[] = []
    let processed = 0
    for (const event of claimed) {
      const recent = now().getTime() - Date.parse(event.changed_at) < LIFECYCLE_RETRY_WINDOW_MS
      if (unreadable && recent) {
        giveBack.push(event.id)
      } else if (await events.finish(event, run?.id ?? event.run_id, iso())) {
        processed += 1
      } else {
        // A newer change was merged in while this one was planned: plan it next cycle.
        giveBack.push(event.id)
      }
    }
    await events.release(giveBack, run?.id ?? null)

    let execution: ExecuteRunResult | null = null
    let notExecuted: string | null = null
    if (!run || run.auto_count === 0) {
      notExecuted = "nothing_to_run"
    } else if (!orchestrator.writesEnabled()) {
      // The run stays planned and visible in the Changes tab.
      notExecuted = "writes_disabled"
    } else {
      try {
        execution = await orchestrator.executeRun(run.id, { executedBy: startedBy })
      } catch (error) {
        notExecuted = error instanceof ProvisioningRunError ? error.code : "execute_failed"
        // Only the code: an error message could carry platform response text.
        deps.logger?.error("Lifecycle run could not execute", { runId: run.id, code: notExecuted })
      }
    }

    return {
      run: execution?.run ?? run,
      actionCount: plan.actions.length,
      platforms: plan.platforms,
      superseded: superseded.cancelled.length,
      events: { processed, requeued: giveBack.length },
      execution,
      notExecuted,
    }
  }

  /** Processes every queued change that has settled, as ONE run. */
  async function processLifecycleQueue({ startedBy = null }: { startedBy?: number | null } = {}): Promise<ProcessQueueResult> {
    const pending = await events.listPending(LIFECYCLE_BATCH_SIZE)
    const settled = now().getTime() - LIFECYCLE_SETTLE_MS
    const claimExpired = now().getTime() - LIFECYCLE_CLAIM_EXPIRES_MS
    const ready = pending.filter(
      (event) =>
        Date.parse(event.changed_at) <= settled &&
        (event.claimed_at === null || Date.parse(event.claimed_at) < claimExpired),
    )
    const waiting = pending.length - ready.length
    if (ready.length === 0) return { ...EMPTY, notExecuted: "nothing_to_run", waiting }
    const result = await reconcileMembers(
      ready.map((event) => event.member_id),
      { trigger: "lifecycle", startedBy },
    )
    return { ...result, waiting }
  }

  /** Counts for the "Process now" button. */
  async function queueSummary() {
    const pending = await events.listPending(LIFECYCLE_BATCH_SIZE)
    const settled = now().getTime() - LIFECYCLE_SETTLE_MS
    const ready = pending.filter((event) => Date.parse(event.changed_at) <= settled).length
    return { pending: pending.length, ready, waiting: pending.length - ready }
  }

  return { reconcileMembers, processLifecycleQueue, queueSummary }
}

export type AccessReconciler = ReturnType<typeof createAccessReconciler>
