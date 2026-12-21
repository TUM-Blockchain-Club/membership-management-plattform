import 'server-only'
import type { RecruitingMailDeliveryStatus } from '@/lib/recruiting/types'

// The verified group alias is distinct from the single user who granted OAuth access.
export const getRecruitingMailbox = () => 'recruiting@tum-blockchain.com'
export const RECRUITING_ACCOUNT = 'recruiting-user@tum-blockchain.com'
export const GMAIL_SCOPES = ['https://www.googleapis.com/auth/gmail.send', 'https://www.googleapis.com/auth/gmail.metadata']

export type MailConfig = {
  mailbox: string
  clientId: string
  clientSecret: string
  refreshToken: string
  gmailApiBase: string
  tokenUrl: string
  previewRecipient?: string
}

type MailConfigResult = { ok: true; config: MailConfig } | { ok: false; error: 'not_configured' }
const missing = { ok: false, error: 'not_configured' } as const

export function isPlainEmail(value: string): boolean {
  return value.length <= 254 && /^[^\s@<>"(),;:\\\[\]]+@[^\s@<>"(),;:\\\[\]]+\.[^\s@<>"(),;:\\\[\]]+$/.test(value)
}

export function getMailConfig(env: NodeJS.ProcessEnv = process.env): MailConfigResult {
  const mailbox = getRecruitingMailbox()
  // Scheduled outbox, follow-ups and sync never use Preview credentials.
  if (env.VERCEL_ENV && env.VERCEL_ENV !== 'production') return missing
  const port = env.RECRUITING_FAKE_GMAIL_PORT
  if (port) {
    if (env.VERCEL || env.VERCEL_ENV || !/^\d{4,5}$/.test(port) || Number(port) > 65535) return missing
    const gmailApiBase = 'http://127.0.0.1:' + port
    return { ok: true, config: {
      mailbox, gmailApiBase, tokenUrl: gmailApiBase + '/token',
      clientId: 'test-client', clientSecret: 'test-secret', refreshToken: 'test-refresh',
    } }
  }
  if (env.VERCEL_ENV !== 'production') return missing
  return parseGrant(env.RECRUITING_GMAIL_OAUTH_JSON)
}

// Preview may dispatch one explicitly targeted message. Never inherit the Production grant.
export function getDispatchConfig(env: NodeJS.ProcessEnv = process.env): MailConfigResult {
  if (env.VERCEL_ENV !== 'preview') return getMailConfig(env)
  const recipient = env.RECRUITING_PREVIEW_RECIPIENT?.trim().toLowerCase()
  if (env.VERCEL_GIT_COMMIT_REF !== 'feat/recruiting' || !recipient || !isPlainEmail(recipient) ||
      recipient === getRecruitingMailbox() || recipient === RECRUITING_ACCOUNT) return missing
  return parseGrant(env.RECRUITING_PREVIEW_GMAIL_JSON, recipient)
}

export function getMailDeliveryStatus(env: NodeJS.ProcessEnv = process.env): RecruitingMailDeliveryStatus {
  const result = getDispatchConfig(env)
  if (!result.ok) return { mode: 'disabled', configured: false, preview_recipient: null }
  if (result.config.previewRecipient) {
    return { mode: 'preview', configured: true, preview_recipient: result.config.previewRecipient }
  }
  return { mode: 'live', configured: true, preview_recipient: null }
}

function parseGrant(value?: string, previewRecipient?: string): MailConfigResult {
  const mailbox = getRecruitingMailbox()
  try {
    const { client_id, client_secret, refresh_token } = JSON.parse(value ?? '')
    if (![client_id, client_secret, refresh_token].every(v => typeof v === 'string' && v.trim())) return missing
    return { ok: true, config: {
      mailbox, previewRecipient, clientId: client_id, clientSecret: client_secret, refreshToken: refresh_token,
      gmailApiBase: 'https://gmail.googleapis.com', tokenUrl: 'https://oauth2.googleapis.com/token',
    } }
  } catch {
    return missing
  }
}
