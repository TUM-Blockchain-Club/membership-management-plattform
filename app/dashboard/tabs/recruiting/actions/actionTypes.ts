// Response shapes of the E6 action routes (client-safe types only).
import type { RecruitingAction } from '@/lib/recruiting/pipeline'
import type {
  RecruitingCapabilities,
  RecruitingMailDeliveryStatus,
  RecruitingMemberSummary,
} from '@/lib/recruiting/types'

/** GET /api/recruiting/applications/[applicationId]/actions: what the action bar needs to know. */
export type RecruitingActionContextResponse = {
  ok: true
  viewer: { member_id: number; capabilities: RecruitingCapabilities; booking_url: string | null }
  cycle: { id: string; name: string; automation_enabled: boolean }
  mail_delivery?: RecruitingMailDeliveryStatus
  /** Members with recruiting access (co-interviewer choices), sorted by name. */
  interviewers: RecruitingMemberSummary[]
  /** Owner, co-interviewers and interviewers by id. */
  members: Record<number, RecruitingMemberSummary>
}

export type RecruitingEmailPreview = {
  to: string
  to_name: string
  subject: string
  html: string
  text: string
  /** Template variables without a usable value (sending would fail or show `{{name}}`). */
  missing_variables: string[]
}

/**
 * POST .../actions/preview. `email` is null when the action sends nothing (no template, or the
 * semester's automatic emails are off: `automation_enabled: false`). When there is an email, its
 * fields are also repeated at the top level (`to`, `subject`, `html`, `text`, `missing_variables`).
 */
export type RecruitingActionPreviewResponse = {
  ok: true
  action: RecruitingAction
  automation_enabled: boolean
  mail_delivery?: RecruitingMailDeliveryStatus
  email: RecruitingEmailPreview | null
} & Partial<RecruitingEmailPreview>

export type RecruitingAcceptActionPayload = {
  final_department?: string | null
  override_reason?: string
}

export type RecruitingMarkInterviewedActionPayload = {
  interviewed_at?: string
}

export type RecruitingMessageDispatch = { id: string; state: 'sent' | 'queued' | 'failed'; error?: string }

export type RecruitingBulkItemResult = {
  id: string
  ok: boolean
  error?: string
  message?: string
  /** Reject only: what happened to the rejection email. */
  email?: RecruitingMessageDispatch | null
  /** mark_potential only: false when it was already marked by the viewer. */
  changed?: boolean
}

export type RecruitingBulkResponse = {
  ok: true
  action: 'reject' | 'mark_potential'
  results: RecruitingBulkItemResult[]
  succeeded: number
  failed: number
}
