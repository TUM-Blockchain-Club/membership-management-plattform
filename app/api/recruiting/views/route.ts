import { requireRecruitingApi, recruitingErrorResponse } from '@/lib/server/recruiting/access'
import {
  countOwnSavedViews,
  handleRecruitingRoute,
  insertSavedView,
  jsonOk,
  listSavedViews,
  parseSavedViewInput,
  readJson,
  SAVED_VIEW_LIMIT_PER_MEMBER,
  type SavedViewInput,
} from '@/lib/server/recruiting/queries'

export const dynamic = 'force-dynamic'

/** GET /api/recruiting/views — your personal views plus every shared view. */
export async function GET() {
  return handleRecruitingRoute(async () => {
    const guard = await requireRecruitingApi('access')
    if (!guard.ok) return guard.response
    const views = await listSavedViews(guard.access.db, guard.access.member.id)
    return jsonOk({ views }, { headers: { 'Cache-Control': 'private, no-store' } })
  })
}

/** POST /api/recruiting/views `{ name, shared, position, config }` — saves a view owned by you. */
export async function POST(request: Request) {
  return handleRecruitingRoute(async () => {
    const guard = await requireRecruitingApi('access')
    if (!guard.ok) return guard.response
    const parsed = parseSavedViewInput(await readJson(request))
    if (!parsed.ok) return recruitingErrorResponse(400, 'invalid_payload', 'The view could not be saved. Check its name.', parsed.field)
    if ((await countOwnSavedViews(guard.access.db, guard.access.member.id)) >= SAVED_VIEW_LIMIT_PER_MEMBER) {
      return recruitingErrorResponse(400, 'invalid_payload', `You can keep up to ${SAVED_VIEW_LIMIT_PER_MEMBER} views. Delete one first.`, 'name')
    }
    const view = await insertSavedView(guard.access.db, guard.access.member.id, parsed.value as SavedViewInput)
    return jsonOk({ view }, { status: 201 })
  })
}
