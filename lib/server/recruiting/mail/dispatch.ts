import 'server-only'

// Outbox sender (plan 10.2, contracts §3.2). `dispatchMessage` sends one queued message right
// after a pipeline action; `processOutbox` is the per-minute cron. Both claim rows with
// `recruiting_claim_messages` (FOR UPDATE SKIP LOCKED), so concurrent callers never send the same
// message twice. Neither ever throws.
import type { RecruitingTemplateKey } from '@/lib/recruiting/constants'
import type { RecruitingEmailTemplateRow } from '@/lib/recruiting/types'
import { findMissingVariables, renderEmail } from '@/lib/recruiting/templates'
import { claimMessages, getRecruitingDb, markMessageFailed, markMessageSent } from '../db'
import { getMailConfig, isPlainEmail, type MailConfig } from './config'
import { MailgunApiError, mailgunSendMime, mailgunWasAccepted } from './mailgun'
import { buildMimeMessage, isMessageId } from './mime'
import { cancelMessage, getMessageState, setRfcMessageId, type MailMessageRow } from './store'

export type DispatchResult = { ok: boolean; error?: string }

/** Header carrying our message id: marks the group's copy of a platform email as our own when it comes back inbound. */
export const OUTBOX_HEADER = 'X-TBC-Recruiting-Message'

const FOLLOW_UP_PARENTS: Partial<Record<RecruitingTemplateKey, RecruitingTemplateKey[]>> = {
  interview_invite_follow_up: ['interview_invite', 'interview_invite_follow_up'],
  acceptance_follow_up: ['acceptance', 'acceptance_follow_up'],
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
  // 400 from Mailgun = the message itself is unacceptable (bad recipient, malformed MIME).
  if (error instanceof MailgunApiError) return error.status === 400
  // Everything else (auth/delegation not ready, 5xx, timeouts, database) is retried with backoff.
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

/** Follow-ups continue the thread (In-Reply-To/References) of the email they follow up. */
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
  // Mail clients group by subject too: reuse the thread's subject.
  const root = thread.find((row) => row.subject)?.subject ?? parent.subject ?? ''
  const subject = /^re:/i.test(root) ? root : `Re: ${root}`
  return { threadId: parent.gmail_thread_id, subject, inReplyTo: ids.at(-1) ?? null, references: ids }
}

/**
 * Our Message-ID for a queued message: fixed before the first attempt, so a retry can ask Mailgun
 * whether an earlier, uncertain attempt already went out. It is also the message's provider id
 * (`gmail_message_id`) and, for a new conversation, the thread id.
 */
export const outboxMessageId = (config: MailConfig, messageId: string) => `<recruiting.${messageId}@${config.mailgunDomain}>`

async function sendClaimed(config: MailConfig, message: MailMessageRow): Promise<DispatchResult> {
  try {
    if (message.direction !== 'out' || !message.template_key) throw new PermanentError('no_template')
    const [template, application] = await Promise.all([loadTemplate(message.template_key), loadApplication(message.application_id)])
    if (!template) throw new PermanentError('template_not_found')
    if (!application) throw new PermanentError('application_not_found')

    if (FOLLOW_UP_PARENTS[message.template_key]) {
      const stillDue = message.template_key === 'acceptance_follow_up'
        ? application.outcome === 'accepted'
        : application.outcome === null && application.stage === 'invited'
      const replied = application.last_inbound_at && Date.parse(application.last_inbound_at) >= Date.parse(message.created_at)
      if (!stillDue || replied) throw new PermanentError('follow_up_obsolete')
    }

    const variables = (message.variables ?? {}) as Record<string, string>
    const missing = findMissingVariables(template, variables, message.template_key)
    if (missing.length) throw new PermanentError(`missing_variable:${missing.join(',')}`)
    const rendered = renderEmail(template, variables)
    const to = (message.to_email ?? application.email ?? '').trim()
    if (!isPlainEmail(to)) throw new PermanentError('invalid_recipient')

    const threading = await findThreading(message)
    const subject = threading?.subject ?? rendered.subject
    const rfcMessageId = outboxMessageId(config, message.id)
    const mime = buildMimeMessage({
      from: { email: config.mailbox, name: 'TUM Blockchain Club' },
      to: { email: to, name: application.full_name },
      replyTo: config.mailbox,
      subject,
      messageId: rfcMessageId,
      text: rendered.text,
      html: rendered.html,
      inReplyTo: threading?.inReplyTo ?? null,
      references: threading?.references ?? [],
      extraHeaders: { [OUTBOX_HEADER]: message.id },
    })

    const alreadySent = message.attempts > 1 && await mailgunWasAccepted(config, rfcMessageId)
    // The group is a second envelope recipient (not a visible Cc): the board sees every email in
    // recruiting@, and the applicant only sees the club's address.
    const sent = alreadySent ? { id: rfcMessageId } : await mailgunSendMime(config, [to, config.mailbox], mime)
    const providerId = isMessageId(sent.id) ? sent.id : rfcMessageId
    const marked = await markMessageSent({
      id: message.id, gmailMessageId: providerId, gmailThreadId: threading?.threadId ?? providerId, subject,
      html: rendered.html, text: rendered.text, fromEmail: config.mailbox,
    })
    if (!marked.ok) {
      // Someone else re-claimed it after 15 minutes; the email did go out.
      console.warn('[recruiting-mail] sent but could not mark sent', { messageId: message.id, error: marked.error })
      return { ok: true }
    }
    await setRfcMessageId(message.id, providerId).catch((error) => console.warn('[recruiting-mail] rfc id not stored', { error: errorText(error) }))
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

/** Sends one queued message now through Mailgun. `{ ok: true }` once it is sent (also if it was sent already). */
export async function dispatchMessage(messageId: string): Promise<DispatchResult> {
  try {
    const config = getMailConfig()
    if (!config.ok) return { ok: false, error: 'not_configured' }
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
