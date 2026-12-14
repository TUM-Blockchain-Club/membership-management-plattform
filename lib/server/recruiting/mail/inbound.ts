import 'server-only'

// Reply tracking for the recruiting@ Google Group. The group has one extra member, a Mailgun
// receiving address; a Mailgun route stores what arrives there and notifies
// /api/recruiting/mail/inbound (docs/maintenance/recruiting-email-setup.md). Only headers are used:
// From, To, Cc, Date, Message-ID, In-Reply-To, References and the Google Groups sender headers.
// Bodies and attachments are never read, stored or logged.
//
//   * applicant → group                     an inbound reply (stops follow-ups)
//   * board member (@<group domain>, or "as" the group) → applicant, group in Cc ("Reply all")
//                                                                           an outbound reply
//   * the group's copy of a platform email (X-TBC-Recruiting-Message)          ignored
import { createHmac, timingSafeEqual } from 'node:crypto'
import { getRecruitingMailbox, mailboxDomain } from './config'
import { OUTBOX_HEADER } from './dispatch'
import { isMessageId, parseEmailAddress, parseEmailAddresses, parseMessageIds } from './mime'
import { recordMailMessage, threadForMessageIds } from './store'

/** Signed notifications older than this are refused (Mailgun retries for about 8 hours). */
const MAX_SIGNATURE_AGE_SECONDS = 24 * 3600

export type MailgunSignature = { timestamp: string; token: string; signature: string }

/** Mailgun's webhook signature: hex HMAC-SHA256 of timestamp + token with the signing key. */
export function verifyMailgunSignature(signingKey: string, value: MailgunSignature, now = Date.now()): boolean {
  const { timestamp, token, signature } = value
  if (!/^\d{1,12}$/.test(timestamp) || !token || token.length > 200 || !/^[0-9a-f]{64}$/i.test(signature)) return false
  if (Math.abs(now / 1000 - Number(timestamp)) > MAX_SIGNATURE_AGE_SECONDS) return false
  const expected = createHmac('sha256', signingKey).update(timestamp + token).digest()
  return timingSafeEqual(expected, Buffer.from(signature, 'hex'))
}

export type HeaderList = [string, string][]

/** Mailgun's `message-headers` field: a JSON list of [name, value] pairs. */
export function parseHeaderList(raw: string | null | undefined): HeaderList | null {
  if (!raw) return null
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return null
    return parsed.filter((pair): pair is [string, string] =>
      Array.isArray(pair) && pair.length === 2 && typeof pair[0] === 'string' && typeof pair[1] === 'string')
  } catch {
    return null
  }
}

const header = (headers: HeaderList, name: string) => headers.find(([key]) => key.toLowerCase() === name.toLowerCase())?.[1] ?? null

/**
 * When the message reached Mailgun: the date of the newest Received header (added by Mailgun's own
 * server, so its clock), else the notification timestamp, else the sender's Date header (their
 * clock, so never later than now). The sender's clock alone could put a reply before our email.
 */
function receivedAt(headers: HeaderList, timestamp?: string | null): string {
  const received = headers.find(([key]) => key.toLowerCase() === 'received')?.[1]
  const fromReceived = received ? Date.parse(received.slice(received.lastIndexOf(';') + 1).trim()) : NaN
  if (Number.isFinite(fromReceived)) return new Date(fromReceived).toISOString()
  const stamp = Number(timestamp) * 1000
  if (Number.isFinite(stamp) && stamp > 0) return new Date(stamp).toISOString()
  const dateHeader = Date.parse(header(headers, 'Date') ?? '')
  return new Date(Number.isFinite(dateHeader) ? Math.min(dateHeader, Date.now()) : Date.now()).toISOString()
}

export type InboundClassification =
  | { kind: 'ignore'; reason: 'own_copy' | 'no_message_id' | 'spam' | 'no_counterpart' }
  | {
    kind: 'record'; direction: 'in' | 'out'; messageId: string; counterpart: string; from: string | null
    to: string | null; at: string; references: string[]
  }

/** Decides what one message seen in the group is, from its headers alone (no database). */
export function classifyInbound(headers: HeaderList, mailbox: string, timestamp?: string | null): InboundClassification {
  if (header(headers, OUTBOX_HEADER)) return { kind: 'ignore', reason: 'own_copy' }
  const messageId = header(headers, 'Message-ID')?.trim() ?? ''
  if (!isMessageId(messageId)) return { kind: 'ignore', reason: 'no_message_id' }
  if (/^yes\b/i.test(header(headers, 'X-Mailgun-Sflag') ?? '')) return { kind: 'ignore', reason: 'spam' }

  // Google Groups may rewrite From to the group ("'Jane' via Recruiting <recruiting@…>") and keeps
  // the real author in X-Original-Sender (and Reply-To).
  const from = parseEmailAddress(header(headers, 'From'))
  const author = parseEmailAddress(header(headers, 'X-Original-Sender'))
    ?? (from === mailbox ? parseEmailAddress(header(headers, 'Reply-To')) ?? from : from)
  if (!author) return { kind: 'ignore', reason: 'no_counterpart' }

  const domain = `@${mailboxDomain(mailbox)}`
  // The board: a club address, or the group itself (a member using Gmail's "Send mail as").
  const outbound = author === mailbox || author.endsWith(domain)
  let counterpart = author
  if (outbound) {
    const recipients = [...parseEmailAddresses(header(headers, 'To')), ...parseEmailAddresses(header(headers, 'Cc'))]
    const external = recipients.find((address) => address !== mailbox && !address.endsWith(domain))
    if (!external) return { kind: 'ignore', reason: 'no_counterpart' }
    counterpart = external
  }

  const at = receivedAt(headers, timestamp)
  const references = [...parseMessageIds(header(headers, 'References')), ...parseMessageIds(header(headers, 'In-Reply-To'))]
  return {
    kind: 'record', direction: outbound ? 'out' : 'in', messageId, counterpart, from: author,
    to: outbound ? counterpart : mailbox, at, references: [...new Set(references)],
  }
}

export type InboundResult = { ok: true; status: 'ignored' | 'recorded' | 'duplicate' | 'unmatched'; reason?: string }

/** Records one notification. Throws on database errors, so the route answers 500 and Mailgun retries. */
export async function handleInbound(headers: HeaderList, timestamp?: string | null): Promise<InboundResult> {
  const mailbox = getRecruitingMailbox()
  const message = classifyInbound(headers, mailbox, timestamp)
  if (message.kind === 'ignore') return { ok: true, status: 'ignored', reason: message.reason }
  // The thread of the newest of our messages this one refers to; else the conversation's root.
  const threadId = await threadForMessageIds([...message.references].reverse())
    ?? message.references[0] ?? message.messageId
  const result = await recordMailMessage({
    gmailMessageId: message.messageId, gmailThreadId: threadId, direction: message.direction,
    counterpartEmail: message.counterpart, fromEmail: message.from, toEmail: message.to,
    rfcMessageId: message.messageId, at: message.at,
  })
  if (!result.ok) throw new Error(`record message failed: ${result.error ?? 'unknown'}`)
  return { ok: true, status: result.status ?? 'recorded' }
}
