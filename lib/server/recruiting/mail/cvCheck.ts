import 'server-only'

// CV check (plan 11): website uploads land in recruiting-cvs/incoming/. For each application with
// cv_status = 'pending_check' the job downloads the object, checks that it is a PDF (magic bytes
// `%PDF-`) of at most 5 MB, moves it to `<cycle_id>/<application_id>.pdf` and records the status.
// Invalid files are deleted (never served to reviewers). Unreferenced incoming/ objects older than
// 24 hours (abandoned forms) are removed.
import { RECRUITING_LIMITS } from '@/lib/recruiting/constants'
import { getRecruitingDb } from '../db'
import { setCvStatus, staleIncomingCvs } from './store'

export type CvCheckResult = { ok: boolean; processed: number; ok_count: number; invalid: number; missing: number; deleted: number; error?: string }

const PDF_MAGIC = Buffer.from('%PDF-', 'ascii')
const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error)).slice(0, 500)

export const isPdfBytes = (bytes: Buffer) => bytes.length >= PDF_MAGIC.length && bytes.subarray(0, PDF_MAGIC.length).equals(PDF_MAGIC)
export const finalCvPath = (cycleId: string, applicationId: string) => `${cycleId}/${applicationId}.pdf`

export async function runCvCheck(limit = 20): Promise<CvCheckResult> {
  const result: CvCheckResult = { ok: true, processed: 0, ok_count: 0, invalid: 0, missing: 0, deleted: 0 }
  try {
    const db = getRecruitingDb()
    const storage = db.storage.from(RECRUITING_LIMITS.cvBucket)
    const { data, error } = await db.from('recruiting_applications').select('id, cycle_id, cv_path')
      .eq('cv_status', 'pending_check').order('submitted_at').limit(limit)
    if (error) throw new Error(`pending CV lookup failed: ${error.message}`)

    for (const app of (data ?? []) as { id: string; cycle_id: string; cv_path: string | null }[]) {
      result.processed += 1
      const target = finalCvPath(app.cycle_id, app.id)
      const source = app.cv_path
      const download = source ? await storage.download(source) : { data: null, error: new Error('no path') }
      if (!download.data) {
        // A previous run may have moved the file but not recorded it.
        const existing = await storage.list(app.cycle_id, { search: `${app.id}.pdf` })
        const moved = (existing.data ?? []).some((object) => object.name === `${app.id}.pdf`)
        await setCvStatus(app.id, source ?? '', moved ? 'ok' : 'missing', moved ? target : null)
        if (moved) result.ok_count += 1
        else result.missing += 1
        continue
      }
      const bytes = Buffer.from(await download.data.arrayBuffer())
      if (bytes.length > RECRUITING_LIMITS.cvMaxBytes || !isPdfBytes(bytes)) {
        const removed = await storage.remove([source as string])
        if (removed.error) throw new Error(`removing invalid CV failed: ${removed.error.message}`)
        await setCvStatus(app.id, source as string, 'invalid', null)
        result.invalid += 1
        continue
      }
      if (source !== target) {
        await storage.remove([target]) // leftover from an interrupted run; ignore "not found"
        const moved = await storage.move(source as string, target)
        if (moved.error) throw new Error(`moving CV failed: ${moved.error.message}`)
      }
      await setCvStatus(app.id, source as string, 'ok', target)
      result.ok_count += 1
    }

    const stale = await staleIncomingCvs(100)
    if (stale.length) {
      const removed = await storage.remove(stale)
      if (removed.error) throw new Error(`cleanup failed: ${removed.error.message}`)
      result.deleted = stale.length
    }
    return result
  } catch (error) {
    const reason = errorText(error)
    console.error('[recruiting-mail] cv check failed', { error: reason })
    return { ...result, ok: false, error: reason }
  }
}
