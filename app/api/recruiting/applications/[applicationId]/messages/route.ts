import { NextResponse } from 'next/server'
import { requireRecruitingApi, recruitingErrorResponse } from '@/lib/server/recruiting/access'
import { listApplicationMessages } from '@/lib/server/recruiting/mail/history'

type Context = { params: Promise<{ applicationId: string }> }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

// GET /api/recruiting/applications/[applicationId]/messages → RecruitingMessagesResponse
export async function GET(_request: Request, context: Context) {
  const guard = await requireRecruitingApi('access')
  if (!guard.ok) return guard.response
  const { applicationId } = await context.params
  if (!UUID.test(applicationId)) return recruitingErrorResponse(404, 'not_found', 'Application not found.')
  try {
    const result = await listApplicationMessages(guard.access.db, applicationId)
    if (!result) return recruitingErrorResponse(404, 'not_found', 'Application not found.')
    return NextResponse.json(result, { headers: { 'Cache-Control': 'no-store' } })
  } catch (error) {
    console.error('[recruiting] messages lookup failed', error instanceof Error ? error.message : error)
    return recruitingErrorResponse(500, 'server_error', 'Could not load the email history.')
  }
}
