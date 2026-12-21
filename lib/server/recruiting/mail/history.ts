import 'server-only'

// Email history for the side panel (GET /api/recruiting/applications/[id]/messages).
// No bodies: inbound mail has none stored, outbound HTML/variables stay server-side.
import type { RecruitingDbClient } from '../db'
import type { RecruitingMailDeliveryStatus, RecruitingMessageRow } from '@/lib/recruiting/types'
import type { RecruitingIndicatorInput } from '@/lib/recruiting/indicators'
import { getMailDeliveryStatus, getRecruitingMailbox } from './config'

export type RecruitingHistoryMessage = Omit<RecruitingMessageRow, 'body_html' | 'body_text' | 'variables' | 'to_email' | 'from_email'> & {
  follow_up_number: number | null
}

export type RecruitingHistoryApplication = RecruitingIndicatorInput & {
  id: string
  /** For the Google Groups search link. */
  email: string
  gmail_thread_id: string | null
  follow_up_count: number
  next_follow_up_at: string | null
  automation_enabled: boolean
}

export type RecruitingMessagesResponse = {
  ok: true
  mailbox: string
  mail_delivery: RecruitingMailDeliveryStatus
  application: RecruitingHistoryApplication
  messages: RecruitingHistoryMessage[]
}

const MESSAGE_COLUMNS = 'id, cycle_id, application_id, direction, template_key, variables, subject, triggered_by_member_id, state, attempts, next_attempt_at, claimed_at, last_error, gmail_message_id, gmail_thread_id, sent_at, received_at, created_at, updated_at'
const APPLICATION_COLUMNS = 'id, cycle_id, email, stage, outcome, submitted_at, interview_at, last_outbound_at, last_inbound_at, unresponsive_at, gmail_thread_id, follow_up_count, next_follow_up_at'

const time = (message: { sent_at: string | null; received_at: string | null; created_at: string }) =>
  Date.parse(message.sent_at ?? message.received_at ?? message.created_at)

export async function listApplicationMessages(db: RecruitingDbClient, applicationId: string): Promise<RecruitingMessagesResponse | null> {
  const { data: app, error: appError } = await db.from('recruiting_applications').select(APPLICATION_COLUMNS).eq('id', applicationId).maybeSingle()
  if (appError) throw new Error(appError.message)
  if (!app) return null
  const application = app as Omit<RecruitingHistoryApplication, 'review_count' | 'automation_enabled'> & { cycle_id: string }
  const [messages, reviews, cycle] = await Promise.all([
    db.from('recruiting_messages').select(MESSAGE_COLUMNS).eq('application_id', applicationId).order('created_at'),
    db.from('recruiting_reviews').select('id', { count: 'exact', head: true }).eq('application_id', applicationId).eq('kind', 'board').eq('state', 'submitted'),
    db.from('recruiting_cycles').select('automation_enabled').eq('id', application.cycle_id).maybeSingle(),
  ])
  if (messages.error) throw new Error(messages.error.message)
  const rows = ((messages.data ?? []) as (RecruitingHistoryMessage & { variables?: Record<string, string> })[]).map(({ variables, ...row }) => {
    const number = Number(variables?.follow_up_number)
    return { ...row, follow_up_number: Number.isInteger(number) && number > 0 ? number : null }
  })
  rows.sort((a, b) => time(a) - time(b))
  const initialTemplateKey =
    application.outcome === null && application.stage === 'invited'
      ? 'interview_invite'
      : application.outcome === 'accepted'
        ? 'acceptance'
        : null
  const initialMessageSent =
    initialTemplateKey !== null &&
    rows.some((row) => row.direction === 'out' && row.template_key === initialTemplateKey && row.state === 'sent')
  const { cycle_id: _cycleId, ...rest } = application
  void _cycleId
  return {
    ok: true,
    mailbox: getRecruitingMailbox(),
    mail_delivery: getMailDeliveryStatus(),
    application: {
      ...rest,
      next_follow_up_at: initialMessageSent ? rest.next_follow_up_at : null,
      review_count: reviews.count ?? 0,
      automation_enabled: Boolean((cycle.data as { automation_enabled?: boolean } | null)?.automation_enabled),
    },
    messages: rows,
  }
}
