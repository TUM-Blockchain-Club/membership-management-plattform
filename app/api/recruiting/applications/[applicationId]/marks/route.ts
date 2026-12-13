import { requireRecruitingApi, recruitingErrorResponse } from '@/lib/server/recruiting/access'
import { togglePotential } from '@/lib/server/recruiting/db'
import { handleRecruitingRoute, isUuid, jsonOk, rpcErrorResponse } from '@/lib/server/recruiting/queries'

type Context = { params: Promise<{ applicationId: string }> }

/** POST /api/recruiting/applications/[applicationId]/marks — toggles the viewer's "potential" mark. */
export async function POST(_request: Request, { params }: Context) {
  return handleRecruitingRoute(async () => {
    const guard = await requireRecruitingApi('access')
    if (!guard.ok) return guard.response
    const { applicationId } = await params
    if (!isUuid(applicationId)) return recruitingErrorResponse(404, 'not_found', 'This application does not exist.')
    const result = await togglePotential(guard.access.member.id, applicationId)
    if (!result.ok) return rpcErrorResponse(result)
    return jsonOk({ marked: result.marked })
  })
}
