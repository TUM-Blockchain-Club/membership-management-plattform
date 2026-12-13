import { RECRUITING_LIMITS } from '@/lib/recruiting/constants'
import { requireRecruitingApi, recruitingErrorResponse } from '@/lib/server/recruiting/access'
import { addNote } from '@/lib/server/recruiting/db'
import { handleRecruitingRoute, isUuid, jsonOk, readJson, rpcErrorResponse } from '@/lib/server/recruiting/queries'

type Context = { params: Promise<{ applicationId: string }> }

/** POST /api/recruiting/applications/[applicationId]/notes `{ body }` */
export async function POST(request: Request, { params }: Context) {
  return handleRecruitingRoute(async () => {
    const guard = await requireRecruitingApi('access')
    if (!guard.ok) return guard.response
    const { applicationId } = await params
    if (!isUuid(applicationId)) return recruitingErrorResponse(404, 'not_found', 'This application does not exist.')
    const payload = await readJson(request) as { body?: unknown } | undefined
    const body = typeof payload?.body === 'string' ? payload.body.trim() : ''
    if (!body || [...body].length > RECRUITING_LIMITS.noteMaxLength) {
      return recruitingErrorResponse(400, 'invalid_payload', `Notes need 1 to ${RECRUITING_LIMITS.noteMaxLength} characters.`, 'body')
    }
    const result = await addNote(guard.access.member.id, applicationId, body)
    if (!result.ok) return rpcErrorResponse(result)
    return jsonOk({ note: result.note }, { status: 201 })
  })
}
