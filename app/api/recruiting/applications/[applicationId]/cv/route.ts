import { RECRUITING_STORAGE_BUCKET } from '@/lib/recruiting/constants'
import { requireRecruitingApi, recruitingErrorResponse } from '@/lib/server/recruiting/access'
import { prepareApplicationCv } from '@/lib/server/recruiting/mail/cvCheck'
import { CV_SIGNED_URL_SECONDS, getApplicationCv, handleRecruitingRoute, isUuid, jsonOk } from '@/lib/server/recruiting/queries'

export const maxDuration = 300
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

// Preview deployments have no scheduled workers. Only a deliberate action by a signed-in
// reviewer can request processing. GET never invokes a worker or exposes the source.
export async function POST(request: Request, { params }: Context) {
  return handleRecruitingRoute(async () => {
    if (process.env.VERCEL_ENV !== 'preview') return recruitingErrorResponse(404, 'not_found', 'Unavailable.')
    const guard = await requireRecruitingApi('access')
    if (!guard.ok) return guard.response
    const { applicationId } = await params
    if (!isUuid(applicationId) || request.headers.get('x-recruiting-intent') !== 'prepare-cv') {
      return recruitingErrorResponse(400, 'invalid_payload', 'Invalid CV request.')
    }
    const result = await prepareApplicationCv(applicationId)
    if (!result.ok) return recruitingErrorResponse(503, 'server_error', 'PDF processing failed. Refresh and try again.')
    return jsonOk({ processed: result.processed })
  })
}
