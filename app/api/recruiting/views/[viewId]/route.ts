import { requireRecruitingApi, recruitingErrorResponse } from '@/lib/server/recruiting/access'
import {
  deleteSavedView,
  getSavedView,
  handleRecruitingRoute,
  isUuid,
  jsonOk,
  parseSavedViewInput,
  readJson,
  updateSavedView,
} from '@/lib/server/recruiting/queries'

type Context = { params: Promise<{ viewId: string }> }

/** 404 when the view does not exist or is someone else's private view; 403 for someone else's shared view. */
async function ownership(db: Parameters<typeof getSavedView>[0], viewId: string, memberId: number) {
  if (!isUuid(viewId)) return recruitingErrorResponse(404, 'not_found', 'This view does not exist.')
  const view = await getSavedView(db, viewId)
  if (!view || (!view.shared && view.owner_member_id !== memberId)) return recruitingErrorResponse(404, 'not_found', 'This view does not exist.')
  if (view.owner_member_id !== memberId) return recruitingErrorResponse(403, 'forbidden', 'Only the person who created a view can change it.')
  return null
}

/** PATCH /api/recruiting/views/[viewId] — rename, share, reorder or update your own view. */
export async function PATCH(request: Request, { params }: Context) {
  return handleRecruitingRoute(async () => {
    const guard = await requireRecruitingApi('access')
    if (!guard.ok) return guard.response
    const { viewId } = await params
    const denied = await ownership(guard.access.db, viewId, guard.access.member.id)
    if (denied) return denied
    const parsed = parseSavedViewInput(await readJson(request), true)
    if (!parsed.ok) return recruitingErrorResponse(400, 'invalid_payload', 'The view could not be saved.', parsed.field)
    const view = await updateSavedView(guard.access.db, guard.access.member.id, viewId, parsed.value)
    if (!view) return recruitingErrorResponse(404, 'not_found', 'This view does not exist.')
    return jsonOk({ view })
  })
}

/** DELETE /api/recruiting/views/[viewId] — deletes your own view. */
export async function DELETE(_request: Request, { params }: Context) {
  return handleRecruitingRoute(async () => {
    const guard = await requireRecruitingApi('access')
    if (!guard.ok) return guard.response
    const { viewId } = await params
    const denied = await ownership(guard.access.db, viewId, guard.access.member.id)
    if (denied) return denied
    const deleted = await deleteSavedView(guard.access.db, guard.access.member.id, viewId)
    if (!deleted) return recruitingErrorResponse(404, 'not_found', 'This view does not exist.')
    return jsonOk({ deleted: true })
  })
}
