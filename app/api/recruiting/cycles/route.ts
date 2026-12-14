import { NextResponse } from 'next/server'
import { recruitingErrorResponse, requireRecruitingApi } from '@/lib/server/recruiting/access'
import { createCycle, listCycles, withPhase } from '@/lib/server/recruiting/db'
import { cycleNameForId, validateCycleId } from '@/app/dashboard/tabs/recruiting/cycles/cycleForm'
import {
  cycleRpcErrorResponse,
  invalidBody,
  parseCycleWindow,
  readJsonObject,
  unexpectedErrorResponse,
  validationErrorResponse,
} from './shared'

export const dynamic = 'force-dynamic'

/** Every semester, newest first, with its phase. Anyone with recruiting access. */
export async function GET() {
  const guard = await requireRecruitingApi('access')
  if (!guard.ok) return guard.response
  try {
    return NextResponse.json({ ok: true, cycles: await listCycles(guard.access.db) })
  } catch (error) {
    return unexpectedErrorResponse(error, 'GET /api/recruiting/cycles')
  }
}

/**
 * Creates a semester (and with it its applications table). Every Board Member (`create_cycles`).
 * Body: `{ id, opens_at, closes_at, screening_due_at, automation_enabled? }`. The name always follows
 * the id (`sose-2027` → `SoSe 27`, `wise-2027-28` → `WiSe 27/28`); a `name` in the body is ignored.
 */
export async function POST(request: Request) {
  const guard = await requireRecruitingApi('create_cycles')
  if (!guard.ok) return guard.response
  const body = await readJsonObject(request)
  if (!body) return invalidBody()
  if (body.automation_enabled !== undefined && typeof body.automation_enabled !== 'boolean') {
    return recruitingErrorResponse(400, 'invalid_payload', 'automation_enabled must be true or false.', 'automation_enabled')
  }
  try {
    const cycles = await listCycles(guard.access.db)
    const idProblem = validateCycleId(body.id, cycles)
    if (idProblem) return validationErrorResponse(idProblem)
    const id = body.id as string
    const name = cycleNameForId(id)!
    const parsed = parseCycleWindow(body, cycles, id)
    if (!parsed.ok) return validationErrorResponse(parsed.problem)

    const result = await createCycle({
      actorMemberId: guard.access.member.id,
      id,
      name,
      opensAt: parsed.window.opens_at,
      closesAt: parsed.window.closes_at,
      screeningDueAt: parsed.window.screening_due_at,
      automationEnabled: body.automation_enabled ?? true,
    })
    if (!result.ok) return cycleRpcErrorResponse(result, { id, window: parsed.window, cycles, action: 'create' })
    return NextResponse.json({ ok: true, cycle: withPhase(result.cycle) }, { status: 201 })
  } catch (error) {
    return unexpectedErrorResponse(error, 'POST /api/recruiting/cycles')
  }
}
