import 'server-only'

// Outbox sender (plan 10.2, contracts §3.2). `dispatchMessage` sends one queued message right
// after a pipeline action; `processOutbox` is the per-minute cron. Both claim rows with
// `recruiting_claim_messages` (FOR UPDATE SKIP LOCKED), so concurrent callers never send the same
// message twice. Neither ever throws.
import type { RecruitingTemplateKey } from '@/lib/recruiting/constants'
import type { RecruitingEmailTemplateRow } from '@/lib/recruiting/types'
import { findMissingVariables, renderEmail } from '@/lib/recruiting/templates'
import { claimMessages, getRecruitingDb, markMessageFailed, markMessageSent } from '../db'
import { getDispatchConfig, getMailConfig, isPlainEmail, type MailConfig } from './config'
import { GmailApiError, gmailGetMetadata, gmailListByLabel, gmailSend, headerValue } from './gmail'
import { buildMimeMessage, isMessageId, toGmailRaw } from './mime'
import { cancelMessage, getMessageState, isGmailSyncCurrent, setRfcMessageId, type MailMessageRow } from './store'

export type DispatchResult = { ok: boolean; error?: string }

/** Header carrying our message id: lets a retry detect that a previous attempt already went out. */
export const OUTBOX_HEADER = 'X-TBC-Recruiting-Message'

const FOLLOW_UP_PARENTS: Partial<Record<RecruitingTemplateKey, RecruitingTemplateKey[]>> = {
  interview_invite_follow_up: ['interview_invite', 'interview_invite_follow_up'],
  acceptance_follow_up: ['acceptance', 'acceptance_follow_up'],
}

export function isTemplateEligibleForApplication(
  templateKey: RecruitingTemplateKey,
  application: Pick<ApplicationForMail, 'stage' | 'outcome'>,
): boolean {
  switch (templateKey) {
    case 'interview_invite':
    case 'interview_invite_follow_up':
      return application.outcome === null && application.stage === 'invited'
    case 'acceptance':
    case 'acceptance_follow_up':
      return application.outcome === 'accepted'
    case 'rejection':
      return application.outcome === 'rejected'
    case 'application_received':
      return application.outcome === null
    case 'withdrawal_confirmed':
      return application.outcome === 'withdrawn'
  }
}

type ApplicationForMail = {
  id: string
  cycle_id: string
  email: string
  full_name: string
  stage: string
  outcome: string | null
  last_inbound_at: string | null
}

type ThreadMessage = {
  id: string
  template_key: string | null
  subject: string | null
  gmail_thread_id: string | null
  rfc_message_id: string | null
  sent_at: string | null
  received_at: string | null
  created_at: string
}

/** A reason that retrying cannot fix: the message is cancelled (`failed`) right away. */
class PermanentError extends Error {}

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error)).slice(0, 500)

function isPermanent(error: unknown): boolean {
  if (error instanceof PermanentError) return true
  // 400 from Gmail = the message itself is unacceptable (bad recipient, malformed raw).
  if (error instanceof GmailApiError) return error.status === 400
  // Everything else (OAuth not ready, 5xx, timeouts, database) is retried with backoff.
  return false
}

async function loadTemplate(key: string): Promise<RecruitingEmailTemplateRow | null> {
  const { data, error } = await getRecruitingDb().from('recruiting_email_templates').select('key, subject, body_md, updated_by, updated_at').eq('key', key).maybeSingle()
  if (error) throw new Error(`template lookup failed: ${error.message}`)
  return data as RecruitingEmailTemplateRow | null
}

async function loadApplication(id: string): Promise<ApplicationForMail | null> {
  const { data, error } = await getRecruitingDb().from('recruiting_applications')
    .select('id, cycle_id, email, full_name, stage, outcome, last_inbound_at').eq('id', id).maybeSingle()
  if (error) throw new Error(`application lookup failed: ${error.message}`)
  return data as ApplicationForMail | null
}

const messageTime = (message: ThreadMessage) => Date.parse(message.sent_at ?? message.received_at ?? message.created_at)

type Threading = { threadId: string; subject: string; inReplyTo: string | null; references: string[] }

/** Follow-ups continue the Gmail thread of the email they follow up. */
async function findThreading(message: MailMessageRow): Promise<Threading | null> {
  const parents = message.template_key ? FOLLOW_UP_PARENTS[message.template_key] : undefined
  if (!parents) return null
  const { data, error } = await getRecruitingDb().from('recruiting_messages')
    .select('id, template_key, subject, gmail_thread_id, rfc_message_id, sent_at, received_at, created_at')
    .eq('application_id', message.application_id)
    .not('gmail_thread_id', 'is', null)
  if (error) throw new Error(`thread lookup failed: ${error.message}`)
  const rows = ((data ?? []) as ThreadMessage[]).filter((row) => row.id !== message.id)
  const parent = rows
    .filter((row) => row.template_key && parents.includes(row.template_key as RecruitingTemplateKey) && row.sent_at)
    .sort((a, b) => messageTime(b) - messageTime(a))[0]
  if (!parent?.gmail_thread_id) return null
  const thread = rows.filter((row) => row.gmail_thread_id === parent.gmail_thread_id).sort((a, b) => messageTime(a) - messageTime(b))
  const ids = thread.map((row) => row.rfc_message_id).filter(isMessageId)
  // Gmail only keeps a message in a thread when the subject matches: reuse the thread's subject.
  const root = thread.find((row) => row.subject)?.subject ?? parent.subject ?? ''
  const subject = /^re:/i.test(root) ? root : `Re: ${root}`
  return { threadId: parent.gmail_thread_id, subject, inReplyTo: ids.at(-1) ?? null, references: ids }
}

/** After an uncertain earlier attempt: was this message already sent? (metadata scope: list SENT, read one header) */
async function findAlreadySent(config: MailConfig, messageId: string): Promise<{ id: string; threadId: string } | null> {
  const list = await gmailListByLabel(config, 'SENT', 50)
  for (const candidate of list.messages ?? []) {
    const metadata = await gmailGetMetadata(config, candidate.id, [OUTBOX_HEADER])
    if (headerValue(metadata, OUTBOX_HEADER)?.trim() === messageId) return { id: metadata.id, threadId: metadata.threadId }
  }
  return null
}

async function fetchRfcMessageId(config: MailConfig, gmailId: string): Promise<string | null> {
  try {
    const metadata = await gmailGetMetadata(config, gmailId, ['Message-ID'])
    const value = headerValue(metadata, 'Message-ID')?.trim() ?? null
    return isMessageId(value) ? value : null
  } catch (error) {
    console.warn('[recruiting-mail] could not read Message-ID after send', { error: errorText(error) })
    return null
  }
}

async function sendClaimed(config: MailConfig, message: MailMessageRow): Promise<DispatchResult> {
  try {
    if (message.direction !== 'out' || !message.template_key) throw new PermanentError('no_template')
    const [template, application] = await Promise.all([loadTemplate(message.template_key), loadApplication(message.application_id)])
    if (!template) throw new PermanentError('template_not_found')
    if (!application) throw new PermanentError('application_not_found')

    if (FOLLOW_UP_PARENTS[message.template_key]) {
      if (!await isGmailSyncCurrent()) throw new Error('gmail_sync_stale')
      const stillDue = isTemplateEligibleForApplication(message.template_key, application)
      const replied = application.last_inbound_at && Date.parse(application.last_inbound_at) >= Date.parse(message.created_at)
      if (!stillDue || replied) throw new PermanentError('follow_up_obsolete')
    } else if (!isTemplateEligibleForApplication(message.template_key, application)) {
      throw new PermanentError('message_obsolete')
    }

    const variables = { ...((message.variables ?? {}) as Record<string, string>) }
    if (config.previewRecipient && message.template_key === 'application_received' && variables.withdraw_link) {
      const link = new URL(variables.withdraw_link)
      link.host = 'website-git-feat-recruiting-tumblockchains-projects.vercel.app'
      variables.withdraw_link = link.toString()
    }
    const missing = findMissingVariables(template, variables, message.template_key)
    if (missing.length) throw new PermanentError(`missing_variable:${missing.join(',')}`)
    const rendered = renderEmail(template, variables)
    const to = (message.to_email ?? application.email ?? '').trim()
    if (config.previewRecipient && (to.toLowerCase() !== config.previewRecipient ||
        application.email.trim().toLowerCase() !== config.previewRecipient)) throw new PermanentError('preview_recipient_mismatch')
    if (!isPlainEmail(to)) throw new PermanentError('invalid_recipient')

    const threading = await findThreading(message)
    const subject = threading?.subject ?? rendered.subject
    const raw = toGmailRaw(buildMimeMessage({
      from: { email: config.mailbox, name: 'TUM Blockchain Club' },
      to: { email: to, name: application.full_name },
      replyTo: config.mailbox,
      subject,
      text: rendered.text,
      html: rendered.html,
      inReplyTo: threading?.inReplyTo ?? null,
      references: threading?.references ?? [],
      extraHeaders: { [OUTBOX_HEADER]: message.id },
    }))

    const previous = message.attempts > 1 ? await findAlreadySent(config, message.id) : null
    const sent = previous ?? await gmailSend(config, raw, threading?.threadId ?? null)
    const rfcMessageId = await fetchRfcMessageId(config, sent.id)
    const marked = await markMessageSent({
      id: message.id, gmailMessageId: sent.id, gmailThreadId: sent.threadId, subject,
      html: rendered.html, text: rendered.text, fromEmail: config.mailbox,
    })
    if (!marked.ok) {
      // Someone else re-claimed it after 15 minutes; the email did go out.
      console.warn('[recruiting-mail] sent but could not mark sent', { messageId: message.id, error: marked.error })
      return { ok: true }
    }
    if (rfcMessageId) await setRfcMessageId(message.id, rfcMessageId).catch((error) => console.warn('[recruiting-mail] rfc id not stored', { error: errorText(error) }))
    return { ok: true }
  } catch (error) {
    const reason = errorText(error)
    console.warn('[recruiting-mail] send failed', { messageId: message.id, template: message.template_key, attempts: message.attempts, error: reason })
    try {
      if (isPermanent(error)) await cancelMessage(message.id, reason)
      else await markMessageFailed(message.id, reason)
    } catch (markError) {
      console.error('[recruiting-mail] could not record failure', { messageId: message.id, error: errorText(markError) })
    }
    return { ok: false, error: reason }
  }
}

/** Sends one queued message now. `{ ok: true }` once it is sent (also if it was sent already). */
export async function dispatchMessage(messageId: string): Promise<DispatchResult> {
  try {
    const config = getDispatchConfig()
    if (!config.ok) return { ok: false, error: 'not_configured' }
    if (config.config.previewRecipient) {
      // Check before claiming so a preview never interferes with another recipient's mail.
      const { data, error } = await getRecruitingDb().from('recruiting_messages')
        .select('to_email, application_id').eq('id', messageId).eq('direction', 'out').maybeSingle()
      if (error) throw new Error('Preview recipient lookup failed')
      const application = data && await loadApplication(data.application_id)
      if (!application || application.email.trim().toLowerCase() !== config.config.previewRecipient ||
          data?.to_email?.trim().toLowerCase() !== config.config.previewRecipient) {
        return { ok: false, error: 'preview_recipient_mismatch' }
      }
    }
    const [message] = (await claimMessages(1, messageId)) as MailMessageRow[]
    if (!message) {
      const state = await getMessageState(messageId)
      if (state === 'sent') return { ok: true }
      return { ok: false, error: state ? `not_claimable:${state}` : 'not_found' }
    }
    return await sendClaimed(config.config, message)
  } catch (error) {
    console.error('[recruiting-mail] dispatch failed', { messageId, error: errorText(error) })
    return { ok: false, error: errorText(error) }
  }
}

export type OutboxResult = { ok: boolean; processed: number; sent: number; failed: number; error?: string }

/** Cron: claims up to `limit` due messages and sends them one after another. */
export async function processOutbox(limit = 10): Promise<OutboxResult> {
  try {
    const config = getMailConfig()
    if (!config.ok) return { ok: false, processed: 0, sent: 0, failed: 0, error: 'not_configured' }
    const messages = (await claimMessages(limit)) as MailMessageRow[]
    let sent = 0
    for (const message of messages) {
      if ((await sendClaimed(config.config, message)).ok) sent += 1
    }
    return { ok: true, processed: messages.length, sent, failed: messages.length - sent }
  } catch (error) {
    console.error('[recruiting-mail] outbox run failed', { error: errorText(error) })
    return { ok: false, processed: 0, sent: 0, failed: 0, error: errorText(error) }
  }
}
