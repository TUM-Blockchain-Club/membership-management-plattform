import { NextResponse } from 'next/server'
import { recruitingErrorResponse, requireRecruitingApi } from '@/lib/server/recruiting/access'
import { listCycles, updateCycleDates, withPhase } from '@/lib/server/recruiting/db'
import { validateCycleName } from '@/app/dashboard/tabs/recruiting/cycles/cycleForm'
import {
  cycleRpcErrorResponse,
  invalidBody,
  parseCycleWindow,
  readJsonObject,
  unexpectedErrorResponse,
  validationErrorResponse,
} from '../shared'

export const dynamic = 'force-dynamic'

/**
 * Changes a semester's three dates (and optionally its name or automation switch). Board Members only
 * (`manage_cycles`).
 * Body: `{ opens_at, closes_at, screening_due_at, name?, automation_enabled? }`.
 */
export async function PATCH(request: Request, { params }: { params: Promise<{ cycleId: string }> }) {
  const guard = await requireRecruitingApi('manage_cycles')
  if (!guard.ok) return guard.response
  const { cycleId } = await params
  const body = await readJsonObject(request)
  if (!body) return invalidBody()
  if (body.name !== undefined && body.name !== null) {
    const nameProblem = validateCycleName(body.name)
    if (nameProblem) return validationErrorResponse(nameProblem)
  }
  if (body.automation_enabled !== undefined && body.automation_enabled !== null && typeof body.automation_enabled !== 'boolean') {
    return recruitingErrorResponse(400, 'invalid_payload', 'automation_enabled must be true or false.', 'automation_enabled')
  }
  try {
    const cycles = await listCycles(guard.access.db)
    if (!cycles.some((cycle) => cycle.id === cycleId)) {
      return recruitingErrorResponse(404, 'not_found', 'This semester does not exist (any more).')
    }
    const parsed = parseCycleWindow(body, cycles, cycleId)
    if (!parsed.ok) return validationErrorResponse(parsed.problem)

    const result = await updateCycleDates({
      actorMemberId: guard.access.member.id,
      id: cycleId,
      opensAt: parsed.window.opens_at,
      closesAt: parsed.window.closes_at,
      screeningDueAt: parsed.window.screening_due_at,
      name: typeof body.name === 'string' ? body.name.trim() : null,
      automationEnabled: typeof body.automation_enabled === 'boolean' ? body.automation_enabled : null,
    })
    if (!result.ok) return cycleRpcErrorResponse(result, { id: cycleId, window: parsed.window, cycles })
    return NextResponse.json({ ok: true, cycle: withPhase(result.cycle) })
  } catch (error) {
    return unexpectedErrorResponse(error, 'PATCH /api/recruiting/cycles/[cycleId]')
  }
}
