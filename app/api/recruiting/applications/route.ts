import { requireRecruitingApi, recruitingErrorResponse } from '@/lib/server/recruiting/access'
import { pickSelectedCycle } from '@/lib/server/recruiting/db'
import { getCyclesForRequest, handleRecruitingRoute, jsonOk, listApplicationItems } from '@/lib/server/recruiting/queries'
import type { RecruitingApplicationsResponse } from '@/lib/recruiting/types'

export const dynamic = 'force-dynamic'

/** GET /api/recruiting/applications?cycle=<id> — light projection of every application in a cycle. */
export async function GET(request: Request) {
  return handleRecruitingRoute(async () => {
    const guard = await requireRecruitingApi('access')
    if (!guard.ok) return guard.response
    const { access } = guard
    const requested = new URL(request.url).searchParams.get('cycle')
    const cycles = await getCyclesForRequest()
    const cycle = pickSelectedCycle(cycles, requested)
    if (!cycle || (requested && cycle.id !== requested)) {
      return recruitingErrorResponse(404, 'not_found', requested ? 'This semester does not exist.' : 'No semester has been created yet.')
    }
    const { items, members } = await listApplicationItems(access.db, cycle.id, access.member.id)
    const body: Omit<RecruitingApplicationsResponse, 'ok'> = {
      cycle,
      cycles,
      items,
      members,
      viewer: { member_id: access.member.id, capabilities: access.capabilities, booking_url: access.bookingUrl },
    }
    return jsonOk(body, { headers: { 'Cache-Control': 'private, no-store' } })
  })
}
