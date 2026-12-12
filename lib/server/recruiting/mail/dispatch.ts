import 'server-only'

// STUB owned by E4. Sends one queued `recruiting_messages` row right away (claim with
// recruiting_claim_messages(1, messageId), render, send through Gmail, mark sent/failed).
// Routes call it after a transition that returned a `message_id`; the per-minute cron retries.
// Until E4 lands, messages stay `queued`.
export async function dispatchMessage(messageId: string): Promise<{ ok: boolean; error?: string }> {
  void messageId
  return { ok: false, error: 'not_configured' }
}
