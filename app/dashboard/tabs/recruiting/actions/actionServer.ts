import 'server-only'

// Server side of pipeline actions (E6): runs `recruiting_transition` for the signed-in member,
// sends the queued email right away (`dispatchMessage`), renders previews for the approval
// pop-up and loads the action bar context. Used by the /actions, /actions/preview and /bulk
// routes. Service role only; callers check the `access` capability first.
import type { RecruitingTemplateKey } from '@/lib/recruiting/constants'
import { RECRUITING_ADMIN_SCOPE } from '@/lib/recruiting/permissions'
import { RECRUITING_ACTION_DEFINITIONS, type RecruitingAction } from '@/lib/recruiting/pipeline'
import { findMissingVariables, renderEmail } from '@/lib/recruiting/templates'
import type { RecruitingActionResponse, RecruitingMailDeliveryStatus, RecruitingMemberSummary } from '@/lib/recruiting/types'
import type { RecruitingAccess } from '@/lib/server/recruiting/access'
import { RecruitingDbError, RecruitingSetupError, togglePotential, transitionApplication, type RecruitingDbClient } from '@/lib/server/recruiting/db'
import { getMailDeliveryStatus } from '@/lib/server/recruiting/mail/config'
import { dispatchMessage } from '@/lib/server/recruiting/mail/dispatch'
import { getMessageState } from '@/lib/server/recruiting/mail/store'
import { ACTION_ERROR_MESSAGES, buildTransitionEmailVariables, type RecruitingActionPayload } from './actionModel'
import type { RecruitingActionContextResponse, RecruitingEmailPreview, RecruitingMessageDispatch } from './actionTypes'

const MISSING_CODES = new Set(['PGRST202', 'PGRST205', '42P01', '42883'])

function fail(error: { code?: string; message?: string }, what: string): never {
  if (MISSING_CODES.has(error.code ?? '')) throw new RecruitingSetupError(`${what}: apply supabase/recruiting.sql (${error.code})`)
  throw new RecruitingDbError(`${what} failed: ${error.message ?? 'unknown error'}`, error.code)
}

export type ActionFailure = { ok: false; status: number; error: string; message: string; field?: string }

/** HTTP status for a transition error. `missing_booking_link` is 409 here: the request is fine, the actor's profile is not. */
export function actionErrorStatus(error: string): number {
  switch (error) {
    case 'forbidden': return 403
    case 'not_found': return 404
    case 'conflict':
    case 'invalid_transition':
    case 'missing_booking_link': return 409
    default: return 400
  }
}

export function actionFailure(error: string, field?: string, message?: string): ActionFailure {
  return {
    ok: false,
    status: actionErrorStatus(error),
    error,
    message: message ?? ACTION_ERROR_MESSAGES[error] ?? 'The action could not be completed.',
    ...(field ? { field } : {}),
  }
}

/** Unexpected errors: 503 when recruiting is not set up, else 500 (logged). */
export function serverFailure(error: unknown, what: string): ActionFailure {
  if (error instanceof RecruitingSetupError) return { ok: false, status: 503, error: 'setup_required', message: error.message }
  console.error(`[recruiting] ${what}`, error instanceof Error ? error.message : error)
  return { ok: false, status: 500, error: 'server_error', message: 'Something went wrong. Try again.' }
}

const pictureUrl = (value: unknown) => (typeof value === 'string' && /^https:\/\//.test(value) ? value : null)

type MemberRow = { id: number; Name: string | null; Department: string | null; Picture?: string | null; Role?: string | null }

const toSummary = (row: MemberRow): RecruitingMemberSummary => ({
  id: row.id,
  name: row.Name?.trim() || 'Member',
  department: row.Department ?? null,
  picture_url: pictureUrl(row.Picture),
})

/** Members with recruiting access: Board Members plus the delegated `recruiting` scope. */
export async function loadInterviewers(db: RecruitingDbClient): Promise<RecruitingMemberSummary[]> {
  const [board, scope] = await Promise.all([
    db.from('members_main').select('id, Name, Department, Picture, Role').eq('Role', 'Board Member'),
    db.from('admin_assignments').select('member_id').eq('scope', RECRUITING_ADMIN_SCOPE),
  ])
  if (board.error) fail(board.error, 'loadInterviewers')
  if (scope.error) fail(scope.error, 'loadInterviewers scope')
  const rows = new Map<number, MemberRow>()
  for (const row of (board.data ?? []) as MemberRow[]) rows.set(row.id, row)
  const delegateIds = ((scope.data ?? []) as { member_id: number }[]).map((row) => row.member_id).filter((id) => !rows.has(id))
  if (delegateIds.length) {
    const delegates = await db.from('members_main').select('id, Name, Department, Picture, Role').in('id', delegateIds)
    if (delegates.error) fail(delegates.error, 'loadInterviewers delegates')
    for (const row of (delegates.data ?? []) as MemberRow[]) rows.set(row.id, row)
  }
  return [...rows.values()].map(toSummary).sort((a, b) => a.name.localeCompare(b.name))
}

async function loadMemberSummaries(db: RecruitingDbClient, ids: number[]): Promise<Record<number, RecruitingMemberSummary>> {
  const unique = [...new Set(ids)]
  if (!unique.length) return {}
  const { data, error } = await db.from('members_main').select('id, Name, Department, Picture').in('id', unique)
  if (error) fail(error, 'loadMemberSummaries')
  return Object.fromEntries(((data ?? []) as MemberRow[]).map((row) => [row.id, toSummary(row)]))
}

type ApplicationForAction = {
  id: string
  cycle_id: string
  full_name: string
  email: string
  owner_member_id: number | null
  co_interviewer_member_ids: number[] | null
}

async function loadApplication(db: RecruitingDbClient, applicationId: string): Promise<ApplicationForAction | null> {
  const { data, error } = await db.from('recruiting_applications')
    .select('id, cycle_id, full_name, email, owner_member_id, co_interviewer_member_ids').eq('id', applicationId).maybeSingle()
  if (error) fail(error, 'loadApplication')
  return data as ApplicationForAction | null
}

async function loadCycle(db: RecruitingDbClient, cycleId: string) {
  const { data, error } = await db.from('recruiting_cycles').select('id, name, automation_enabled').eq('id', cycleId).maybeSingle()
  if (error) fail(error, 'loadCycle')
  return data as { id: string; name: string; automation_enabled: boolean } | null
}

/** Context for the action bar: viewer, cycle automation and who can be a co-interviewer. */
export async function loadActionContext(access: RecruitingAccess, applicationId: string): Promise<RecruitingActionContextResponse | null> {
  const application = await loadApplication(access.db, applicationId)
  if (!application) return null
  const [cycle, interviewers] = await Promise.all([loadCycle(access.db, application.cycle_id), loadInterviewers(access.db)])
  if (!cycle) return null
  const known = new Set(interviewers.map((member) => member.id))
  const extraIds = [application.owner_member_id, ...(application.co_interviewer_member_ids ?? [])]
    .filter((id): id is number => typeof id === 'number' && !known.has(id))
  const extra = await loadMemberSummaries(access.db, extraIds)
  return {
    ok: true,
    viewer: { member_id: access.member.id, capabilities: access.capabilities, booking_url: access.bookingUrl },
    cycle: { id: cycle.id, name: cycle.name, automation_enabled: cycle.automation_enabled },
    mail_delivery: getMailDeliveryStatus(),
    interviewers,
    members: { ...Object.fromEntries(interviewers.map((member) => [member.id, member])), ...extra },
  }
}

/** Co-interviewer ids that are not members with recruiting access. */
export async function findIneligibleCoInterviewers(db: RecruitingDbClient, ids: number[]): Promise<number[]> {
  if (!ids.length) return []
  const eligible = new Set((await loadInterviewers(db)).map((member) => member.id))
  return ids.filter((id) => !eligible.has(id))
}

/**
 * Sends a freshly queued message now. `sent` on success; `queued` when Gmail is not configured or
 * the failure is transient (the per-minute cron retries); `failed` when the email engine gave up
 * (permanent error: bad recipient, missing variable).
 */
export async function dispatchQueuedMessage(messageId: string): Promise<RecruitingMessageDispatch> {
  const result = await dispatchMessage(messageId)
  if (result.ok) return { id: messageId, state: 'sent' }
  if (result.error === 'not_configured') return { id: messageId, state: 'queued', error: 'not_configured' }
  let state: string | null = null
  try {
    state = await getMessageState(messageId)
  } catch (error) {
    console.warn('[recruiting] could not read message state after dispatch', error instanceof Error ? error.message : error)
  }
  if (state === 'sent') return { id: messageId, state: 'sent' }
  return { id: messageId, state: state === 'failed' ? 'failed' : 'queued', ...(result.error ? { error: result.error } : {}) }
}

const OBSOLETE_TEMPLATES_BY_ACTION: Partial<Record<RecruitingAction, RecruitingTemplateKey[]>> = {
  schedule: ['interview_invite', 'interview_invite_follow_up'],
  mark_interviewed: ['interview_invite', 'interview_invite_follow_up'],
  accept: ['application_received', 'interview_invite', 'interview_invite_follow_up', 'rejection', 'withdrawal_confirmed'],
  reject: ['application_received', 'interview_invite', 'interview_invite_follow_up', 'acceptance', 'acceptance_follow_up', 'withdrawal_confirmed'],
  withdraw: ['application_received', 'interview_invite', 'interview_invite_follow_up', 'acceptance', 'acceptance_follow_up', 'rejection'],
}

async function cancelObsoleteQueuedMessages(db: RecruitingDbClient, applicationId: string, action: RecruitingAction): Promise<void> {
  const obsoleteKeys = OBSOLETE_TEMPLATES_BY_ACTION[action]
  if (!obsoleteKeys?.length) return
  try {
    const query = db.from('recruiting_messages')
    if (typeof query.update !== 'function') return
    const { error } = await query
      .update({ state: 'failed', last_error: 'superseded_by_transition', updated_at: new Date().toISOString() })
      .eq('application_id', applicationId)
      .eq('direction', 'out')
      .eq('state', 'queued')
      .in('template_key', obsoleteKeys)
    if (error) {
      console.warn('[recruiting] could not cancel obsolete queued messages', { applicationId, action, error: error.message })
    }
  } catch (error) {
    console.warn('[recruiting] could not cancel obsolete queued messages', { applicationId, action, error: error instanceof Error ? error.message : error })
  }
}

/** Runs one action as the signed-in member and sends its email. Never throws for business errors. */
export async function runAction(
  access: RecruitingAccess,
  applicationId: string,
  action: RecruitingAction,
  payload: RecruitingActionPayload,
  expectedUpdatedAt: string | null,
): Promise<{ ok: true; response: RecruitingActionResponse } | ActionFailure> {
  if (!access.capabilities[RECRUITING_ACTION_DEFINITIONS[action].capability]) {
    return actionFailure('forbidden', undefined, action === 'reopen'
      ? 'Only Board Members can reopen a decision.'
      : ACTION_ERROR_MESSAGES.forbidden)
  }
  if (action === 'schedule' && payload.co_interviewer_member_ids?.length) {
    const ineligible = await findIneligibleCoInterviewers(access.db, payload.co_interviewer_member_ids)
    if (ineligible.length) {
      return actionFailure('invalid_payload', 'co_interviewer_member_ids', 'Co-interviewers must be members with recruiting access.')
    }
  }
  const result = await transitionApplication({
    actorMemberId: access.member.id,
    applicationId,
    action,
    payload: payload as Record<string, unknown>,
    expectedUpdatedAt,
  })
  if (!result.ok) {
    if (result.error === 'invalid_payload') {
      return actionFailure('invalid_payload', result.field, result.field ? `Invalid ${result.field.replace(/_/g, ' ')}.` : undefined)
    }
    return actionFailure(result.error, result.field)
  }
  await cancelObsoleteQueuedMessages(access.db, applicationId, action)
  const message = result.message_id ? await dispatchQueuedMessage(result.message_id) : null
  return { ok: true, response: { ok: true, application: result.application, message } }
}

type TemplateRow = { key: string; subject: string; body_md: string }

/**
 * The email an action would send right now, rendered exactly like the sender does: the template
 * from the database and the same variables `recruiting_transition` snapshots, with the viewer as
 * sender. `email: null` when the action has no template or the semester's automation is off.
 */
export async function buildActionPreview(
  access: RecruitingAccess,
  applicationId: string,
  action: RecruitingAction,
): Promise<{ automationEnabled: boolean; mail_delivery: RecruitingMailDeliveryStatus; email: RecruitingEmailPreview | null } | null> {
  const application = await loadApplication(access.db, applicationId)
  if (!application) return null
  const cycle = await loadCycle(access.db, application.cycle_id)
  if (!cycle) return null
  const mail_delivery = getMailDeliveryStatus()
  const templateKey = RECRUITING_ACTION_DEFINITIONS[action].template
  if (!templateKey || !cycle.automation_enabled) return { automationEnabled: cycle.automation_enabled, mail_delivery, email: null }

  const [templateResult, actorResult] = await Promise.all([
    access.db.from('recruiting_email_templates').select('key, subject, body_md').eq('key', templateKey).maybeSingle(),
    access.db.from('members_main').select('Name, Department, Role, booking_url').eq('id', access.member.id).maybeSingle(),
  ])
  if (templateResult.error) fail(templateResult.error, 'preview template')
  if (actorResult.error) fail(actorResult.error, 'preview actor')
  const template = templateResult.data as TemplateRow | null
  if (!template) throw new RecruitingDbError(`template ${templateKey} is missing`)
  const actor = (actorResult.data ?? {}) as { Name?: string | null; Department?: string | null; Role?: string | null; booking_url?: string | null }

  const variables = buildTransitionEmailVariables({
    fullName: application.full_name,
    cycleName: cycle.name,
    actor: { Name: actor.Name ?? null, Department: actor.Department ?? null, Role: actor.Role ?? null, booking_url: actor.booking_url ?? null },
  })
  const rendered = renderEmail(template, variables)
  const missing = new Set([
    ...findMissingVariables(template, variables, templateKey),
    ...rendered.missingVariables,
    ...rendered.invalidUrlVariables,
    // An empty value renders as nothing: flag it so the pop-up can warn.
    ...Object.entries(variables).filter(([name, value]) => !value && new RegExp(`\\{\\{\\s*${name}\\s*\\}\\}`).test(`${template.subject}\n${template.body_md}`)).map(([name]) => name),
  ])
  return {
    automationEnabled: true,
    mail_delivery,
    email: {
      to: application.email,
      to_name: application.full_name,
      subject: rendered.subject,
      html: rendered.html,
      text: rendered.text,
      missing_variables: [...missing],
    },
  }
}

/** Bulk mark potential: marks (never unmarks) via the toggle RPC. */
export async function markPotential(access: RecruitingAccess, applicationId: string): Promise<{ ok: true; changed: boolean } | ActionFailure> {
  const existing = await access.db.from('recruiting_potential_marks').select('application_id')
    .eq('application_id', applicationId).eq('member_id', access.member.id).maybeSingle()
  if (existing.error) fail(existing.error, 'markPotential')
  if (existing.data) return { ok: true, changed: false }
  const result = await togglePotential(access.member.id, applicationId)
  if (!result.ok) return actionFailure(result.error)
  // Raced with a concurrent mark by the same viewer: put the mark back.
  if (!result.marked) await togglePotential(access.member.id, applicationId)
  return { ok: true, changed: true }
}
