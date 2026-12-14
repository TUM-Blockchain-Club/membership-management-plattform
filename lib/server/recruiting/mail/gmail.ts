import 'server-only'

// Minimal Gmail API client for recruiting@ (fetch only, like lib/email-signature/gmail.ts).
// Only the endpoints the two OAuth scopes allow: send (gmail.send) and profile, history,
// list by label and message metadata (gmail.metadata). Never logs addresses or content.
import type { MailConfig } from './config'
import { getGmailAccessToken, invalidateGmailAccessToken } from './googleAuth'

export class GmailApiError extends Error {
  constructor(message: string, readonly status: number, readonly reason: string | null) {
    super(message)
    this.name = 'GmailApiError'
  }
}

async function gmailFetch<T>(config: MailConfig, path: string, init: { method?: string; body?: unknown } = {}, retried = false): Promise<T> {
  const token = await getGmailAccessToken(config)
  const response = await fetch(`${config.gmailApiBase}/gmail/v1/users/me/${path}`, {
    method: init.method ?? 'GET',
    headers: {
      Authorization: `Bearer ${token}`,
      ...(init.body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    cache: 'no-store',
    redirect: "error",
    signal: AbortSignal.timeout(20_000),
  })
  if (response.status === 401 && !retried) {
    invalidateGmailAccessToken(config)
    return gmailFetch(config, path, init, true)
  }
  if (!response.ok) {
    const payload = (await response.json().catch(() => null)) as { error?: { message?: string; errors?: { reason?: string }[]; status?: string } } | null
    const reason = payload?.error?.errors?.[0]?.reason ?? payload?.error?.status ?? null
    throw new GmailApiError(`Gmail ${init.method ?? 'GET'} ${path.split('?')[0].replace(/\/[^/]+$/, '/:id')} failed: ${response.status}${reason ? ` ${reason}` : ''}`, response.status, reason)
  }
  return (await response.json()) as T
}

export type GmailSendResult = { id: string; threadId: string; labelIds?: string[] }

export const gmailSend = (config: MailConfig, raw: string, threadId?: string | null) =>
  gmailFetch<GmailSendResult>(config, 'messages/send', { method: 'POST', body: threadId ? { raw, threadId } : { raw } })

export type GmailHeader = { name: string; value: string }
export type GmailMessageMetadata = {
  id: string
  threadId: string
  labelIds?: string[]
  internalDate?: string
  payload?: { headers?: GmailHeader[] }
}

export function gmailGetMetadata(config: MailConfig, id: string, headers: string[]) {
  const query = new URLSearchParams({ format: 'metadata' })
  for (const header of headers) query.append('metadataHeaders', header)
  return gmailFetch<GmailMessageMetadata>(config, `messages/${encodeURIComponent(id)}?${query}`)
}

export const headerValue = (message: GmailMessageMetadata, name: string): string | null =>
  message.payload?.headers?.find((header) => header.name.toLowerCase() === name.toLowerCase())?.value ?? null

export const gmailProfile = (config: MailConfig) =>
  gmailFetch<{ emailAddress: string; historyId: string }>(config, 'profile')

export type GmailHistoryPage = {
  history?: { id: string; messagesAdded?: { message: { id: string; threadId: string; labelIds?: string[] } }[] }[]
  historyId?: string
  nextPageToken?: string
}

export function gmailHistory(config: MailConfig, startHistoryId: string, pageToken?: string) {
  const query = new URLSearchParams({ startHistoryId, historyTypes: 'messageAdded', maxResults: '500' })
  if (pageToken) query.set('pageToken', pageToken)
  return gmailFetch<GmailHistoryPage>(config, `history?${query}`)
}

/** Recent messages with a label (metadata scope allows labelIds, not `q`). */
export function gmailListByLabel(config: MailConfig, labelId: string, maxResults: number) {
  const query = new URLSearchParams({ labelIds: labelId, maxResults: String(maxResults) })
  return gmailFetch<{ messages?: { id: string; threadId: string }[] }>(config, `messages?${query}`)
}
