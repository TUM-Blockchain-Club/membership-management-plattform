import { loadReviewQueue, screeningFailure } from '@/app/dashboard/tabs/recruiting/screening/reviewData'
import { recruitingErrorResponse, requireRecruitingApi } from '@/lib/server/recruiting/access'
import { listCycles, pickSelectedCycle } from '@/lib/server/recruiting/db'

export const dynamic = 'force-dynamic'

/**
 * GET /api/recruiting/review-queue?cycle=<id>
 * Active applications the viewer has neither reviewed nor skipped (fewest submitted reviews first,
 * then oldest) and coverage counts. Without `cycle`: the open cycle, else the latest.
 */
export async function GET(request: Request) {
  const guard = await requireRecruitingApi('access')
  if (!guard.ok) return guard.response
  const { access } = guard
  try {
    const requested = new URL(request.url).searchParams.get('cycle')
    const cycles = await listCycles(access.db)
    const cycle = pickSelectedCycle(cycles, requested)
    if (requested && cycle?.id !== requested) return recruitingErrorResponse(404, 'not_found', 'This semester does not exist.', 'cycle')
    const body = await loadReviewQueue(access.db, cycle, access.member.id)
    return Response.json(body, { headers: { 'Cache-Control': 'private, no-store' } })
  } catch (error) {
    const failure = screeningFailure(error, 'review queue')
    return recruitingErrorResponse(failure.status, failure.error, failure.message)
  }
}
