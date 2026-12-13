import 'server-only'

// Mail configuration from the environment (docs/maintenance/recruiting-gmail-setup.md).
// Missing or broken configuration is a `not_configured` result, never an exception.

export const DEFAULT_RECRUITING_MAILBOX = 'recruiting@tum-blockchain.com'
export const DEFAULT_GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token'
export const DEFAULT_GMAIL_API_BASE = 'https://gmail.googleapis.com'
/** Exactly the two scopes authorised for domain-wide delegation. */
export const RECRUITING_GMAIL_SCOPES = [
  'https://www.googleapis.com/auth/gmail.send',
  'https://www.googleapis.com/auth/gmail.metadata',
] as const

export type ServiceAccountKey = { client_email: string; private_key: string; private_key_id?: string }

export type MailConfig = {
  mailbox: string
  serviceAccount: ServiceAccountKey
  tokenUrl: string
  gmailApiBase: string
}

export type MailConfigResult = { ok: true; config: MailConfig } | { ok: false; error: 'not_configured'; reason: string }

const EMAIL = /^[^\s@<>"(),;:\\[\]]+@[^\s@<>"(),;:\\[\]]+\.[^\s@<>"(),;:\\[\]]+$/

export function isPlainEmail(value: string): boolean {
  return value.length <= 254 && EMAIL.test(value)
}

/** The mailbox address (also needed by the UI for Gmail links). */
export function getRecruitingMailbox(env: NodeJS.ProcessEnv = process.env): string {
  const value = env.RECRUITING_MAILBOX?.trim().toLowerCase()
  return value && isPlainEmail(value) ? value : DEFAULT_RECRUITING_MAILBOX
}

function parseServiceAccount(raw: string): ServiceAccountKey | null {
  let text = raw.trim()
  // Accept the JSON itself or its base64 encoding (easier to paste into some dashboards).
  if (!text.startsWith('{')) {
    try {
      text = Buffer.from(text, 'base64').toString('utf8').trim()
    } catch {
      return null
    }
  }
  try {
    const parsed = JSON.parse(text) as Partial<ServiceAccountKey>
    if (typeof parsed.client_email !== 'string' || typeof parsed.private_key !== 'string') return null
    if (!parsed.private_key.includes('PRIVATE KEY')) return null
    return {
      client_email: parsed.client_email,
      private_key: parsed.private_key.replace(/\\n/g, '\n'),
      private_key_id: typeof parsed.private_key_id === 'string' ? parsed.private_key_id : undefined,
    }
  } catch {
    return null
  }
}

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
  const raw = env.RECRUITING_GOOGLE_SERVICE_ACCOUNT
  if (!raw?.trim()) return { ok: false, error: 'not_configured', reason: 'RECRUITING_GOOGLE_SERVICE_ACCOUNT is not set' }
  const serviceAccount = parseServiceAccount(raw)
  if (!serviceAccount) return { ok: false, error: 'not_configured', reason: 'RECRUITING_GOOGLE_SERVICE_ACCOUNT is not a service-account JSON key' }
  const tokenUrl = httpUrl(env.RECRUITING_GOOGLE_TOKEN_URL, DEFAULT_GOOGLE_TOKEN_URL)
  const gmailApiBase = httpUrl(env.RECRUITING_GMAIL_API_BASE, DEFAULT_GMAIL_API_BASE)
  if (!tokenUrl || !gmailApiBase) return { ok: false, error: 'not_configured', reason: 'Google URLs are invalid' }
  return { ok: true, config: { mailbox: getRecruitingMailbox(env), serviceAccount, tokenUrl, gmailApiBase } }
}
