import { dashboardFailure, loadDashboard } from '@/app/dashboard/tabs/recruiting/dashboard/dashboardData'
import { recruitingErrorResponse, requireRecruitingApi } from '@/lib/server/recruiting/access'
import { listCycles, pickSelectedCycle } from '@/lib/server/recruiting/db'

export const dynamic = 'force-dynamic'

/**
 * GET /api/recruiting/dashboard?cycle=<id>
 * `{ ok, cycle, metrics }` (`RecruitingDashboardResponse`). Without `cycle`: the open cycle, else
 * the latest; both null when no semester exists. 404 for an unknown `cycle`.
 */
export async function GET(request: Request) {
  const guard = await requireRecruitingApi('access')
  if (!guard.ok) return guard.response
  const { access } = guard
  try {
    const requested = new URL(request.url).searchParams.get('cycle')
    const cycle = pickSelectedCycle(await listCycles(access.db), requested)
    if (requested && cycle?.id !== requested) return recruitingErrorResponse(404, 'not_found', 'This semester does not exist.', 'cycle')
    const body = await loadDashboard(access.db, cycle)
    return Response.json(body, { headers: { 'Cache-Control': 'private, no-store' } })
  } catch (error) {
    const failure = dashboardFailure(error)
    return recruitingErrorResponse(failure.status, failure.error, failure.message)
  }
}
