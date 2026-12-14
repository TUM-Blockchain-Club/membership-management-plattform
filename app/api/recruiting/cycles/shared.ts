import 'server-only'

// Request parsing and error mapping shared by /api/recruiting/cycles and /api/recruiting/cycles/[cycleId].
import { recruitingErrorResponse, statusForRecruitingError } from '@/lib/server/recruiting/access'
import { RecruitingSetupError } from '@/lib/server/recruiting/db'
import type { RecruitingCycle, RecruitingCycleResult } from '@/lib/recruiting/types'
import {
  findOverlappingCycle,
  normalizeTimestamp,
  overlapMessage,
  validateCycleWindow,
  type CycleValidationError,
  type CycleWindow,
} from '@/app/dashboard/tabs/recruiting/cycles/cycleForm'

export async function readJsonObject(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const body = await request.json()
    return body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : null
  } catch {
    return null
  }
}

export function invalidBody() {
  return recruitingErrorResponse(400, 'invalid_payload', 'Send a JSON object.')
}

export function validationErrorResponse(problem: CycleValidationError) {
  return recruitingErrorResponse(statusForRecruitingError(problem.error), problem.error, problem.message, problem.field)
}

/** Parses and checks the three dates; returns normalised UTC ISO strings or the first problem. */
export function parseCycleWindow(
  body: Record<string, unknown>,
  cycles: RecruitingCycle[],
  ignoreId: string | null,
): { ok: true; window: CycleWindow } | { ok: false; problem: CycleValidationError } {
  const window = {
    opens_at: normalizeTimestamp(body.opens_at),
    closes_at: normalizeTimestamp(body.closes_at),
    screening_due_at: normalizeTimestamp(body.screening_due_at),
  }
  const problem = validateCycleWindow(window, cycles, ignoreId)
  if (problem) return { ok: false, problem }
  return { ok: true, window: window as CycleWindow }
}

/** Turns an RPC business error into a helpful JSON response. */
export function cycleRpcErrorResponse(
  result: Extract<RecruitingCycleResult, { ok: false }>,
  context: { id: string; window: CycleWindow; cycles: RecruitingCycle[]; action?: 'create' | 'update' },
) {
  const status = statusForRecruitingError(result.error)
  switch (result.error) {
    case 'overlap': {
      const other = findOverlappingCycle(context.window, context.cycles, context.id)
      return recruitingErrorResponse(status, 'overlap', other
        ? overlapMessage(other)
        : 'The application window overlaps another semester. Only one semester can take applications at a time.', 'opens_at')
    }
    case 'conflict':
      return recruitingErrorResponse(status, 'conflict', `A semester with the id ${context.id} already exists. Edit its dates instead.`, 'id')
    case 'not_found':
      return recruitingErrorResponse(status, 'not_found', 'This semester does not exist (any more).')
    case 'forbidden':
      return recruitingErrorResponse(status, 'forbidden', context.action === 'create'
        ? 'Only Board Members can create semesters.'
        : 'Only the President and Vice President can change semesters.')
    case 'invalid_payload': {
      if (result.field === 'dates') {
        return recruitingErrorResponse(status, 'invalid_payload',
          'Applications must close after they open, and the screening deadline cannot be before the closing time.', 'closes_at')
      }
      if (result.field === 'name') return recruitingErrorResponse(status, 'invalid_payload', 'The name must be 1–80 characters.', 'name')
      if (result.field === 'id') return recruitingErrorResponse(status, 'invalid_payload', 'The semester id must look like wise-2027-28 or sose-2027.', 'id')
      return recruitingErrorResponse(status, 'invalid_payload', 'Some of the values are not valid.', result.field)
    }
    default:
      return recruitingErrorResponse(status, result.error, 'The semester could not be saved.', result.field)
  }
}

export function unexpectedErrorResponse(error: unknown, what: string) {
  if (error instanceof RecruitingSetupError) return recruitingErrorResponse(503, 'setup_required', error.message)
  console.error(`[recruiting] ${what} failed`, error)
  return recruitingErrorResponse(500, 'server_error', 'Something went wrong. Please try again.')
}
