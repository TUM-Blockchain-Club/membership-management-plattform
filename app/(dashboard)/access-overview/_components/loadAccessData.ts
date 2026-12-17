export async function loadAccessData<T>(url: string): Promise<T> {
  // Longer than the server's own limits, so a lost connection also ends.
  const response = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(60_000) })
  const payload = await response.json().catch(() => null)
  if (!response.ok || !payload) throw new Error(payload?.error || 'Could not load platform access.')
  return payload
}

// Every load contacts the platforms themselves, so only reload when asked.
export const LOAD_ON_REQUEST = {
  revalidateOnFocus: false,
  revalidateOnReconnect: false,
  shouldRetryOnError: false,
}

// Date and time: a cached result can be from before midnight.
export const formatCheckTime = (value: string) =>
  new Date(value).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })
