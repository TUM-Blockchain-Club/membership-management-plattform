'use client'

/** Sends a request to the yearbook API and throws the server's message on failure. */
export async function yearbookRequest<T = { ok: true }>(url: string, init: RequestInit): Promise<T> {
  const response = await fetch(url, { cache: 'no-store', ...init })
  const data = (await response.json().catch(() => ({}))) as T & { error?: string }
  if (!response.ok) throw new Error(data.error || 'Something went wrong. Please try again.')
  return data
}
