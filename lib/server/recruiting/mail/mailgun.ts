import 'server-only'

// Minimal Mailgun API client for the recruiting email engine: send a complete MIME message and ask
// whether a Message-ID was already accepted (after an uncertain earlier attempt).
import type { MailConfig } from './config'

const TIMEOUT_MS = 20_000

export class MailgunApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message)
  }
}

const authHeader = (config: MailConfig) => `Basic ${Buffer.from(`api:${config.mailgunApiKey}`).toString('base64')}`

async function call(config: MailConfig, path: string, init: RequestInit = {}): Promise<unknown> {
  let response: Response
  try {
    response = await fetch(`${config.mailgunApiBase}/v3/${encodeURIComponent(config.mailgunDomain)}${path}`, {
      ...init,
      headers: { Authorization: authHeader(config), ...(init.headers ?? {}) },
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cache: 'no-store',
    })
  } catch (error) {
    throw new MailgunApiError(`Mailgun ${path.split('?')[0]} unreachable: ${error instanceof Error ? error.message : String(error)}`, 0)
  }
  const text = await response.text()
  if (!response.ok) {
    // Mailgun's error bodies are short JSON messages without personal data.
    throw new MailgunApiError(`Mailgun ${path.split('?')[0]} failed: ${response.status} ${text.slice(0, 200)}`, response.status)
  }
  try {
    return text ? JSON.parse(text) : {}
  } catch {
    return {}
  }
}

/**
 * Sends `mime` (headers decide From/To/Subject) to the envelope recipients `to`. Returns the
 * Message-ID Mailgun reports (with angle brackets); Mailgun keeps a Message-ID set in the MIME.
 */
export async function mailgunSendMime(config: MailConfig, to: string[], mime: string): Promise<{ id: string | null }> {
  const form = new FormData()
  for (const recipient of to) form.append('to', recipient)
  form.append('message', new Blob([mime], { type: 'message/rfc822' }), 'message.eml')
  const body = await call(config, '/messages.mime', { method: 'POST', body: form }) as { id?: unknown }
  return { id: typeof body.id === 'string' ? body.id.trim() : null }
}

/** Whether Mailgun has any event (accepted or later) for this Message-ID. */
export async function mailgunWasAccepted(config: MailConfig, rfcMessageId: string): Promise<boolean> {
  const id = rfcMessageId.trim().replace(/^<|>$/g, '')
  const body = await call(config, `/events?${new URLSearchParams({ 'message-id': id, limit: '1' })}`) as { items?: unknown[] }
  return Array.isArray(body.items) && body.items.length > 0
}
