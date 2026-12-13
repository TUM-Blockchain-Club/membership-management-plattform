import { requireRecruitingApi, recruitingErrorResponse } from '@/lib/server/recruiting/access'
import { getApplicationDetail, handleRecruitingRoute, isUuid, jsonOk } from '@/lib/server/recruiting/queries'

export const dynamic = 'force-dynamic'

type Context = { params: Promise<{ applicationId: string }> }

/** GET /api/recruiting/applications/[applicationId] — side-panel detail (reviews hidden until you reviewed or skipped). */
export async function GET(_request: Request, { params }: Context) {
  return handleRecruitingRoute(async () => {
    const guard = await requireRecruitingApi('access')
    if (!guard.ok) return guard.response
    const { applicationId } = await params
    if (!isUuid(applicationId)) return recruitingErrorResponse(404, 'not_found', 'This application does not exist.')
    const application = await getApplicationDetail(guard.access.db, applicationId, guard.access.member.id)
    if (!application) return recruitingErrorResponse(404, 'not_found', 'This application does not exist.')
    return jsonOk({ application }, { headers: { 'Cache-Control': 'private, no-store' } })
  })
}
