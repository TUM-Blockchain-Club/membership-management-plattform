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

export const recordGmailMessage = (args: {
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

export type GmailSyncState = { history_id: string | null; last_error: string | null; synced_at: string | null }

export async function getGmailSyncState(): Promise<GmailSyncState> {
  const { data, error } = await getRecruitingDb().from('recruiting_gmail_sync').select('history_id, last_error, synced_at').eq('id', true).maybeSingle()
  if (error) throw new RecruitingDbError(`getGmailSyncState failed: ${error.message}`, error.code)
  return (data as GmailSyncState | null) ?? { history_id: null, last_error: null, synced_at: null }
}

export async function isGmailSyncCurrent() {
  const state = await getGmailSyncState()
  return Boolean(state.history_id && !state.last_error && state.synced_at &&
    Date.parse(state.synced_at) >= Date.now() - 3 * 60_000)
}

export async function saveGmailSyncState(historyId: string | null, lastError: string | null) {
  const now = new Date().toISOString()
  const values: Record<string, unknown> = { id: true, last_error: lastError, updated_at: now }
  if (historyId) values.history_id = historyId
  if (!lastError) values.synced_at = now
  const { error } = await getRecruitingDb().from('recruiting_gmail_sync').upsert(values, { onConflict: 'id' })
  if (error) throw new RecruitingDbError(`saveGmailSyncState failed: ${error.message}`, error.code)
}

export async function knownGmailMessageIds(ids: string[]): Promise<Set<string>> {
  if (!ids.length) return new Set()
  const { data, error } = await getRecruitingDb().from('recruiting_messages').select('gmail_message_id').in('gmail_message_id', ids)
  if (error) throw new RecruitingDbError(`knownGmailMessageIds failed: ${error.message}`, error.code)
  return new Set(((data ?? []) as { gmail_message_id: string }[]).map((row) => row.gmail_message_id))
}
