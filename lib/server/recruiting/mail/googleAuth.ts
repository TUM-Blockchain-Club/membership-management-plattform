import 'server-only'
import { GMAIL_SCOPES, RECRUITING_ACCOUNT, type MailConfig } from './config'

type Token = { value: string; expiresAt: number }
let cached: { config: MailConfig; token: Promise<Token> } | undefined

function matches(config: MailConfig) {
  const prior = cached?.config
  return prior && prior.clientId === config.clientId && prior.clientSecret === config.clientSecret &&
    prior.refreshToken === config.refreshToken && prior.tokenUrl === config.tokenUrl && prior.gmailApiBase === config.gmailApiBase
}

export function invalidateGmailAccessToken(config: MailConfig) {
  if (matches(config)) cached = undefined
}

async function refresh(config: MailConfig): Promise<Token> {
  const response = await fetch(config.tokenUrl, {
    method: 'POST', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(10_000),
    body: new URLSearchParams({
      grant_type: 'refresh_token', client_id: config.clientId,
      client_secret: config.clientSecret, refresh_token: config.refreshToken,
    }),
  })
  if (!response.ok) throw new Error(`Gmail OAuth refresh failed (${response.status})`)
  const { access_token, expires_in, scope } = await response.json()
  const granted = new Set(typeof scope === 'string' ? scope.split(/\s+/) : [])
  if (typeof access_token !== 'string' || !access_token || !Number.isFinite(expires_in) || expires_in <= 60 ||
      granted.size !== GMAIL_SCOPES.length || !GMAIL_SCOPES.every(s => granted.has(s))) {
    throw new Error('Gmail OAuth grant must include only gmail.send and gmail.metadata')
  }
  // Never send or read history with a token granted by a different Workspace user.
  const profile = await fetch(config.gmailApiBase + '/gmail/v1/users/me/profile', {
    headers: { Authorization: 'Bearer ' + access_token }, cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(10_000),
  })
  if (!profile.ok || (await profile.json()).emailAddress?.toLowerCase() !== RECRUITING_ACCOUNT) {
    throw new Error('Could not verify the authorized recruiting mailbox')
  }
  return { value: access_token, expiresAt: Date.now() + (expires_in - 60) * 1000 }
}

export async function getGmailAccessToken(config: MailConfig): Promise<string> {
  if (cached && matches(config)) {
    const token = await cached.token
    if (token.expiresAt > Date.now()) return token.value
  }
  const token = refresh(config)
  cached = { config, token }
  try {
    return (await token).value
  } catch (error) {
    if (cached?.token === token) cached = undefined
    throw error
  }
}
