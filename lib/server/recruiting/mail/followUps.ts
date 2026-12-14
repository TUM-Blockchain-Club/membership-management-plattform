import 'server-only'

// Follow-ups (plan 10.4): the SQL queues `*_follow_up` messages and marks unresponsive
// applications atomically (recruiting_mail_queue_follow_ups); new messages are sent right away.
import { dispatchMessage } from './dispatch'
import { getMailConfig } from './config'
import { isGmailSyncCurrent, queueFollowUps } from './store'

export type FollowUpResult = { ok: boolean; processed: number; queued: number; sent: number; unresponsive: number; stopped: number; error?: string }

export async function runFollowUps(now: Date = new Date()): Promise<FollowUpResult> {
  try {
    const configured = getMailConfig().ok
    if (!configured || !await isGmailSyncCurrent()) {
      return { ok: false, processed: 0, queued: 0, sent: 0, unresponsive: 0, stopped: 0,
        error: configured ? 'gmail_sync_stale' : 'not_configured' }
    }
    const result = await queueFollowUps(now)
    let sent = 0
    for (const item of result.queued) {
      // Not configured or failing: the message stays queued and the outbox cron retries it.
      if ((await dispatchMessage(item.message_id)).ok) sent += 1
    }
    const processed = result.queued.length + result.unresponsive.length + result.stopped
    return { ok: true, processed, queued: result.queued.length, sent, unresponsive: result.unresponsive.length, stopped: result.stopped }
  } catch (error) {
    const reason = (error instanceof Error ? error.message : String(error)).slice(0, 500)
    console.error('[recruiting-mail] follow-ups failed', { error: reason })
    return { ok: false, processed: 0, queued: 0, sent: 0, unresponsive: 0, stopped: 0, error: reason }
  }
}
