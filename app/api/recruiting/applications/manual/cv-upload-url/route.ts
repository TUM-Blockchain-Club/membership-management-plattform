import { randomUUID } from 'node:crypto'
import { RECRUITING_LIMITS, RECRUITING_STORAGE_BUCKET } from '@/lib/recruiting/constants'
import { requireRecruitingApi, recruitingErrorResponse } from '@/lib/server/recruiting/access'
import { handleRecruitingRoute, jsonOk } from '@/lib/server/recruiting/queries'

export const dynamic = 'force-dynamic'

/**
 * POST /api/recruiting/applications/manual/cv-upload-url — a one-time signed upload URL for a CV
 * added by hand. Like the website, the browser uploads straight to `recruiting-cvs/incoming/` (the
 * bucket enforces PDF and 5 MB); `recruiting_add_manual_application` checks the object again and
 * the cv-check job moves it next to the application.
 */
export async function POST() {
  return handleRecruitingRoute(async () => {
    const guard = await requireRecruitingApi('access')
    if (!guard.ok) return guard.response
    const path = `${RECRUITING_LIMITS.cvIncomingFolder}/${randomUUID()}.pdf`
    const { data, error } = await guard.access.db.storage.from(RECRUITING_STORAGE_BUCKET).createSignedUploadUrl(path)
    if (error || !data?.token) {
      console.error('[recruiting] could not create CV upload URL', error?.message)
      return recruitingErrorResponse(500, 'server_error', 'The CV upload could not be prepared. Try again.')
    }
    return jsonOk({ path: data.path ?? path, token: data.token, max_bytes: RECRUITING_LIMITS.cvMaxBytes }, { headers: { 'Cache-Control': 'no-store' } })
  })
}
