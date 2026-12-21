import { NextResponse } from 'next/server'
import { isRecruitingCycleId } from '@/lib/recruiting/constants'
import { requireRecruitingApi, recruitingErrorResponse } from '@/lib/server/recruiting/access'
import { addManualApplication } from '@/lib/server/recruiting/db'
import { handleRecruitingRoute, jsonOk, readJson, rpcErrorResponse } from '@/lib/server/recruiting/queries'
import type { RecruitingAnswers } from '@/lib/recruiting/formDefinition'

const INCOMING_CV_PATH = /^incoming\/[A-Za-z0-9][A-Za-z0-9._-]{0,127}\.pdf$/

/**
 * POST /api/recruiting/applications/manual `{ cycle_id, answers, cv_path?, is_test? }` — adds an
 * applicant by hand (also after the deadline). The RPC validates every answer against the cycle's
 * form and records who added it; no email is sent.
 */
export async function POST(request: Request) {
  return handleRecruitingRoute(async () => {
    const guard = await requireRecruitingApi('access')
    if (!guard.ok) return guard.response
    const body = await readJson(request) as { cycle_id?: unknown; answers?: unknown; cv_path?: unknown; is_test?: unknown } | undefined
    if (!body || typeof body !== 'object') return recruitingErrorResponse(400, 'invalid_payload', 'Send { cycle_id, answers }.', 'body')
    if (!isRecruitingCycleId(body.cycle_id)) return recruitingErrorResponse(400, 'invalid_payload', 'Choose a semester.', 'cycle_id')
    if (!body.answers || typeof body.answers !== 'object' || Array.isArray(body.answers)) {
      return recruitingErrorResponse(400, 'invalid_payload', 'Answers are missing.', 'answers')
    }
    const cvPath = body.cv_path === undefined || body.cv_path === null || body.cv_path === '' ? null : body.cv_path
    if (cvPath !== null && (typeof cvPath !== 'string' || !INCOMING_CV_PATH.test(cvPath))) {
      return recruitingErrorResponse(400, 'invalid_payload', 'Upload the CV again.', 'cv_path')
    }
    if (body.is_test !== undefined && typeof body.is_test !== 'boolean') {
      return recruitingErrorResponse(400, 'invalid_payload', 'The test flag must be true or false.', 'is_test')
    }
    const isTest = body.is_test === true
    const result = await addManualApplication({
      actorMemberId: guard.access.member.id,
      cycleId: body.cycle_id,
      answers: body.answers as RecruitingAnswers,
      cvPath,
      ...(isTest ? { isTest: true } : {}),
    })
    if (!result.ok) {
      if (result.error === 'duplicate_email') {
        const rawEmail = (body.answers as Record<string, unknown>).email
        const emailNormalized = typeof rawEmail === 'string' ? rawEmail.trim().toLowerCase() : ''
        if (emailNormalized) {
          const { data: existing } = await guard.access.db
            .from('recruiting_applications')
            .select('id')
            .eq('cycle_id', body.cycle_id)
            .eq('email_normalized', emailNormalized)
            .maybeSingle()
          const existingId = (existing as { id?: string } | null)?.id
          if (existingId) {
            return NextResponse.json(
              {
                ok: false,
                error: 'duplicate_email',
                message: 'Someone with this email already applied in this semester.',
                ...(result.field ? { field: result.field } : {}),
                existing_application_id: existingId,
              },
              { status: 409 },
            )
          }
        }
      }
      return rpcErrorResponse(result)
    }
    return jsonOk({ application_id: result.application_id, reference: result.reference, cycle_id: result.cycle_id }, { status: 201 })
  })
}
