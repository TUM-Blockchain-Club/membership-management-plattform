import 'server-only'

import { RECRUITING_LIMITS } from '@/lib/recruiting/constants'
import { getRecruitingDb } from '../db'
import { setCvStatus, staleIncomingCvs } from './store'
import { processCv } from './cvProcessor'

export type CvCheckResult = { ok: boolean; processed: number; ok_count: number; invalid: number; missing: number; deleted: number; error?: string }
export const finalCvPath = (cycleId: string, applicationId: string) => `${cycleId}/${applicationId}.pdf`

export function runCvCheck(limit = 5, convert = processCv) {
  return checkPending(limit, convert)
}

/** A preview request is limited to this application and never performs global cleanup. */
export function prepareApplicationCv(applicationId: string, convert = processCv) {
  if (!applicationId) throw new Error('Missing application ID')
  return checkPending(1, convert, applicationId)
}

async function checkPending(limit: number, convert: typeof processCv, applicationId?: string): Promise<CvCheckResult> {
  const result: CvCheckResult = { ok: true, processed: 0, ok_count: 0, invalid: 0, missing: 0, deleted: 0 }
  const started = Date.now()
  try {
    const db = getRecruitingDb()
    const storage = db.storage.from(RECRUITING_LIMITS.cvBucket)
    const pending = db.from('recruiting_applications').select('id, cycle_id, cv_path')
      .eq('cv_status', 'pending_check')
    if (applicationId) pending.eq('id', applicationId)
    const { data, error } = await pending.order('submitted_at').limit(limit)
    if (error) throw new Error('Pending CV lookup failed')

    for (const app of (data ?? []) as { id: string; cycle_id: string; cv_path: string | null }[]) {
      // Leave the rest for the next minute, particularly after a cold tool installation.
      if (Date.now() - started > 48_000) break
      result.processed += 1
      try {
        const source = app.cv_path
        if (!source?.startsWith('incoming/')) throw new Error('Unexpected CV source')
        const target = finalCvPath(app.cycle_id, app.id)
        const download = await storage.download(source)
        if (download.error) {
          // Distinguish a missing object from a transient Storage failure.
          const name = source.slice('incoming/'.length)
          const lookup = await storage.list('incoming', { search: name })
          if (lookup.error || lookup.data.some((entry) => entry.name === name)) throw new Error('CV download failed')
          const missing = await setCvStatus(app.id, source, 'missing', null)
          if (!missing.ok) throw new Error('CV status update failed')
          if (missing.changed) result.missing += 1
          continue
        }
        const pdf = await convert(source, Buffer.from(await download.data.arrayBuffer()))
        if (pdf) {
          // Deterministic destination makes a retry safe after a failed status update.
          const saved = await storage.upload(target, pdf, { contentType: 'application/pdf', upsert: true })
          if (saved.error) throw new Error('CV upload failed')
        }
        const saved = await setCvStatus(app.id, source, pdf ? 'ok' : 'invalid', pdf ? target : null)
        if (!saved.ok) throw new Error('CV status update failed')
        if (!saved.changed) continue
        if (pdf) result.ok_count += 1
        else result.invalid += 1
        // Delete only after the compare-and-set succeeds. Orphan cleanup also covers interrupted runs.
        if ((await storage.remove([source])).error) throw new Error('CV cleanup failed')
      } catch {
        // Keep pending sources for retry. Never put document data or SDK credentials in logs.
        result.ok = false
        result.error = 'CV processing failed'
      }
    }

    if (applicationId) return result
    const stale = await staleIncomingCvs(100)
    if (stale.length) {
      const removed = await storage.remove(stale)
      if (removed.error) throw new Error('CV cleanup failed')
      result.deleted = stale.length
    }
    return result
  } catch {
    return { ...result, ok: false, error: 'CV check unavailable' }
  }
}
