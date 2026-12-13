import 'server-only'

// Service-account access token with domain-wide delegation (RFC 7523 JWT bearer grant).
// The JWT is signed with node:crypto (RS256); no googleapis dependency. Tokens are cached in
// memory per (service account, mailbox, token URL) until one minute before they expire.
import { createSign } from 'node:crypto'
import { RECRUITING_GMAIL_SCOPES, type MailConfig } from './config'

const base64url = (input: string | Buffer) => Buffer.from(input).toString('base64url')

export type DelegationClaims = { iss: string; sub: string; scope: string; aud: string; iat: number; exp: number }

export function buildDelegationJwt(config: MailConfig, nowSeconds = Math.floor(Date.now() / 1000)): string {
  const header: Record<string, string> = { alg: 'RS256', typ: 'JWT' }
  if (config.serviceAccount.private_key_id) header.kid = config.serviceAccount.private_key_id
  const claims: DelegationClaims = {
    iss: config.serviceAccount.client_email,
    sub: config.mailbox,
    scope: RECRUITING_GMAIL_SCOPES.join(' '),
    aud: config.tokenUrl,
    iat: nowSeconds,
    exp: nowSeconds + 3600,
  }
  const unsigned = `${base64url(JSON.stringify(header))}.${base64url(JSON.stringify(claims))}`
  const signature = createSign('RSA-SHA256').update(unsigned).sign(config.serviceAccount.private_key)
  return `${unsigned}.${base64url(signature)}`
}

export class GoogleAuthError extends Error {
  constructor(message: string, readonly status: number | null) {
    super(message)
    this.name = 'GoogleAuthError'
  }
}

type CachedToken = { token: string; expiresAt: number }
const cache = new Map<string, CachedToken>()
const pending = new Map<string, Promise<string>>()

export function clearGoogleTokenCache() {
  cache.clear()
  pending.clear()
}

async function exchange(config: MailConfig): Promise<CachedToken> {
  const response = await fetch(config.tokenUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: buildDelegationJwt(config) }),
    cache: 'no-store',
    signal: AbortSignal.timeout(15_000),
  })
  const payload = (await response.json().catch(() => null)) as { access_token?: string; expires_in?: number; error?: string } | null
  if (!response.ok || !payload?.access_token) {
    // Google's error code (e.g. unauthorized_client = delegation not set up) is safe to log.
    throw new GoogleAuthError(`token exchange failed: ${response.status} ${payload?.error ?? ''}`.trim(), response.status)
  }
  const lifetime = Math.max(60, Number(payload.expires_in) || 3600)
  return { token: payload.access_token, expiresAt: Date.now() + (lifetime - 60) * 1000 }
}

export async function getGmailAccessToken(config: MailConfig): Promise<string> {
  const key = `${config.serviceAccount.client_email}|${config.mailbox}|${config.tokenUrl}`
  const cached = cache.get(key)
  if (cached && cached.expiresAt > Date.now()) return cached.token
  const inFlight = pending.get(key)
  if (inFlight) return inFlight
  const request = exchange(config)
    .then((fresh) => {
      cache.set(key, fresh)
      return fresh.token
    })
    .finally(() => pending.delete(key))
  pending.set(key, request)
  return request
}

/** Forget a token Gmail rejected (401) so the next call exchanges a new one. */
export function invalidateGmailAccessToken(config: MailConfig) {
  cache.delete(`${config.serviceAccount.client_email}|${config.mailbox}|${config.tokenUrl}`)
}
