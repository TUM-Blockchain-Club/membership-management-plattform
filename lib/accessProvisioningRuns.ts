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
export type WriteBlock = 'writes_disabled' | 'platform_not_allowed'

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
  decided_at: string | null
  executed_at: string | null
  error_code: string | null
  created_at: string
  /** Set when the viewer may not approve this change (their own privileged access). */
  approvalBlocked?: 'self_approval' | null
}

export interface ProvisioningRun {
  id: string
  trigger: 'manual' | 'joiner' | 'lifecycle'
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
  writeStatus: Record<string, WriteBlock | null>
}

export interface CancelResponse {
  run: ProvisioningRun
  cancelledActions: number
  interruptedActions: number
}

export interface ExecuteResponse {
  run: ProvisioningRun | null
  succeeded: number
  failed: number
  skipped: number
  blocked: { platformId: string; reason: string }[]
  stoppedBy: WriteBlock | null
}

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
  approved: 'Ready to run',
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

export const WRITE_BLOCK_MESSAGES: Record<WriteBlock, string> = {
  writes_disabled:
    'Changes are switched off on this server (ACCESS_PROVISIONING_WRITES_ENABLED is not "true"). Plans are still recorded.',
  platform_not_allowed:
    'This platform is not in ACCESS_PROVISIONING_WRITE_PLATFORMS, so its changes cannot run on this server.',
}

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
