// The application pipeline (plan 5.2). The UI uses this table to enable buttons and board moves;
// `recruiting_transition` in supabase/recruiting.sql enforces the same rules again.
import type { RecruitingCapability, RecruitingOutcome, RecruitingStage, RecruitingTemplateKey } from './constants'
import type { RecruitingCapabilities } from './types'

export const RECRUITING_ACTIONS = [
  'invite',
  'schedule',
  'mark_interviewed',
  'accept',
  'reject',
  'withdraw',
  'reopen',
] as const
export type RecruitingAction = (typeof RECRUITING_ACTIONS)[number]

export type RecruitingActionDefinition = {
  action: RecruitingAction
  label: string
  /** Stages the action is allowed from; `null` means any stage. */
  fromStages: readonly RecruitingStage[] | null
  /** `active` = outcome must be null; `decided` = outcome must be set. */
  fromOutcome: 'active' | 'decided'
  /** Stage after the action (null = unchanged). */
  toStage: RecruitingStage | null
  /** Outcome after the action (`undefined` = unchanged, `null` = cleared). */
  toOutcome?: RecruitingOutcome | null
  capability: RecruitingCapability
  /** Shows an approval pop-up with the rendered email before running. */
  needsConfirmation: boolean
  /** Template queued when the cycle's automation is enabled. */
  template: RecruitingTemplateKey | null
  /** The actor's booking link must be set (it goes into the email). */
  requiresBookingLink: boolean
  /** The actor becomes `owner_member_id`. */
  setsOwner: boolean
  /** Starts the 4/8-day follow-up sequence when automation is enabled. */
  startsFollowUps: boolean
}

const ACTIVE_STAGES = null

export const RECRUITING_ACTION_DEFINITIONS: Record<RecruitingAction, RecruitingActionDefinition> = {
  invite: {
    action: 'invite',
    label: 'Invite to interview',
    fromStages: ['applied'],
    fromOutcome: 'active',
    toStage: 'invited',
    capability: 'access',
    needsConfirmation: false,
    template: 'interview_invite',
    requiresBookingLink: true,
    setsOwner: true,
    startsFollowUps: true,
  },
  schedule: {
    action: 'schedule',
    label: 'Mark scheduled',
    // scheduled → scheduled reschedules the interview.
    fromStages: ['invited', 'scheduled'],
    fromOutcome: 'active',
    toStage: 'scheduled',
    capability: 'access',
    needsConfirmation: false,
    template: null,
    requiresBookingLink: false,
    setsOwner: false,
    startsFollowUps: false,
  },
  mark_interviewed: {
    action: 'mark_interviewed',
    label: 'Mark interviewed',
    fromStages: ['scheduled'],
    fromOutcome: 'active',
    toStage: 'interviewed',
    capability: 'access',
    needsConfirmation: false,
    template: null,
    requiresBookingLink: false,
    setsOwner: false,
    startsFollowUps: false,
  },
  accept: {
    action: 'accept',
    label: 'Accept',
    fromStages: ACTIVE_STAGES,
    fromOutcome: 'active',
    toStage: null,
    toOutcome: 'accepted',
    capability: 'access',
    needsConfirmation: true,
    template: 'acceptance',
    requiresBookingLink: true,
    setsOwner: true,
    startsFollowUps: true,
  },
  reject: {
    action: 'reject',
    label: 'Reject',
    fromStages: ACTIVE_STAGES,
    fromOutcome: 'active',
    toStage: null,
    toOutcome: 'rejected',
    capability: 'access',
    needsConfirmation: true,
    template: 'rejection',
    requiresBookingLink: false,
    setsOwner: false,
    startsFollowUps: false,
  },
  withdraw: {
    action: 'withdraw',
    label: 'Mark withdrawn',
    fromStages: ACTIVE_STAGES,
    fromOutcome: 'active',
    toStage: null,
    toOutcome: 'withdrawn',
    capability: 'access',
    needsConfirmation: false,
    template: null,
    requiresBookingLink: false,
    setsOwner: false,
    startsFollowUps: false,
  },
  reopen: {
    action: 'reopen',
    label: 'Reopen',
    fromStages: ACTIVE_STAGES,
    fromOutcome: 'decided',
    toStage: null,
    toOutcome: null,
    capability: 'manage_cycles',
    needsConfirmation: false,
    template: null,
    requiresBookingLink: false,
    setsOwner: false,
    startsFollowUps: false,
  },
}

export type RecruitingPipelineState = { stage: RecruitingStage; outcome: RecruitingOutcome | null }

export function isRecruitingAction(value: unknown): value is RecruitingAction {
  return typeof value === 'string' && (RECRUITING_ACTIONS as readonly string[]).includes(value)
}

/** Is the move allowed from this state (ignores permissions and booking links)? */
export function isTransitionAllowed(state: RecruitingPipelineState, action: RecruitingAction): boolean {
  const definition = RECRUITING_ACTION_DEFINITIONS[action]
  if (definition.fromOutcome === 'active' && state.outcome !== null) return false
  if (definition.fromOutcome === 'decided' && state.outcome === null) return false
  return definition.fromStages === null || definition.fromStages.includes(state.stage)
}

/** State after a successful action (for optimistic UI). */
export function applyTransition(state: RecruitingPipelineState, action: RecruitingAction): RecruitingPipelineState {
  const definition = RECRUITING_ACTION_DEFINITIONS[action]
  return {
    stage: definition.toStage ?? state.stage,
    outcome: definition.toOutcome === undefined ? state.outcome : definition.toOutcome,
  }
}

export type RecruitingActionAvailability = {
  action: RecruitingAction
  definition: RecruitingActionDefinition
  enabled: boolean
  /** Why it is disabled; only set when `enabled` is false. */
  reason?: 'missing_booking_link'
}

/**
 * Actions to show for an application: allowed from its state and permitted for the viewer.
 * Actions that need a booking link are returned disabled with a reason when the viewer has none.
 */
export function getAvailableActions(
  application: RecruitingPipelineState,
  capabilities: RecruitingCapabilities,
  options: { hasBookingLink?: boolean } = {},
): RecruitingActionAvailability[] {
  const hasBookingLink = options.hasBookingLink ?? true
  return RECRUITING_ACTIONS.filter(
    (action) =>
      isTransitionAllowed(application, action) && capabilities[RECRUITING_ACTION_DEFINITIONS[action].capability],
  ).map((action) => {
    const definition = RECRUITING_ACTION_DEFINITIONS[action]
    return definition.requiresBookingLink && !hasBookingLink
      ? { action, definition, enabled: false, reason: 'missing_booking_link' as const }
      : { action, definition, enabled: true }
  })
}

/** Board view: which action a drag from one column to another means (null = refused). */
export function getActionForBoardMove(
  application: RecruitingPipelineState,
  target: { stage?: RecruitingStage; outcome?: RecruitingOutcome | null },
): RecruitingAction | null {
  const candidates = RECRUITING_ACTIONS.filter((action) => {
    if (!isTransitionAllowed(application, action) || action === 'reopen') return false
    const next = applyTransition(application, action)
    if (target.outcome !== undefined && target.outcome !== null) return next.outcome === target.outcome
    return target.stage !== undefined && next.outcome === null && next.stage === target.stage && next.stage !== application.stage
  })
  return candidates[0] ?? null
}
