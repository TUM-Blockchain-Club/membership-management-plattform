// CV follow-up step: matches PDF files in --cvs-dir to applications by Tally submission id or email
// (file name without `.pdf`, case-insensitive), checks the bytes and uploads them with the service
// role to `recruiting-cvs/<cycle>/<application_id>.pdf`.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { basename, extname, join } from 'node:path'

export const CV_BUCKET = 'recruiting-cvs'
export const CV_MAX_BYTES = 5 * 1024 * 1024

/** Lists `*.pdf` files in `dir` keyed by lower-case base name. */
export function indexCvDirectory(dir) {
  const index = new Map()
  for (const name of readdirSync(dir)) {
    if (extname(name).toLowerCase() !== '.pdf') continue
    const path = join(dir, name)
    if (!statSync(path).isFile()) continue
    index.set(basename(name, extname(name)).trim().toLowerCase(), path)
  }
  return index
}

export function findCvFile(index, { ref, emailNormalized }) {
  return index.get(String(ref ?? '').toLowerCase()) ?? index.get(String(emailNormalized ?? '').toLowerCase()) ?? null
}

/** `{ ok: true, bytes }` or `{ ok: false, warning }` (`cv_too_large`, `cv_not_pdf`). */
export function readCvFile(path) {
  const bytes = readFileSync(path)
  if (bytes.length > CV_MAX_BYTES) return { ok: false, warning: 'cv_too_large' }
  if (bytes.subarray(0, 5).toString('latin1') !== '%PDF-') return { ok: false, warning: 'cv_not_pdf' }
  return { ok: true, bytes }
}

export function cvObjectPath(cycleId, applicationId) {
  return `${cycleId}/${applicationId}.pdf`
}

/** Storage uploader with the service role (`@supabase/supabase-js`). */
export async function createStorageUploader({ supabaseUrl, serviceRoleKey }) {
  const { createClient } = await import('@supabase/supabase-js')
  const client = createClient(supabaseUrl, serviceRoleKey, { auth: { persistSession: false, autoRefreshToken: false } })
  return async (path, bytes) => {
    const { error } = await client.storage.from(CV_BUCKET).upload(path, bytes, { contentType: 'application/pdf', upsert: true })
    if (error) throw new Error(`CV upload failed: ${error.message}`)
  }
}
