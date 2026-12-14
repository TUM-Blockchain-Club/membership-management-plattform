import { NextResponse } from 'next/server'
import { parseActionRequest, isApplicationUuid } from '@/app/dashboard/tabs/recruiting/actions/actionModel'
import { actionFailure, loadActionContext, runAction, serverFailure } from '@/app/dashboard/tabs/recruiting/actions/actionServer'
import { recruitingErrorResponse, requireRecruitingApi } from '@/lib/server/recruiting/access'
import type { RecruitingApiError } from '@/lib/recruiting/types'

export const dynamic = 'force-dynamic'

type Props = { params: Promise<{ applicationId: string }> }

const NO_STORE = { 'Cache-Control': 'private, no-store' }
const notFound = () => recruitingErrorResponse(404, 'not_found', 'This application does not exist any more.')

function failureResponse(failure: { status: number; error: string; message: string; field?: string }) {
  return recruitingErrorResponse(failure.status, failure.error as RecruitingApiError['error'], failure.message, failure.field)
}

/**
 * GET /api/recruiting/applications/[applicationId]/actions
 * Context for the action bar: viewer capabilities and booking link, the semester's automation
 * switch, and the members who can be co-interviewers.
 */
export async function GET(_request: Request, props: Props) {
  const guard = await requireRecruitingApi('access')
  if (!guard.ok) return guard.response
  const { applicationId } = await props.params
  if (!isApplicationUuid(applicationId)) return notFound()
  try {
    const context = await loadActionContext(guard.access, applicationId)
    return context ? NextResponse.json(context, { headers: NO_STORE }) : notFound()
  } catch (error) {
    return failureResponse(serverFailure(error, 'load action context'))
  }
}

/**
 * POST /api/recruiting/applications/[applicationId]/actions
 * `{ action, payload?, expected_updated_at }` → `RecruitingActionResponse`. Runs
 * `recruiting_transition` as the signed-in member, then sends the queued email immediately;
 * `message.state` is `sent`, `queued` (Mailgun not configured or a transient failure: the cron
 * retries) or `failed`.
 */
export async function POST(request: Request, props: Props) {
  const guard = await requireRecruitingApi('access')
  if (!guard.ok) return guard.response
  const { applicationId } = await props.params
  if (!isApplicationUuid(applicationId)) return notFound()

  let body: unknown
  try {
    body = await request.json()
  } catch {
    body = null
  }
  const parsed = parseActionRequest(body)
  if (!parsed.ok) return failureResponse(actionFailure('invalid_payload', parsed.field, parsed.message))

  try {
    const result = await runAction(guard.access, applicationId, parsed.action, parsed.payload, parsed.expectedUpdatedAt)
    if (!result.ok) return failureResponse(result)
    return NextResponse.json(result.response, { headers: NO_STORE })
  } catch (error) {
    return failureResponse(serverFailure(error, `run action ${parsed.action}`))
  }
}
