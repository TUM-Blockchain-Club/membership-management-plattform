import { NextResponse } from 'next/server'
import { recruitingErrorResponse, requireRecruitingApi, statusForRecruitingError } from '@/lib/server/recruiting/access'
import { countCycleApplications, getCycle, publishFormVersion, withPhase } from '@/lib/server/recruiting/db'
import { getCycleFormDefinition } from '@/lib/server/recruiting/queries'
import { validateFormDefinition } from '@/lib/recruiting/formSchema'
import { invalidBody, readJsonObject, unexpectedErrorResponse } from '../../shared'

export const dynamic = 'force-dynamic'

const FROZEN_MESSAGE = 'This semester already has applications, so its questions are frozen. Edit the form of a semester that has not received any yet.'
const CONFLICT_MESSAGE = 'The form of this semester changed since you opened the editor. Reload the page and make your changes again.'

/**
 * Publishes an edited application form as a new form version for one semester (form editor,
 * experiment). Board Members only (`edit_templates`), and only while the semester has no
 * applications. Body: `{ base_version, definition }`; `base_version` is the version the editor
 * started from. The database re-checks everything (`recruiting_publish_form_version`).
 */
export async function PUT(request: Request, { params }: { params: Promise<{ cycleId: string }> }) {
  const guard = await requireRecruitingApi('edit_templates')
  if (!guard.ok) return guard.response
  const { cycleId } = await params
  const body = await readJsonObject(request)
  if (!body) return invalidBody()
  const baseVersion = body.base_version
  if (typeof baseVersion !== 'number' || !Number.isInteger(baseVersion)) {
    return recruitingErrorResponse(400, 'invalid_payload', 'base_version must be the form version the editor started from.', 'base_version')
  }

  try {
    const { db, member } = guard.access
    const cycle = await getCycle(cycleId, db)
    if (!cycle) return recruitingErrorResponse(404, 'not_found', 'This semester does not exist (any more).')
    if (cycle.form_version !== baseVersion) return recruitingErrorResponse(409, 'conflict', CONFLICT_MESSAGE, 'base_version')
    if (await countCycleApplications(cycle.id, db) > 0) return recruitingErrorResponse(409, 'form_frozen', FROZEN_MESSAGE)
    const base = await getCycleFormDefinition(cycle, db)
    if (!base) return recruitingErrorResponse(409, 'invalid_state', `Form version ${cycle.form_version} is missing.`)

    const checked = validateFormDefinition(body.definition, { base, version: baseVersion })
    if (!checked.ok) {
      const [first] = checked.issues
      return NextResponse.json(
        { ok: false, error: 'invalid_payload', message: first.message, ...(first.field ? { field: first.field } : {}), issues: checked.issues },
        { status: 400 },
      )
    }

    const result = await publishFormVersion({ actorMemberId: member.id, cycleId: cycle.id, baseVersion, definition: checked.definition })
    if (!result.ok) {
      const status = statusForRecruitingError(result.error)
      switch (result.error) {
        case 'form_frozen': return recruitingErrorResponse(status, 'form_frozen', FROZEN_MESSAGE)
        case 'conflict': return recruitingErrorResponse(status, 'conflict', CONFLICT_MESSAGE, 'base_version')
        case 'forbidden': return recruitingErrorResponse(status, 'forbidden', 'Only board members can edit the application form.')
        case 'not_found': return recruitingErrorResponse(status, 'not_found', 'This semester does not exist (any more).')
        default:
          return recruitingErrorResponse(status, result.error,
            `The database rejected the form${result.field ? ` at “${result.field}”` : ''}${result.reason ? ` (${result.reason})` : ''}.`, result.field)
      }
    }
    return NextResponse.json({ ok: true, version: result.version, cycle: withPhase(result.cycle) })
  } catch (error) {
    return unexpectedErrorResponse(error, 'PUT /api/recruiting/cycles/[cycleId]/form')
  }
}
