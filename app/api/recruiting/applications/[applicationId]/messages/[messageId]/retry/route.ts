import { NextResponse } from 'next/server'
import { requireRecruitingApi, recruitingErrorResponse, statusForRecruitingError } from '@/lib/server/recruiting/access'
import { dispatchMessage } from '@/lib/server/recruiting/mail/dispatch'
import { getMessageState, retryMessage } from '@/lib/server/recruiting/mail/store'

type Context = { params: Promise<{ applicationId: string; messageId: string }> }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const MESSAGES: Record<string, string> = {
  forbidden: 'You do not have permission to do this in recruiting.',
  not_found: 'Email not found.',
  invalid_state: 'This email is already being sent or was sent.',
}

// POST .../messages/[messageId]/retry → { ok, state, error? }: due now, then sent right away.
export async function POST(_request: Request, context: Context) {
  const guard = await requireRecruitingApi('access')
  if (!guard.ok) return guard.response
  const { applicationId, messageId } = await context.params
  if (!UUID.test(applicationId) || !UUID.test(messageId)) return recruitingErrorResponse(404, 'not_found', MESSAGES.not_found)
  try {
    const result = await retryMessage(guard.access.member.id, applicationId, messageId)
    if (!result.ok) {
      const code = (result.error ?? 'invalid_state') as 'forbidden' | 'not_found' | 'invalid_state'
      return recruitingErrorResponse(statusForRecruitingError(code), code, MESSAGES[code] ?? 'Could not retry.')
    }
    const dispatched = await dispatchMessage(messageId)
    const state = (await getMessageState(messageId)) ?? 'queued'
    return NextResponse.json({ ok: true, state, ...(dispatched.ok ? {} : { error: dispatched.error }) })
  } catch (error) {
    console.error('[recruiting] retry failed', error instanceof Error ? error.message : error)
    return recruitingErrorResponse(500, 'server_error', 'Could not retry the email.')
  }
}
