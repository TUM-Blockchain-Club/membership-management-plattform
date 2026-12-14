// Recruiting data contracts shared by every epoch. Row types mirror `supabase/recruiting.sql`;
// RPC result types mirror the jsonb each function returns. See `docs/recruiting/contracts.md`.
import type {
  RecruitingCapability,
  RecruitingCvStatus,
  RecruitingCyclePhase,
  RecruitingMessageState,
  RecruitingOutcome,
  RecruitingRecommendation,
  RecruitingSource,
  RecruitingStage,
  RecruitingTemplateKey,
} from './constants'
import type { RecruitingFormDefinition } from './formDefinition'

// ---------------------------------------------------------------------------------------------
// Rows (timestamps are ISO strings as PostgREST returns them; member ids are numbers)
// ---------------------------------------------------------------------------------------------

export type RecruitingCycleRow = {
  id: string
  name: string
  opens_at: string
  closes_at: string
  screening_due_at: string
  form_version: number
  automation_enabled: boolean
  created_by: number | null
  created_at: string
  updated_at: string
}

/** A cycle with its phase computed for "now" (server or browser). */
export type RecruitingCycle = RecruitingCycleRow & { phase: RecruitingCyclePhase }

export type RecruitingFormVersionRow = {
  version: number
  definition: RecruitingFormDefinition
  created_at: string
}

/** `recruiting_public_cycle` (anon view used by the website). */
export type RecruitingPublicCycle = {
  id: string
  name: string
  opens_at: string
  closes_at: string
  phase: RecruitingCyclePhase
  form_version: number
  form_definition: RecruitingFormDefinition
}

export type RecruitingDepartmentRatings = Record<string, number>

/** Long answers stored in `recruiting_applications.answers` (form v1 keys). */
export type RecruitingLongAnswers = {
  blockchain_connection?: string
  proud_projects?: string
  stand_out?: string
  hackathon_experience?: string
  own_initiative?: string
  [key: string]: string | undefined
}

/** Full `recruiting_applications` row as stored (never sent to the browser as-is). */
export type RecruitingApplicationRow = {
  cycle_id: string
  id: string
  reference: string
  idempotency_key: string | null
  submitted_at: string
  source: RecruitingSource
  added_by_member_id: number | null
  full_name: string
  email: string
  email_normalized: string
  linkedin_url: string | null
  github_url: string | null
  in_munich: boolean | null
  motivation_remote: string | null
  university: string | null
  university_other: string | null
  subject: string | null
  degree: string | null
  degree_other: string | null
  semester: string | null
  hours_per_week: number | null
  hackathon_before: boolean | null
  onboarding_available: boolean | null
  privacy_consent_at: string | null
  answers: RecruitingLongAnswers
  department_ratings: RecruitingDepartmentRatings
  cv_path: string | null
  cv_status: RecruitingCvStatus
  stage: RecruitingStage
  outcome: RecruitingOutcome | null
  outcome_at: string | null
  outcome_by: number | null
  final_department: string | null
  rejection_reason: string | null
  owner_member_id: number | null
  co_interviewer_member_ids: number[]
  interview_at: string | null
  gmail_thread_id: string | null
  last_outbound_at: string | null
  last_inbound_at: string | null
  follow_up_count: number
  next_follow_up_at: string | null
  unresponsive_at: string | null
  withdraw_token_hash: string | null
  created_at: string
  updated_at: string
}

/** What RPCs return as `application`: the row without the withdraw token hash. */
export type RecruitingApplicationRecord = Omit<RecruitingApplicationRow, 'withdraw_token_hash'>

export type RecruitingReviewState = 'submitted' | 'skipped'
export type RecruitingReviewKind = 'board' | 'ai'

export type RecruitingReviewRow = {
  id: string
  cycle_id: string
  application_id: string
  reviewer_member_id: number
  kind: RecruitingReviewKind
  state: RecruitingReviewState
  /** `{ motivation, blockchain, proof_of_work, initiative, department_fit }`, each 1–4; `{}` when skipped. */
  scores: Record<string, number>
  recommendation: RecruitingRecommendation | null
  comment: string | null
  submitted_at: string
  created_at: string
  updated_at: string
}

export type RecruitingPotentialMarkRow = {
  cycle_id: string
  application_id: string
  member_id: number
  created_at: string
}

export type RecruitingNoteRow = {
  id: string
  cycle_id: string
  application_id: string
  author_member_id: number | null
  body: string
  created_at: string
}

export type RecruitingMessageDirection = 'out' | 'in'

/** Variables snapshotted when a message is queued (strings only). */
export type RecruitingTemplateVariables = Partial<
  Record<
    | 'first_name'
    | 'full_name'
    | 'cycle_name'
    | 'sender_name'
    | 'sender_role'
    | 'booking_link'
    | 'withdraw_link'
    | 'follow_up_number',
    string
  >
>

export type RecruitingMessageRow = {
  id: string
  cycle_id: string
  application_id: string
  direction: RecruitingMessageDirection
  template_key: RecruitingTemplateKey | null
  variables: RecruitingTemplateVariables
  to_email: string | null
  from_email: string | null
  subject: string | null
  body_html: string | null
  body_text: string | null
  triggered_by_member_id: number | null
  state: RecruitingMessageState
  attempts: number
  next_attempt_at: string
  claimed_at: string | null
  last_error: string | null
  /** Historical name: the RFC Message-ID since recruiting@ became a Google Group sent via Mailgun. */
  gmail_message_id: string | null
  /** Historical name: the conversation's thread id (the first Message-ID of the thread). */
  gmail_thread_id: string | null
  sent_at: string | null
  received_at: string | null
  created_at: string
  updated_at: string
}

export type RecruitingEmailTemplateRow = {
  key: RecruitingTemplateKey
  subject: string
  body_md: string
  updated_by: number | null
  updated_at: string
}

export type RecruitingEventType =
  | 'submitted'
  | 'added_manually'
  | 'imported'
  | 'invited'
  | 'scheduled'
  | 'rescheduled'
  | 'interviewed'
  | 'accepted'
  | 'rejected'
  | 'withdrawn'
  | 'reopened'
  | 'review_submitted'
  | 'review_skipped'
  | 'potential_marked'
  | 'potential_unmarked'
  | 'note_added'
  | 'message_sent'
  | 'message_failed'
  | 'reply_received'
  | 'follow_up_queued'
  | 'marked_unresponsive'
  | 'cv_checked'
  | 'cycle_created'
  | 'cycle_updated'

export type RecruitingEventRow = {
  id: number
  cycle_id: string
  application_id: string | null
  actor_member_id: number | null
  type: RecruitingEventType | string
  payload: Record<string, unknown>
  created_at: string
}

export type RecruitingSavedViewType = 'table' | 'board'

/** `recruiting_saved_views.config`; E2 owns the inner shape of filters. */
export type RecruitingSavedViewConfig = {
  type: RecruitingSavedViewType
  columns?: string[]
  columnWidths?: Record<string, number>
  sorts?: { id: string; desc: boolean }[]
  filter?: unknown
  groupBy?: string | null
  [key: string]: unknown
}

export type RecruitingSavedViewRow = {
  id: string
  owner_member_id: number
  name: string
  shared: boolean
  position: number
  config: RecruitingSavedViewConfig
  created_at: string
  updated_at: string
}

/** Unused since replies arrive by Mailgun webhook; the table is kept (empty) for old deployments. */
export type RecruitingGmailSyncRow = {
  id: boolean
  history_id: string | null
  synced_at: string | null
  last_error: string | null
  updated_at: string
}

// ---------------------------------------------------------------------------------------------
// Projections used by the workspace
// ---------------------------------------------------------------------------------------------

export type RecruitingMemberSummary = {
  id: number
  name: string
  department: string | null
  picture_url: string | null
}

export type RecruitingRecommendationTally = Record<RecruitingRecommendation, number>

/**
 * Light per-application projection for tables, boards and the dashboard (plan 8.3). One request
 * loads all of a cycle's items. Status, knockout warnings, waiting-on and days-waiting are computed
 * client-side with `indicators.ts` and `knockouts.ts` from these fields.
 *
 * Review aggregates (`average_score`, `recommendation_tally`) are `null` while the viewer has
 * neither submitted nor skipped their own review (independence rule, coordination §1.3).
 */
export type RecruitingApplicationListItem = {
  id: string
  cycle_id: string
  reference: string
  submitted_at: string
  source: RecruitingSource
  full_name: string
  email: string
  linkedin_url: string | null
  github_url: string | null
  in_munich: boolean | null
  university: string | null
  university_other: string | null
  subject: string | null
  degree: string | null
  degree_other: string | null
  semester: string | null
  hours_per_week: number | null
  hackathon_before: boolean | null
  onboarding_available: boolean | null
  department_ratings: RecruitingDepartmentRatings
  cv_status: RecruitingCvStatus
  stage: RecruitingStage
  outcome: RecruitingOutcome | null
  outcome_at: string | null
  final_department: string | null
  owner_member_id: number | null
  co_interviewer_member_ids: number[]
  interview_at: string | null
  gmail_thread_id: string | null
  last_outbound_at: string | null
  last_inbound_at: string | null
  follow_up_count: number
  next_follow_up_at: string | null
  unresponsive_at: string | null
  updated_at: string
  /** Submitted (not skipped) board reviews. */
  review_count: number
  /** The viewer's own review state for this application. */
  my_review_state: RecruitingReviewState | null
  /** Mean of the submitted reviews' criteria averages (1–4), hidden until the viewer reviewed/skipped. */
  average_score: number | null
  recommendation_tally: RecruitingRecommendationTally | null
  potential_mark_member_ids: number[]
  /** State of the newest outbound message that is not yet sent (`queued`, `sending`, `failed`), else null. */
  pending_message_state: Extract<RecruitingMessageState, 'queued' | 'sending' | 'failed'> | null
  /** Names with the same normalized full name in this cycle (for the "duplicate name" badge). */
  duplicate_name: boolean
}

export type RecruitingVisibleReview = Omit<RecruitingReviewRow, 'cycle_id'> & {
  reviewer: RecruitingMemberSummary | null
}

/** Side-panel detail. Others' reviews are only present once the viewer reviewed or skipped. */
export type RecruitingApplicationDetail = RecruitingApplicationListItem & {
  motivation_remote: string | null
  answers: RecruitingLongAnswers
  privacy_consent_at: string | null
  added_by_member_id: number | null
  outcome_by: number | null
  rejection_reason: string | null
  has_cv: boolean
  my_review: RecruitingReviewRow | null
  /** `null` while hidden by the independence rule; otherwise every review (own included). */
  reviews: RecruitingVisibleReview[] | null
  potential_marks: { member_id: number; created_at: string }[]
  notes: RecruitingNoteRow[]
  events: RecruitingEventRow[]
  messages: Omit<RecruitingMessageRow, 'body_html' | 'variables'>[]
  members: Record<number, RecruitingMemberSummary>
}

// ---------------------------------------------------------------------------------------------
// RPC results (jsonb)
// ---------------------------------------------------------------------------------------------

export type RecruitingErrorCode =
  | 'not_open'
  | 'deadline_passed'
  | 'duplicate_email'
  | 'invalid_field'
  | 'cv_missing'
  | 'rate_limited'
  | 'forbidden'
  | 'not_found'
  | 'conflict'
  | 'invalid_transition'
  | 'missing_booking_link'
  | 'invalid_payload'
  | 'missing_variable'
  | 'overlap'
  | 'invalid_state'
  | 'form_frozen'

export type RecruitingRpcError<E extends RecruitingErrorCode = RecruitingErrorCode> = {
  ok: false
  error: E
  field?: string
  reason?: string
  cycle_id?: string
}

export type RecruitingSubmitResult =
  | { ok: true; reference: string; cycle_id: string }
  | RecruitingRpcError<'not_open' | 'deadline_passed' | 'duplicate_email' | 'invalid_field' | 'cv_missing' | 'rate_limited'>

export type RecruitingWithdrawStatus = 'active' | 'withdrawn' | 'decided' | 'invalid'

export type RecruitingWithdrawPreviewResult = {
  ok: boolean
  status: RecruitingWithdrawStatus
  cycle_name: string | null
  first_name: string | null
}

export type RecruitingWithdrawResult = { ok: boolean; status: RecruitingWithdrawStatus }

export type RecruitingTransitionResult =
  | { ok: true; application: RecruitingApplicationRecord; message_id: string | null }
  | RecruitingRpcError<'forbidden' | 'not_found' | 'conflict' | 'invalid_transition' | 'missing_booking_link' | 'invalid_payload'>

export type RecruitingManualApplicationResult =
  | { ok: true; application_id: string; reference: string; cycle_id: string }
  | RecruitingRpcError<'forbidden' | 'not_found' | 'duplicate_email' | 'invalid_field' | 'cv_missing'>

export type RecruitingReviewResult =
  | { ok: true; review: RecruitingReviewRow }
  | RecruitingRpcError<'forbidden' | 'not_found' | 'invalid_payload'>

export type RecruitingTogglePotentialResult =
  | { ok: true; marked: boolean }
  | RecruitingRpcError<'forbidden' | 'not_found'>

export type RecruitingNoteResult =
  | { ok: true; note: RecruitingNoteRow }
  | RecruitingRpcError<'forbidden' | 'not_found' | 'invalid_payload'>

export type RecruitingTemplateUpdateResult =
  | { ok: true; template: RecruitingEmailTemplateRow }
  | RecruitingRpcError<'forbidden' | 'not_found' | 'invalid_payload' | 'missing_variable'>

export type RecruitingBookingUrlResult =
  | { ok: true; booking_url: string | null }
  | RecruitingRpcError<'forbidden' | 'invalid_payload'>

/** `recruiting_publish_form_version` (supabase/recruiting_e11_form_editor.sql). */
export type RecruitingFormPublishResult =
  | { ok: true; version: number; cycle: RecruitingCycleRow }
  | (RecruitingRpcError<'forbidden' | 'not_found' | 'conflict' | 'form_frozen' | 'invalid_payload'> & { form_version?: number })

export type RecruitingCycleResult =
  | { ok: true; cycle: RecruitingCycleRow }
  | RecruitingRpcError<'forbidden' | 'not_found' | 'invalid_payload' | 'overlap' | 'conflict'>

export type RecruitingMarkSentResult =
  | { ok: true; message: RecruitingMessageRow }
  | RecruitingRpcError<'not_found' | 'invalid_state'>

export type RecruitingMarkFailedResult =
  | { ok: true; state: 'queued' | 'failed'; next_attempt_at: string; attempts: number }
  | RecruitingRpcError<'not_found' | 'invalid_state'>

export type RecruitingSavedViewResult =
  | { ok: true; view: RecruitingSavedViewRow }
  | RecruitingRpcError<'forbidden' | 'not_found' | 'invalid_payload'>

export type RecruitingCapabilities = Record<RecruitingCapability, boolean>

// ---------------------------------------------------------------------------------------------
// REST API envelopes (platform routes under /api/recruiting)
// ---------------------------------------------------------------------------------------------

export type RecruitingApiError = {
  ok: false
  error: RecruitingErrorCode | 'unauthorized' | 'setup_required' | 'server_error'
  message: string
  field?: string
}

export type RecruitingApplicationsResponse = {
  ok: true
  cycle: RecruitingCycle
  cycles: RecruitingCycle[]
  items: RecruitingApplicationListItem[]
  members: Record<number, RecruitingMemberSummary>
  viewer: { member_id: number; capabilities: RecruitingCapabilities; booking_url: string | null }
}

export type RecruitingApplicationDetailResponse = { ok: true; application: RecruitingApplicationDetail }

export type RecruitingActionResponse = {
  ok: true
  application: RecruitingApplicationRecord
  message: { id: string; state: RecruitingMessageState; error?: string } | null
}
