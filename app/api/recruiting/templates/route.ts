import { NextResponse } from 'next/server'
import { recruitingErrorResponse, requireRecruitingApi } from '@/lib/server/recruiting/access'
import { RecruitingSetupError } from '@/lib/server/recruiting/db'
import { loadRecruitingTemplates } from '@/app/dashboard/tabs/recruiting/templates/loadTemplates'

export const dynamic = 'force-dynamic'

/**
 * The seven email templates. Everyone with recruiting access may read them; `can_edit` says whether
 * the viewer may save (Board Members). `editors` maps `updated_by` ids to names.
 */
export async function GET() {
  const guard = await requireRecruitingApi('access')
  if (!guard.ok) return guard.response
  try {
    const { templates, editors } = await loadRecruitingTemplates(guard.access.db)
    return NextResponse.json({ ok: true, templates, can_edit: guard.access.capabilities.edit_templates, editors })
  } catch (error) {
    if (error instanceof RecruitingSetupError) return recruitingErrorResponse(503, 'setup_required', error.message)
    console.error('[recruiting] GET /api/recruiting/templates failed', error)
    return recruitingErrorResponse(500, 'server_error', 'Something went wrong. Please try again.')
  }
}
