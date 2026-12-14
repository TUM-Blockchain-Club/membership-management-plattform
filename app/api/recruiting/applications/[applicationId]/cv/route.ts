import { RECRUITING_STORAGE_BUCKET } from '@/lib/recruiting/constants'
import { requireRecruitingApi, recruitingErrorResponse } from '@/lib/server/recruiting/access'
import { CV_SIGNED_URL_SECONDS, getApplicationCv, handleRecruitingRoute, isUuid, jsonOk } from '@/lib/server/recruiting/queries'

export const dynamic = 'force-dynamic'

type Context = { params: Promise<{ applicationId: string }> }

function downloadName(fullName: string) {
  const base = fullName.normalize('NFKD').replace(/[^\w\s-]/g, '').trim().replace(/\s+/g, '-').slice(0, 60)
  return `CV-${base || 'applicant'}.pdf`
}

/**
 * GET /api/recruiting/applications/[applicationId]/cv — short-lived signed URLs for the CV
 * (`url` inline, `download_url` as attachment). CVs are never public.
 */
export async function GET(_request: Request, { params }: Context) {
  return handleRecruitingRoute(async () => {
    const guard = await requireRecruitingApi('access')
    if (!guard.ok) return guard.response
    const { applicationId } = await params
    if (!isUuid(applicationId)) return recruitingErrorResponse(404, 'not_found', 'This application does not exist.')
    const cv = await getApplicationCv(guard.access.db, applicationId)
    if (!cv) return recruitingErrorResponse(404, 'not_found', 'This application does not exist.')
    if (cv.cv_status !== 'ok' || !cv.cv_path?.endsWith('.pdf') || cv.cv_path.startsWith('incoming/')) return recruitingErrorResponse(404, 'not_found', 'This application has no CV.')
    const bucket = guard.access.db.storage.from(RECRUITING_STORAGE_BUCKET)
    const [inline, download] = await Promise.all([
      bucket.createSignedUrl(cv.cv_path, CV_SIGNED_URL_SECONDS),
      bucket.createSignedUrl(cv.cv_path, CV_SIGNED_URL_SECONDS, { download: downloadName(cv.full_name) }),
    ])
    if (inline.error || !inline.data?.signedUrl) {
      console.error('[recruiting] could not sign CV URL', inline.error?.message)
      return recruitingErrorResponse(404, 'not_found', 'The CV file could not be found in storage.')
    }
    return jsonOk(
      {
        url: inline.data.signedUrl,
        download_url: download.data?.signedUrl ?? inline.data.signedUrl,
        cv_status: cv.cv_status,
        expires_in: CV_SIGNED_URL_SECONDS,
      },
      { headers: { 'Cache-Control': 'private, no-store' } },
    )
  })
}
