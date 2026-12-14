import 'server-only'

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
}

type MailConfigResult = { ok: true; config: MailConfig } | { ok: false; error: 'not_configured' }
const missing = { ok: false, error: 'not_configured' } as const

export function isPlainEmail(value: string): boolean {
  return value.length <= 254 && /^[^\s@<>"(),;:\\\[\]]+@[^\s@<>"(),;:\\\[\]]+\.[^\s@<>"(),;:\\\[\]]+$/.test(value)
}

export function getMailConfig(env: NodeJS.ProcessEnv = process.env): MailConfigResult {
  const mailbox = getRecruitingMailbox()
  // Never forward a real token to a test endpoint, or send live mail from a preview.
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
  try {
    const { client_id, client_secret, refresh_token } = JSON.parse(env.RECRUITING_GMAIL_OAUTH_JSON ?? '')
    if (![client_id, client_secret, refresh_token].every(v => typeof v === 'string' && v.trim())) return missing
    return { ok: true, config: {
      mailbox, clientId: client_id, clientSecret: client_secret, refreshToken: refresh_token,
      gmailApiBase: 'https://gmail.googleapis.com', tokenUrl: 'https://oauth2.googleapis.com/token',
    } }
  } catch {
    return missing
  }
}
