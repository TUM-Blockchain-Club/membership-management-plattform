import { NextResponse } from 'next/server'
import { isApplicationUuid } from '@/app/dashboard/tabs/recruiting/actions/actionModel'
import { buildActionPreview, serverFailure } from '@/app/dashboard/tabs/recruiting/actions/actionServer'
import type { RecruitingActionPreviewResponse } from '@/app/dashboard/tabs/recruiting/actions/actionTypes'
import { isRecruitingAction } from '@/lib/recruiting/pipeline'
import { recruitingErrorResponse, requireRecruitingApi } from '@/lib/server/recruiting/access'
import type { RecruitingApiError } from '@/lib/recruiting/types'

export const dynamic = 'force-dynamic'

type Props = { params: Promise<{ applicationId: string }> }

/**
 * POST /api/recruiting/applications/[applicationId]/actions/preview  `{ action }`
 * The exact email the action would send now (for the approval pop-up), or `email: null`.
 */
export async function POST(request: Request, props: Props) {
  const guard = await requireRecruitingApi('access')
  if (!guard.ok) return guard.response
  const { applicationId } = await props.params
  if (!isApplicationUuid(applicationId)) return recruitingErrorResponse(404, 'not_found', 'This application does not exist any more.')
  const body = (await request.json().catch(() => null)) as { action?: unknown } | null
  const action = body?.action
  if (!isRecruitingAction(action)) return recruitingErrorResponse(400, 'invalid_payload', 'Unknown action.', 'action')
  try {
    const preview = await buildActionPreview(guard.access, applicationId, action)
    if (!preview) return recruitingErrorResponse(404, 'not_found', 'This application does not exist any more.')
    const response: RecruitingActionPreviewResponse = {
      ok: true, action, automation_enabled: preview.automationEnabled, email: preview.email, ...(preview.email ?? {}),
    }
    return NextResponse.json(response, { headers: { 'Cache-Control': 'private, no-store' } })
  } catch (error) {
    const failure = serverFailure(error, 'preview action email')
    return recruitingErrorResponse(failure.status, failure.error as RecruitingApiError['error'], failure.message)
  }
}
