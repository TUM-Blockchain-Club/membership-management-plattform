import 'server-only'

// Reply sync (plan 10.4): reads new messages of recruiting@ through the Gmail history API with
// metadata only (From, To, Date, Message-ID, thread), records applicant replies as inbound rows
// and board replies written in Gmail as outbound rows (supabase/recruiting_e4_mail.sql).
// The cursor lives in recruiting_gmail_sync; it only advances after every message was recorded.
import { getMailConfig } from './config'
import { GmailApiError, gmailGetMetadata, gmailHistory, gmailProfile, headerValue, type GmailHistoryPage } from './gmail'
import { OUTBOX_HEADER } from './dispatch'
import { isMessageId, parseEmailAddress } from './mime'
import { getGmailSyncState, knownGmailMessageIds, recordGmailMessage, saveGmailSyncState } from './store'

export type GmailSyncResult = {
  ok: boolean
  processed: number
  recorded: number
  initialized?: boolean
  reset?: boolean
  error?: string
}

const SKIP_LABELS = new Set(['DRAFT', 'SPAM', 'TRASH', 'CHAT'])
const MAX_MESSAGES_PER_RUN = 300
const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error)).slice(0, 500)

type Candidate = { id: string; threadId: string; labelIds: string[] }

export async function syncGmail(): Promise<GmailSyncResult> {
  const configResult = getMailConfig()
  if (!configResult.ok) return { ok: false, processed: 0, recorded: 0, error: 'not_configured' }
  const config = configResult.config
  try {
    const state = await getGmailSyncState()
    if (!state.history_id) {
      const profile = await gmailProfile(config)
      await saveGmailSyncState(profile.historyId, null)
      return { ok: true, processed: 0, recorded: 0, initialized: true }
    }

    // Collect added messages page by page; stop at the cap and resume from the last full record.
    const candidates: Candidate[] = []
    const seen = new Set<string>()
    let nextHistoryId = state.history_id
    let pageToken: string | undefined
    let capped = false
    do {
      let page: GmailHistoryPage
      try {
        page = await gmailHistory(config, state.history_id, pageToken)
      } catch (error) {
        if (error instanceof GmailApiError && error.status === 404) {
          // The stored history id is too old (Gmail keeps about a week): start again from now.
          const profile = await gmailProfile(config)
          await saveGmailSyncState(profile.historyId, 'history_reset')
          console.warn('[recruiting-mail] gmail history expired; sync re-initialised')
          return { ok: true, processed: 0, recorded: 0, reset: true }
        }
        throw error
      }
      for (const record of page.history ?? []) {
        const added = (record.messagesAdded ?? []).map((entry) => entry.message).filter((message) => !seen.has(message.id))
        if (candidates.length + added.length > MAX_MESSAGES_PER_RUN && candidates.length > 0) {
          capped = true
          break
        }
        for (const message of added) {
          seen.add(message.id)
          if ((message.labelIds ?? []).some((label) => SKIP_LABELS.has(label))) continue
          candidates.push({ id: message.id, threadId: message.threadId, labelIds: message.labelIds ?? [] })
        }
        nextHistoryId = record.id
      }
      if (capped) break
      if (page.historyId) nextHistoryId = page.historyId
      pageToken = page.nextPageToken
    } while (pageToken)

    const known = await knownGmailMessageIds(candidates.map((candidate) => candidate.id))
    let recorded = 0
    let processed = 0
    for (const candidate of candidates) {
      if (known.has(candidate.id)) continue
      let metadata
      try {
        metadata = await gmailGetMetadata(config, candidate.id, ['From', 'To', 'Date', 'Message-ID', OUTBOX_HEADER])
      } catch (error) {
        if (error instanceof GmailApiError && error.status === 404) continue // deleted meanwhile
        throw error
      }
      processed += 1
      // Sent by the platform: dispatch records it (possibly a moment after Gmail accepted it).
      if (headerValue(metadata, OUTBOX_HEADER)) continue
      const from = parseEmailAddress(headerValue(metadata, 'From'))
      const to = parseEmailAddress(headerValue(metadata, 'To'))
      const labels = metadata.labelIds ?? candidate.labelIds
      if (labels.some((label) => SKIP_LABELS.has(label))) continue
      const outbound = from === config.mailbox || labels.includes('SENT')
      const counterpart = outbound ? to : from
      if (!counterpart || counterpart === config.mailbox) continue
      const internal = Number(metadata.internalDate)
      const dateHeader = Date.parse(headerValue(metadata, 'Date') ?? '')
      const at = new Date(Number.isFinite(internal) && internal > 0 ? internal : Number.isFinite(dateHeader) ? dateHeader : Date.now()).toISOString()
      const rfc = headerValue(metadata, 'Message-ID')?.trim() ?? null
      const result = await recordGmailMessage({
        gmailMessageId: metadata.id, gmailThreadId: metadata.threadId || candidate.threadId,
        direction: outbound ? 'out' : 'in', counterpartEmail: counterpart, fromEmail: from, toEmail: to,
        rfcMessageId: isMessageId(rfc) ? rfc : null, at,
      })
      if (!result.ok) throw new Error(`record message failed: ${result.error ?? 'unknown'}`)
      if (result.status === 'recorded') recorded += 1
    }

    await saveGmailSyncState(nextHistoryId, null)
    return { ok: true, processed, recorded }
  } catch (error) {
    const reason = errorText(error)
    console.warn('[recruiting-mail] gmail sync failed', { error: reason })
    await saveGmailSyncState(null, reason).catch(() => undefined)
    return { ok: false, processed: 0, recorded: 0, error: reason }
  }
}
