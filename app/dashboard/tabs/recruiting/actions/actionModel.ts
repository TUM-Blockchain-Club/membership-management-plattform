// Pure rules for pipeline actions (E6), shared by the action routes and the client: request
// validation, the email variables a transition snapshots, which buttons the action bar shows and
// why a button is disabled, and the user-facing error messages. Safe for client and server.
import {
  normalizeDepartmentName,
  RECRUITING_DEPARTMENTS,
  RECRUITING_STAGES,
  topDepartments,
  type RecruitingDepartment,
} from '@/lib/recruiting/constants'
import {
  isRecruitingAction,
  isTransitionAllowed,
  RECRUITING_ACTION_DEFINITIONS,
  type RecruitingAction,
  type RecruitingPipelineState,
} from '@/lib/recruiting/pipeline'
import type { RecruitingCapabilities, RecruitingTemplateVariables } from '@/lib/recruiting/types'

export const RECRUITING_REJECTION_REASON_MAX_LENGTH = 500
export const RECRUITING_OVERRIDE_REASON_MAX_LENGTH = 500
export const RECRUITING_MAX_CO_INTERVIEWERS = 5
export const RECRUITING_BULK_MAX_ITEMS = 100
export const RECRUITING_BULK_ACTIONS = ['reject', 'mark_potential'] as const
export type RecruitingBulkAction = (typeof RECRUITING_BULK_ACTIONS)[number]

// ---------------------------------------------------------------------------------------------
// Request validation (the RPC re-validates; these give precise messages first)
// ---------------------------------------------------------------------------------------------

export type RecruitingActionPayload = {
  interview_at?: string
  interviewed_at?: string
  co_interviewer_member_ids?: number[]
  final_department?: RecruitingDepartment | null
  reason?: string | null
  override_reason?: string | null
}

export type ParsedActionRequest =
  | { ok: true; action: RecruitingAction; payload: RecruitingActionPayload; expectedUpdatedAt: string }
  | { ok: false; field: string; message: string }

type PayloadResult = { ok: true; payload: RecruitingActionPayload } | { ok: false; field: string; message: string }

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** ISO 8601 timestamp with an explicit offset (`Z` or `+01:00`); returns it as UTC ISO. */
export function parseOffsetTimestamp(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const text = value.trim()
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|[+-]\d{2}:?\d{2})$/i.test(text)) return null
  const [year0, month0, day0] = text.slice(0, 10).split('-').map(Number)
  // Date.parse rolls 30 Feb over to 2 Mar; refuse impossible calendar dates.
  if (month0 < 1 || month0 > 12 || day0 < 1 || day0 > new Date(Date.UTC(year0, month0, 0)).getUTCDate()) return null
  const ms = Date.parse(text)
  if (!Number.isFinite(ms)) return null
  const year = new Date(ms).getUTCFullYear()
  return year >= 2000 && year <= 2100 ? new Date(ms).toISOString() : null
}

const isFinalDepartment = (value: unknown): value is RecruitingDepartment =>
  typeof value === 'string' && (RECRUITING_DEPARTMENTS as readonly string[]).includes(value)

/** Validates and normalises the payload for one action. Keys an action does not use are dropped. */
export function parseActionPayload(action: RecruitingAction, raw: unknown): PayloadResult {
  if (raw !== undefined && raw !== null && !isObject(raw)) return { ok: false, field: 'payload', message: 'The payload must be an object.' }
  const input = (raw ?? {}) as Record<string, unknown>
  switch (action) {
    case 'schedule': {
      const interviewAt = parseOffsetTimestamp(input.interview_at)
      if (!interviewAt) return { ok: false, field: 'interview_at', message: 'Pick the interview date and time.' }
      const payload: RecruitingActionPayload = { interview_at: interviewAt }
      if (input.co_interviewer_member_ids !== undefined) {
        const ids = input.co_interviewer_member_ids
        if (ids !== null && (!Array.isArray(ids) || ids.some((id) => !Number.isSafeInteger(id) || (id as number) <= 0))) {
          return { ok: false, field: 'co_interviewer_member_ids', message: 'Co-interviewers must be a list of member ids.' }
        }
        const unique = [...new Set((ids ?? []) as number[])]
        if (unique.length > RECRUITING_MAX_CO_INTERVIEWERS) {
          return { ok: false, field: 'co_interviewer_member_ids', message: `Add at most ${RECRUITING_MAX_CO_INTERVIEWERS} co-interviewers.` }
        }
        payload.co_interviewer_member_ids = unique
      }
      return { ok: true, payload }
    }
    case 'mark_interviewed': {
      const interviewedAt = input.interviewed_at
      if (interviewedAt === undefined || interviewedAt === null || interviewedAt === '') {
        return { ok: true, payload: {} }
      }
      const parsed = parseOffsetTimestamp(interviewedAt)
      if (!parsed) return { ok: false, field: 'interviewed_at', message: 'Pick a valid interview date and time.' }
      return { ok: true, payload: { interviewed_at: parsed } }
    }
    case 'accept': {
      const payload: RecruitingActionPayload = {}
      const department = input.final_department
      if (department !== undefined && department !== null && department !== '') {
        const normalized = typeof department === 'string' ? normalizeDepartmentName(department) : null
        if (!isFinalDepartment(normalized)) return { ok: false, field: 'final_department', message: 'Choose one of the seven departments.' }
        payload.final_department = normalized
      }
      const overrideReason = input.override_reason
      if (overrideReason !== undefined && overrideReason !== null) {
        if (typeof overrideReason !== 'string') return { ok: false, field: 'override_reason', message: 'The override reason must be text.' }
        const trimmed = overrideReason.trim()
        if (trimmed.length > RECRUITING_OVERRIDE_REASON_MAX_LENGTH) {
          return { ok: false, field: 'override_reason', message: `Keep the override reason under ${RECRUITING_OVERRIDE_REASON_MAX_LENGTH} characters.` }
        }
        if (trimmed) payload.override_reason = trimmed
      }
      return { ok: true, payload }
    }
    case 'reject': {
      const reason = input.reason
      if (reason === undefined || reason === null) return { ok: true, payload: {} }
      if (typeof reason !== 'string') return { ok: false, field: 'reason', message: 'The reason must be text.' }
      const trimmed = reason.trim()
      if (trimmed.length > RECRUITING_REJECTION_REASON_MAX_LENGTH) {
        return { ok: false, field: 'reason', message: `Keep the reason under ${RECRUITING_REJECTION_REASON_MAX_LENGTH} characters.` }
      }
      return { ok: true, payload: trimmed ? { reason: trimmed } : {} }
    }
    default:
      return { ok: true, payload: {} }
  }
}

/** `{ action, payload?, expected_updated_at }` from the request body. */
export function parseActionRequest(body: unknown): ParsedActionRequest {
  if (!isObject(body)) return { ok: false, field: 'body', message: 'Send a JSON object.' }
  if (!isRecruitingAction(body.action)) return { ok: false, field: 'action', message: 'Unknown action.' }
  const expected = parseOffsetTimestamp(body.expected_updated_at)
  if (!expected || typeof body.expected_updated_at !== 'string') {
    return { ok: false, field: 'expected_updated_at', message: 'Reload the application and try again.' }
  }
  const payload = parseActionPayload(body.action, body.payload)
  if (!payload.ok) return payload
  // Send the token back exactly as received: Postgres compares timestamps, not strings.
  return { ok: true, action: body.action, payload: payload.payload, expectedUpdatedAt: body.expected_updated_at }
}

export type ParsedBulkRequest =
  | { ok: true; action: RecruitingBulkAction; items: { id: string; expectedUpdatedAt: string | null }[]; payload: RecruitingActionPayload }
  | { ok: false; field: string; message: string }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export const isApplicationUuid = (value: unknown): value is string => typeof value === 'string' && UUID.test(value)

/** `{ action: 'reject' | 'mark_potential', items: { id, expected_updated_at }[], payload? }`. */
export function parseBulkRequest(body: unknown): ParsedBulkRequest {
  if (!isObject(body)) return { ok: false, field: 'body', message: 'Send a JSON object.' }
  const action = body.action as RecruitingBulkAction
  if (typeof action !== 'string' || !(RECRUITING_BULK_ACTIONS as readonly string[]).includes(action)) {
    return { ok: false, field: 'action', message: 'Bulk actions are "reject" and "mark_potential".' }
  }
  if (!Array.isArray(body.items) || body.items.length === 0) return { ok: false, field: 'items', message: 'Select at least one application.' }
  if (body.items.length > RECRUITING_BULK_MAX_ITEMS) {
    return { ok: false, field: 'items', message: `Select at most ${RECRUITING_BULK_MAX_ITEMS} applications at once.` }
  }
  const seen = new Set<string>()
  const items: { id: string; expectedUpdatedAt: string | null }[] = []
  for (const item of body.items) {
    if (!isObject(item) || !isApplicationUuid(item.id)) return { ok: false, field: 'items', message: 'Every item needs an application id.' }
    const expected = item.expected_updated_at
    if (action === 'reject' && (typeof expected !== 'string' || !parseOffsetTimestamp(expected))) {
      return { ok: false, field: 'items', message: 'Every item needs its expected_updated_at. Reload and try again.' }
    }
    if (seen.has(item.id.toLowerCase())) continue
    seen.add(item.id.toLowerCase())
    items.push({ id: item.id, expectedUpdatedAt: typeof expected === 'string' ? expected : null })
  }
  if (action === 'mark_potential') return { ok: true, action, items, payload: {} }
  const payload = parseActionPayload('reject', body.payload)
  if (!payload.ok) return payload
  return { ok: true, action, items, payload: payload.payload }
}

// ---------------------------------------------------------------------------------------------
// Email variables: the TypeScript twin of what `recruiting_transition` snapshots
// (`recruiting_applicant_variables(app) || sender_name, sender_role, booking_link`).
// tests/recruiting-actions-api.test.mjs pins the SQL text this mirrors.
// ---------------------------------------------------------------------------------------------

/** `recruiting_trim`: strips leading/trailing whitespace like JS `trim`. */
const sqlTrim = (value: string) => value.replace(/^\s+|\s+$/g, '')
/** Postgres `btrim(x)`: spaces only. */
const btrim = (value: string) => value.replace(/^ +| +$/g, '')

export type TransitionEmailActor = { Name: string | null; Department: string | null; Role: string | null; booking_url: string | null }

export function buildTransitionEmailVariables(args: {
  fullName: string
  cycleName: string | null
  actor: TransitionEmailActor
}): Required<Pick<RecruitingTemplateVariables, 'first_name' | 'full_name' | 'cycle_name' | 'sender_name' | 'sender_role' | 'booking_link'>> {
  const department = btrim(args.actor.Department ?? '')
  return {
    // split_part(recruiting_trim(full_name), ' ', 1)
    first_name: sqlTrim(args.fullName ?? '').split(' ')[0] ?? '',
    full_name: args.fullName,
    cycle_name: args.cycleName ?? '',
    sender_name: args.actor.Name ?? '',
    sender_role: department || btrim(args.actor.Role ?? ''),
    booking_link: args.actor.booking_url ?? '',
  }
}

// ---------------------------------------------------------------------------------------------
// Action bar model
// ---------------------------------------------------------------------------------------------

export type ActionButtonKind = 'primary' | 'secondary' | 'menu'

export type ActionButtonModel = {
  action: RecruitingAction
  label: string
  kind: ActionButtonKind
  enabled: boolean
  /** Tooltip for a disabled button. */
  disabledReason?: string
}

export const NO_BOOKING_LINK_REASON = 'Add your booking link first. It goes into the email so the applicant can book a slot.'
export const DECIDED_REASON = 'Already decided.'

const LABELS: Record<RecruitingAction, string> = {
  invite: 'Invite to interview',
  schedule: 'Schedule interview',
  mark_interviewed: 'Mark interviewed',
  accept: 'Accept',
  reject: 'Reject',
  withdraw: 'Mark withdrawn',
  reopen: 'Reopen',
}

/**
 * The buttons for one application. Active applications get the next pipeline step as the primary
 * button, Accept and Reject, and Withdraw in the overflow menu. Decided applications show Accept/
 * Reject disabled ("Already decided") and Reopen (enabled for Board Members only).
 */
export function getActionButtons(
  application: RecruitingPipelineState,
  capabilities: RecruitingCapabilities,
  options: { hasBookingLink: boolean },
): ActionButtonModel[] {
  if (!capabilities.access) return []
  const make = (action: RecruitingAction, kind: ActionButtonKind, override?: Partial<ActionButtonModel>): ActionButtonModel => {
    const definition = RECRUITING_ACTION_DEFINITIONS[action]
    const allowed = isTransitionAllowed(application, action)
    const permitted = capabilities[definition.capability]
    let disabledReason: string | undefined
    if (!allowed) disabledReason = application.outcome ? DECIDED_REASON : 'Not possible at this stage.'
    else if (!permitted) disabledReason = 'Only Board Members can do this.'
    else if (definition.requiresBookingLink && !options.hasBookingLink) disabledReason = NO_BOOKING_LINK_REASON
    return { action, label: LABELS[action], kind, enabled: !disabledReason, ...(disabledReason ? { disabledReason } : {}), ...override }
  }

  if (application.outcome) {
    const reopen = make('reopen', 'primary')
    if (!capabilities.manage_cycles) reopen.disabledReason = 'Only Board Members can reopen a decision.'
    const decidedReason = capabilities.manage_cycles ? 'Already decided. Reopen it first.' : DECIDED_REASON
    return [
      { ...make('accept', 'secondary'), enabled: false, disabledReason: decidedReason },
      { ...make('reject', 'secondary'), enabled: false, disabledReason: decidedReason },
      reopen,
    ]
  }

  const buttons: ActionButtonModel[] = []
  switch (application.stage) {
    case 'applied':
      buttons.push(make('invite', 'primary'))
      break
    case 'invited':
      buttons.push(make('schedule', 'primary'))
      break
    case 'scheduled':
      buttons.push(make('mark_interviewed', 'primary'), make('schedule', 'secondary', { label: 'Reschedule' }))
      break
    default:
      break
  }
  buttons.push(make('accept', 'secondary'), make('reject', 'secondary'), make('withdraw', 'menu'))
  return buttons
}

/** Stage order for display. */
export const STAGE_INDEX = Object.fromEntries(RECRUITING_STAGES.map((stage, index) => [stage, index])) as Record<string, number>

/** All departments tied for the highest positive rating, in form order. */
export function topRatedDepartments(ratings: Record<string, number> | null | undefined): RecruitingDepartment[] {
  return topDepartments(ratings)
}

/** The single unambiguous highest-rated department, or null when tied or none. */
export function topRatedDepartment(ratings: Record<string, number> | null | undefined): RecruitingDepartment | null {
  const top = topDepartments(ratings)
  return top.length === 1 ? top[0] : null
}

// ---------------------------------------------------------------------------------------------
// Messages
// ---------------------------------------------------------------------------------------------

export const CONFLICT_MESSAGE = 'Someone else just updated this application. Reload to see the latest state.'

export const ACTION_ERROR_MESSAGES: Record<string, string> = {
  conflict: CONFLICT_MESSAGE,
  missing_booking_link: 'Add your booking link first (Profile → Booking link). It goes into the email so the applicant can book a slot.',
  invalid_transition: 'This step is not possible any more: the application has moved on. Reload to see the latest state.',
  forbidden: 'You do not have permission to do this in recruiting.',
  not_found: 'This application does not exist any more.',
  invalid_payload: 'Some details are missing or invalid.',
}

/** Past-tense toast text for a finished action. */
export function actionSuccessText(action: RecruitingAction, name: string): string {
  switch (action) {
    case 'invite': return `Invite sent to ${name}.`
    case 'schedule': return `Interview with ${name} scheduled.`
    case 'mark_interviewed': return `${name} marked as interviewed.`
    case 'accept': return `Acceptance sent to ${name}.`
    case 'reject': return `Rejection sent to ${name}.`
    case 'withdraw': return `${name} marked as withdrawn.`
    case 'reopen': return `${name}'s decision reopened.`
  }
}
