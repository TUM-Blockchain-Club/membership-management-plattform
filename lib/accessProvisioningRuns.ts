// Shared by the Changes UI and the run API. Keep this free of server code.

export type ActionClassification = 'auto' | 'approval' | 'manual'
export type ActionStatus =
  | 'pending_approval'
  | 'approved'
  | 'rejected'
  | 'executing'
  | 'succeeded'
  | 'failed'
  | 'skipped'
  | 'open'
  | 'done'
  | 'cancelled'
export type RunStatus = 'planned' | 'executing' | 'finished' | 'cancelled'

export interface PlannedAction {
  id: string
  run_id: string
  member_id: number | null
  platform_id: string
  action: 'grant' | 'revoke' | 'update'
  role: string | null
  previous_role: string | null
  identifier: string
  classification: ActionClassification
  classification_reasons: string[]
  status: ActionStatus
  reason: string | null
  decided_by?: number | null
  decided_at: string | null
  executed_by?: number | null
  executed_at: string | null
  error_code: string | null
  created_at: string
  /** Set when the viewer may not approve this change (their own privileged access). */
  approvalBlocked?: 'self_approval' | null
}

export interface ProvisioningRun {
  id: string
  trigger: 'manual' | 'joiner' | 'lifecycle'
  started_by: number | null
  platform_ids: string[]
  status: RunStatus
  action_count: number
  auto_count: number
  approval_count: number
  manual_count: number
  succeeded_count: number
  failed_count: number
  skipped_count: number
  created_at: string
  started_at: string | null
  finished_at: string | null
  cancelled_at: string | null
  /** Executing for more than 15 minutes: it has stopped and may be cancelled. */
  stuck?: boolean
}

export interface PlatformPlan {
  platformId: string
  status: 'planned' | 'not_connected' | 'failed'
  reason?: 'timeout' | 'error'
  actionCount: number
  alreadyQueued: number
  unmatched: number
}

export interface PlanResponse {
  run: ProvisioningRun | null
  actions: PlannedAction[]
  platforms: PlatformPlan[]
}

/** Pending member changes (the lifecycle queue). */
export interface LifecycleSummary {
  pending: number
  /** Settled and processed by the next "Process now" or cron cycle. */
  ready: number
  /** Changed in the last few minutes; processed once they settle. */
  waiting: number
}

export interface ProcessResponse {
  run: ProvisioningRun | null
  actionCount: number
  superseded: number
  events: { processed: number; requeued: number }
  execution: Pick<ExecuteResponse, 'succeeded' | 'failed' | 'skipped'> | null
  notExecuted: string | null
  waiting: number
}

export interface ApproveMemberResponse {
  approved: number
  refused: { id: string; code: string }[]
}

export interface BatchDecideResponse {
  decidedIds: string[]
  refused: { id: string; code: string }[]
}

/** Keep equal to LIFECYCLE_SETTLE_MS in lib/server/access-provisioning/lifecycle.ts (a test checks). */
export const LIFECYCLE_SETTLE_MINUTES = 2

export const RUN_TRIGGER_LABELS: Record<ProvisioningRun['trigger'], string> = {
  manual: 'Plan changes',
  joiner: 'New joiner',
  lifecycle: 'Member change',
}

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`

/** One sentence about what "Process now" did. */
export function describeProcessResult(result: ProcessResponse): string {
  const parts: string[] = []
  if (!result.run) {
    parts.push(result.events.processed > 0 ? 'No platform changes needed.' : 'Nothing to process yet.')
  } else {
    parts.push(`Planned ${plural(result.actionCount, 'change', 'changes')}; ${result.actionCount === 1 ? 'it waits' : 'they wait'} for approval.`)
    if (result.superseded > 0) parts.push(`${plural(result.superseded, 'older change was', 'older changes were')} replaced.`)
    if (result.execution) {
      parts.push(`${result.execution.succeeded} done, ${result.execution.failed} failed, ${result.execution.skipped} skipped.`)
    }
  }
  if (result.events.requeued > 0) parts.push(`${plural(result.events.requeued, 'member change stays', 'member changes stay')} queued for the next cycle.`)
  if (result.waiting > 0) parts.push(`${plural(result.waiting, 'change is', 'changes are')} still settling.`)
  return parts.join(' ')
}

/** One sentence about what a batch approval or rejection did. */
export function describeBatchDecisionResult(
  decision: 'approve' | 'reject',
  requested: number,
  result: BatchDecideResponse,
): { ok: boolean; message: string } {
  const decided = result.decidedIds.length
  const verb = decision === 'approve' ? 'approved' : 'rejected'
  if (decided === 0) {
    return { ok: false, message: `None of the selected changes could be ${verb}.` }
  }
  if (result.refused.length === 0 && decided === requested) {
    return { ok: true, message: `${plural(decided, 'change', 'changes')} ${verb}.` }
  }
  const otherCount = Math.max(result.refused.length, requested - decided)
  return {
    ok: true,
    message: `${decided} of ${requested} ${requested === 1 ? 'change' : 'changes'} ${verb}; ${plural(otherCount, 'other could', 'others could')} not be ${verb}.`,
  }
}

export interface CancelResponse {
  run: ProvisioningRun
  cancelledActions: number
  interruptedActions: number
}

export interface ExecutedChange {
  id: string
  platformId: string
  identifier: string
  status: ActionStatus
  errorCode: string | null
}

export interface ExecuteResponse {
  run: ProvisioningRun | null
  succeeded: number
  failed: number
  skipped: number
  changes?: ExecutedChange[]
  blocked: { platformId: string; reason: string }[]
}

/** Why a change failed or was skipped, from its short error code. Never platform text. */
export const ERROR_LABELS: Record<string, string> = {
  absent: 'already without access',
  protected: 'protected account, change it by hand',
  protected_list_missing: 'protected-account list missing',
  no_longer_needed: 'no longer needed',
  timeout: 'the platform took too long',
  interrupted: 'interrupted, check by hand',
  platform_rejected: 'the platform rejected the request',
  platform_denied: 'the platform refused our credentials',
  platform_not_found: 'account not found on the platform',
  platform_error: 'the platform had an error',
  rate_limited: 'rate limited, try again later',
  shared_collection: 'the collection holds other passwords too',
  access_all: 'they can open every collection; change their Vaultwarden role first',
  adapter_error: 'the request failed',
  adapter_failed: 'the request failed',
  no_result: 'no answer from the platform',
  superseded: 'replaced by a newer plan',
  skipped: 'skipped',
}

export const describeErrorCode = (code: string | null | undefined) =>
  code ? (ERROR_LABELS[code] ?? code.replaceAll('_', ' ')) : null

const BLOCKED_LABELS: Record<string, string> = {
  diff_failed: 'could not be read, nothing ran',
  manual_platform: 'is changed by hand',
}

/**
 * What running changes did, short enough for a toast. Failures name the platform and
 * the most common reason, so a refused change is never silent.
 */
export function describeExecuteResult(
  results: readonly ExecuteResponse[],
  platformName: (id: string) => string,
): { ok: boolean; message: string; detail?: string } {
  const succeeded = results.reduce((sum, result) => sum + result.succeeded, 0)
  const failed = results.reduce((sum, result) => sum + result.failed, 0)
  const skipped = results.reduce((sum, result) => sum + result.skipped, 0)
  const blocked = results.flatMap((result) => result.blocked)
  const counts = [
    `${succeeded} done`,
    ...(failed > 0 ? [`${failed} failed`] : []),
    ...(skipped > 0 ? [`${skipped} skipped`] : []),
  ].join(', ')
  if (failed === 0 && blocked.length === 0) return { ok: true, message: `${counts}.` }

  const problems: string[] = []
  const byPlatform = new Map<string, Map<string, number>>()
  for (const change of results.flatMap((result) => result.changes ?? [])) {
    if (change.status !== 'failed') continue
    const reasons = byPlatform.get(change.platformId) ?? new Map<string, number>()
    const reason = describeErrorCode(change.errorCode) ?? 'failed'
    reasons.set(reason, (reasons.get(reason) ?? 0) + 1)
    byPlatform.set(change.platformId, reasons)
  }
  for (const [platformId, reasons] of byPlatform) {
    const [top] = [...reasons].sort((a, b) => b[1] - a[1])
    problems.push(`${platformName(platformId)}: ${top[0]}`)
  }
  for (const { platformId, reason } of blocked) {
    problems.push(`${platformName(platformId)} ${BLOCKED_LABELS[reason] ?? reason}`)
  }
  return { ok: false, message: `${counts}.`, detail: problems.join(' · ') }
}

// `auto` only appears on changes planned before every change needed approval.
export const CLASSIFICATION_LABELS: Record<ActionClassification, string> = {
  auto: 'Safe',
  approval: 'Needs approval',
  manual: 'Manual',
}

export const ACTION_LABELS: Record<PlannedAction['action'], string> = {
  grant: 'Give access',
  revoke: 'Remove access',
  update: 'Change role',
}

export const STATUS_LABELS: Record<ActionStatus, string> = {
  pending_approval: 'Waiting for approval',
  approved: 'Approved',
  rejected: 'Rejected',
  executing: 'Running',
  succeeded: 'Done',
  failed: 'Failed',
  skipped: 'Skipped',
  open: 'Manual task',
  done: 'Done by hand',
  cancelled: 'Cancelled',
}

export const RUN_STATUS_LABELS: Record<RunStatus, string> = {
  planned: 'Planned',
  executing: 'Running',
  finished: 'Finished',
  cancelled: 'Cancelled',
}

/** Why a change needs approval or a person, in plain words. */
export const REASON_LABELS: Record<string, string> = {
  revoke: 'removes access',
  privileged_role: 'privileged role',
  privileged_access: 'privileged access',
  unknown_role: 'role not in the catalog',
  adapter_requires_approval: 'platform asks for approval',
  member_editable_identifier: 'members can edit this identifier',
  over_run_limit: 'more than 20 changes in this run',
  manual_platform: 'no automation for this platform',
  manual_task: 'the platform needs a person',
  manual_result: 'the platform asked for a person',
}

/** A change that was running when its run stopped. Nobody knows whether the platform made it. */
export const INTERRUPTED_MESSAGE = 'Interrupted while running: check this change on the platform by hand.'

/** Where a person makes a manual change. */
export const MANUAL_INSTRUCTIONS: Record<string, string> = {
  'google-workspace': 'Google Admin console → Directory → Groups → the group → Members.',
  github: 'GitHub → the organization → People. Owners are always changed by hand.',
  supabase: 'Supabase dashboard → Organization settings → Team.',
  notion: 'Notion → Settings → Members, then the teamspace’s member list.',
  vaultwarden: 'Vaultwarden web vault → the organization → Members.',
  vercel: 'Vaultwarden web vault → the organization → Collections → the Vercel collection → Access.',
  tally: 'Tally → Settings → Members.',
  mailgun: 'Mailgun → Account settings → Users.',
  plausible: 'Plausible → Site settings → People.',
  ghost: 'Ghost admin → Settings → Staff.',
  whatsapp: 'The WhatsApp community → the group → Group info → Participants.',
  pitch: 'Pitch → Workspace settings → Members.',
}

export const RUN_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export async function sendRunRequest<T>(url: string, init?: { method?: 'POST'; body?: unknown }): Promise<T> {
  const response = await fetch(url, {
    method: init?.method ?? 'GET',
    cache: 'no-store',
    // Plans read every platform once, so allow longer than the server's own limits.
    signal: AbortSignal.timeout(90_000),
    ...(init?.method === 'POST'
      ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(init.body ?? {}) }
      : {}),
  })
  const payload = await response.json().catch(() => null)
  if (!response.ok || !payload) throw new Error(payload?.error || 'The request failed.')
  return payload as T
}
