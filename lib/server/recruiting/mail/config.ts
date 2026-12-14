import 'server-only'

// Mail configuration from the environment (docs/maintenance/recruiting-email-setup.md).
// recruiting@ is a Google Group: the platform sends through Mailgun (the same account and domain as
// the newsletter) and learns about replies from a Mailgun route the group forwards to.
// Missing or broken configuration is a `not_configured` result, never an exception.

export const DEFAULT_RECRUITING_MAILBOX = 'recruiting@tum-blockchain.com'
export const DEFAULT_MAILGUN_DOMAIN = 'mg.tum-blockchain.com'

export type MailConfig = {
  /** The Google Group address: From, Reply-To and copy recipient of every email. */
  mailbox: string
  mailgunApiKey: string
  mailgunDomain: string
  mailgunApiBase: string
}

export type MailConfigResult = { ok: true; config: MailConfig } | { ok: false; error: 'not_configured'; reason: string }

const EMAIL = /^[^\s@<>"(),;:\\[\]]+@[^\s@<>"(),;:\\[\]]+\.[^\s@<>"(),;:\\[\]]+$/
const DOMAIN = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/

export function isPlainEmail(value: string): boolean {
  return value.length <= 254 && EMAIL.test(value)
}

/** The group address (also needed by the UI for the Google Groups link). */
export function getRecruitingMailbox(env: NodeJS.ProcessEnv = process.env): string {
  const value = env.RECRUITING_MAILBOX?.trim().toLowerCase()
  return value && isPlainEmail(value) ? value : DEFAULT_RECRUITING_MAILBOX
}

/** The domain part of the group address: mail from it (other than the group itself) is the board. */
export const mailboxDomain = (mailbox: string) => mailbox.slice(mailbox.lastIndexOf('@') + 1)

function httpUrl(value: string | undefined, fallback: string): string | null {
  const text = value?.trim() || fallback
  try {
    const url = new URL(text)
    return url.protocol === 'https:' || url.protocol === 'http:' ? text.replace(/\/+$/, '') : null
  } catch {
    return null
  }
}

export function getMailConfig(env: NodeJS.ProcessEnv = process.env): MailConfigResult {
  const mailgunApiKey = env.MAILGUN_API_KEY?.trim()
  if (!mailgunApiKey) return { ok: false, error: 'not_configured', reason: 'MAILGUN_API_KEY is not set' }
  const mailgunDomain = (env.MAILGUN_DOMAIN?.trim() || DEFAULT_MAILGUN_DOMAIN).toLowerCase()
  if (!DOMAIN.test(mailgunDomain)) return { ok: false, error: 'not_configured', reason: 'MAILGUN_DOMAIN is invalid' }
  const regionBase = (env.MAILGUN_REGION?.trim() || 'eu') === 'eu' ? 'https://api.eu.mailgun.net' : 'https://api.mailgun.net'
  // RECRUITING_MAILGUN_API_BASE is test-only (points at tests/helpers/fake-mailgun.mjs).
  const mailgunApiBase = httpUrl(env.RECRUITING_MAILGUN_API_BASE, regionBase)
  if (!mailgunApiBase) return { ok: false, error: 'not_configured', reason: 'RECRUITING_MAILGUN_API_BASE is invalid' }
  return { ok: true, config: { mailbox: getRecruitingMailbox(env), mailgunApiKey, mailgunDomain, mailgunApiBase } }
}

/** Key Mailgun signs webhook and route notifications with (Mailgun → Sending → Webhooks). */
export function getMailgunSigningKey(env: NodeJS.ProcessEnv = process.env): string | null {
  return env.MAILGUN_WEBHOOK_SIGNING_KEY?.trim() || null
}
