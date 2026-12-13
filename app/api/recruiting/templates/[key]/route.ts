import { NextResponse } from 'next/server'
import { recruitingErrorResponse, requireRecruitingApi, statusForRecruitingError } from '@/lib/server/recruiting/access'
import { RecruitingSetupError, updateTemplate } from '@/lib/server/recruiting/db'
import { RECRUITING_LIMITS, RECRUITING_TEMPLATE_KEYS, type RecruitingTemplateKey } from '@/lib/recruiting/constants'
import {
  findMissingRequiredVariables,
  RECRUITING_TEMPLATE_DEFINITIONS,
  RECRUITING_TEMPLATE_VARIABLE_LABELS,
  type RecruitingTemplateVariable,
} from '@/lib/recruiting/templateDefinitions'

export const dynamic = 'force-dynamic'

const isTemplateKey = (key: string): key is RecruitingTemplateKey => (RECRUITING_TEMPLATE_KEYS as readonly string[]).includes(key)

function missingVariableMessage(key: RecruitingTemplateKey, variable: string) {
  const label = RECRUITING_TEMPLATE_VARIABLE_LABELS[variable as RecruitingTemplateVariable]
  return `Add {{${variable}}}${label ? ` (${label.charAt(0).toLowerCase()}${label.slice(1)})` : ''} to the subject or text: the ${RECRUITING_TEMPLATE_DEFINITIONS[key].label.toLowerCase()} email needs it.`
}

/** Saves a template. Board Members only (`edit_templates`). Body: `{ subject, body_md }`. */
export async function PUT(request: Request, { params }: { params: Promise<{ key: string }> }) {
  const guard = await requireRecruitingApi('edit_templates')
  if (!guard.ok) return guard.response
  const { key } = await params
  if (!isTemplateKey(key)) return recruitingErrorResponse(404, 'not_found', 'This email template does not exist.')

  let body: unknown
  try {
    body = await request.json()
  } catch {
    body = null
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return recruitingErrorResponse(400, 'invalid_payload', 'Send a JSON object.')
  const { subject, body_md: bodyMd } = body as Record<string, unknown>
  if (typeof subject !== 'string' || !subject.trim()) return recruitingErrorResponse(400, 'invalid_payload', 'Enter a subject.', 'subject')
  if (subject.trim().length > RECRUITING_LIMITS.templateSubjectMaxLength) {
    return recruitingErrorResponse(400, 'invalid_payload', `The subject can be at most ${RECRUITING_LIMITS.templateSubjectMaxLength} characters.`, 'subject')
  }
  if (typeof bodyMd !== 'string' || !bodyMd.trim()) return recruitingErrorResponse(400, 'invalid_payload', 'Write the email text.', 'body_md')
  if (bodyMd.trim().length > RECRUITING_LIMITS.templateBodyMaxLength) {
    return recruitingErrorResponse(400, 'invalid_payload', `The text can be at most ${RECRUITING_LIMITS.templateBodyMaxLength} characters.`, 'body_md')
  }
  const missing = findMissingRequiredVariables(key, subject, bodyMd)
  if (missing.length > 0) return recruitingErrorResponse(400, 'missing_variable', missingVariableMessage(key, missing[0]), missing[0])

  try {
    const result = await updateTemplate({ actorMemberId: guard.access.member.id, key, subject: subject.trim(), bodyMd })
    if (!result.ok) {
      const status = statusForRecruitingError(result.error)
      switch (result.error) {
        case 'missing_variable':
          return recruitingErrorResponse(status, 'missing_variable', missingVariableMessage(key, result.field ?? ''), result.field)
        case 'forbidden':
          return recruitingErrorResponse(status, 'forbidden', 'Only board members can edit email templates.')
        case 'not_found':
          return recruitingErrorResponse(status, 'not_found', 'This email template does not exist.')
        default:
          return recruitingErrorResponse(status, result.error, 'The subject or text is not valid.', result.field)
      }
    }
    return NextResponse.json({ ok: true, template: result.template })
  } catch (error) {
    if (error instanceof RecruitingSetupError) return recruitingErrorResponse(503, 'setup_required', error.message)
    console.error('[recruiting] PUT /api/recruiting/templates/[key] failed', error)
    return recruitingErrorResponse(500, 'server_error', 'Something went wrong. Please try again.')
  }
}
