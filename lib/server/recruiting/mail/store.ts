import 'server-only'

// Database access for the email engine: typed wrappers for supabase/recruiting_e4_mail.sql and
// the few direct service-role reads/writes the contracts allow (contracts §3.2).
import { getRecruitingDb, RecruitingDbError, type RecruitingDbClient } from '../db'
import type { RecruitingMessageRow } from '@/lib/recruiting/types'

export type MailMessageRow = RecruitingMessageRow & { rfc_message_id?: string | null }

async function rpc<T>(name: string, args: Record<string, unknown>, db: RecruitingDbClient = getRecruitingDb()): Promise<T> {
  const { data, error } = await db.rpc(name, args)
  if (error) throw new RecruitingDbError(`${name} failed: ${error.message}`, error.code)
  return data as T
}

export type RecordMessageResult = { ok: boolean; status?: 'recorded' | 'duplicate' | 'unmatched'; application_id?: string; error?: string }

/**
 * Records a message seen in recruiting@ (the `gmail_*` columns keep their original names; they hold
 * the RFC Message-ID and the thread id now). Matches the application by thread, then by sender.
 */
export const recordMailMessage = (args: {
  gmailMessageId: string; gmailThreadId: string; direction: 'in' | 'out'; counterpartEmail: string | null;
  fromEmail: string | null; toEmail: string | null; rfcMessageId: string | null; at: string
}) => rpc<RecordMessageResult>('recruiting_mail_record_message', {
  p_gmail_message_id: args.gmailMessageId, p_gmail_thread_id: args.gmailThreadId, p_direction: args.direction,
  p_counterpart_email: args.counterpartEmail, p_from_email: args.fromEmail, p_to_email: args.toEmail,
  p_rfc_message_id: args.rfcMessageId, p_at: args.at,
})

export type QueueFollowUpsResult = {
  ok: boolean; queued: { application_id: string; message_id: string }[]; unresponsive: string[]; stopped: number
}

export const queueFollowUps = (now: Date, limit = 50) =>
  rpc<QueueFollowUpsResult>('recruiting_mail_queue_follow_ups', { p_now: now.toISOString(), p_limit: limit })

export const cancelMessage = (id: string, reason: string) =>
  rpc<{ ok: boolean; state?: string; error?: string }>('recruiting_mail_cancel_message', { p_id: id, p_reason: reason })

export const retryMessage = (actorMemberId: number, applicationId: string, messageId: string) =>
  rpc<{ ok: boolean; state?: 'queued'; error?: string }>('recruiting_mail_retry_message', {
    p_actor_member_id: actorMemberId, p_application_id: applicationId, p_message_id: messageId,
  })

export const setCvStatus = (applicationId: string, expectedPath: string, status: 'ok' | 'invalid' | 'missing', cvPath: string | null) =>
  rpc<{ ok: boolean; changed?: boolean; error?: string }>('recruiting_mail_set_cv_status', {
    p_application_id: applicationId, p_expected_path: expectedPath, p_status: status, p_cv_path: cvPath,
  })

export const staleIncomingCvs = (limit = 100) =>
  rpc<string[] | { recruiting_mail_stale_incoming_cvs: string }[]>('recruiting_mail_stale_incoming_cvs', { p_limit: limit })
    .then((rows) => (rows ?? []).map((row) => (typeof row === 'string' ? row : row.recruiting_mail_stale_incoming_cvs)))

export async function setRfcMessageId(messageId: string, rfcMessageId: string) {
  const { error } = await getRecruitingDb().from('recruiting_messages').update({ rfc_message_id: rfcMessageId }).eq('id', messageId)
  if (error) throw new RecruitingDbError(`setRfcMessageId failed: ${error.message}`, error.code)
}

export async function getMessageState(messageId: string): Promise<string | null> {
  const { data, error } = await getRecruitingDb().from('recruiting_messages').select('state').eq('id', messageId).maybeSingle()
  if (error) throw new RecruitingDbError(`getMessageState failed: ${error.message}`, error.code)
  return (data as { state: string } | null)?.state ?? null
}

/** Thread id of the first of our recorded messages whose Message-ID appears in `rfcMessageIds`. */
export async function threadForMessageIds(rfcMessageIds: string[]): Promise<string | null> {
  if (!rfcMessageIds.length) return null
  const { data, error } = await getRecruitingDb().from('recruiting_messages')
    .select('gmail_thread_id, rfc_message_id').in('rfc_message_id', rfcMessageIds.slice(-50)).not('gmail_thread_id', 'is', null)
  if (error) throw new RecruitingDbError(`threadForMessageIds failed: ${error.message}`, error.code)
  const rows = (data ?? []) as { gmail_thread_id: string; rfc_message_id: string }[]
  for (const id of rfcMessageIds) {
    const row = rows.find((candidate) => candidate.rfc_message_id === id)
    if (row) return row.gmail_thread_id
  }
  return null
}
