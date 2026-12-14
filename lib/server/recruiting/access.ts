import 'server-only'

// Who is asking and what they may do in recruiting. Built on getRequestMember(), so it works with
// real sessions and with the localhost-only DEV_AUTH_BYPASS. Data access always goes through the
// service role (./db.ts); the RPCs re-check the actor's capability.
//
// UI visibility: pages and the sidebar must additionally hide the workspace in Normal Member View
// (`canShowRecruitingWorkspace` in lib/recruiting/permissions.ts, effective board-tool rule in
// AGENTS.md). API routes use the real capabilities returned here.
import { cache } from 'react'
import { NextResponse } from 'next/server'
import type { RecruitingCapability } from '@/lib/recruiting/constants'
import { getRecruitingCapabilities, NO_RECRUITING_CAPABILITIES, RECRUITING_ADMIN_SCOPE } from '@/lib/recruiting/permissions'
import type { RecruitingApiError, RecruitingCapabilities } from '@/lib/recruiting/types'
import { getRequestMember } from '@/lib/server/requestMember'
import { getRecruitingDb, RecruitingSetupError, type RecruitingDbClient } from './db'

export type RecruitingAccessMember = {
  id: number
  name: string
  role: string | null
  department: string | null
  email: string | null
}

export type RecruitingAccess = {
  member: RecruitingAccessMember
  capabilities: RecruitingCapabilities
  hasRecruitingScope: boolean
  bookingUrl: string | null
  db: RecruitingDbClient
}

/** The signed-in member with recruiting capabilities, or null when signed out / no member row. Cached per request. */
export const getRecruitingAccess = cache(async (): Promise<RecruitingAccess | null> => {
  const { member } = await getRequestMember()
  if (!member) return null
  const db = getRecruitingDb()
  const [scope, booking] = await Promise.all([
    db.from('admin_assignments').select('scope').eq('member_id', member.id).eq('scope', RECRUITING_ADMIN_SCOPE).maybeSingle(),
    db.from('members_main').select('booking_url').eq('id', member.id).maybeSingle(),
  ])
  if (scope.error) console.error('[recruiting] could not read admin scope', scope.error.message)
  const hasRecruitingScope = !scope.error && Boolean(scope.data)
  const capabilities = getRecruitingCapabilities(member, hasRecruitingScope) ?? NO_RECRUITING_CAPABILITIES
  return {
    member: {
      id: member.id,
      name: member.Name?.trim() || 'Member',
      role: member.Role ?? null,
      department: member.Department ?? null,
      email: member['TBC Email'] ?? null,
    },
    capabilities,
    hasRecruitingScope,
    bookingUrl: (booking.data as { booking_url?: string | null } | null)?.booking_url ?? null,
    db,
  }
})

export function recruitingErrorResponse(status: number, error: RecruitingApiError['error'], message: string, field?: string) {
  const body: RecruitingApiError = { ok: false, error, message, ...(field ? { field } : {}) }
  return NextResponse.json(body, { status })
}

export type RecruitingApiGuard =
  | { ok: true; access: RecruitingAccess }
  | { ok: false; response: NextResponse<RecruitingApiError> }

/**
 * For route handlers:
 *   const guard = await requireRecruitingApi('access'); if (!guard.ok) return guard.response
 * 401 when signed out, 403 without the capability, 503 when recruiting is not set up.
 */
export async function requireRecruitingApi(capability: RecruitingCapability = 'access'): Promise<RecruitingApiGuard> {
  let access: RecruitingAccess | null
  try {
    access = await getRecruitingAccess()
  } catch (error) {
    if (error instanceof RecruitingSetupError) {
      return { ok: false, response: recruitingErrorResponse(503, 'setup_required', error.message) }
    }
    throw error
  }
  if (!access) return { ok: false, response: recruitingErrorResponse(401, 'unauthorized', 'Sign in with your member account.') }
  if (!access.capabilities[capability]) {
    return { ok: false, response: recruitingErrorResponse(403, 'forbidden', 'You do not have permission to do this in recruiting.') }
  }
  return { ok: true, access }
}

/** HTTP status for an RPC error code (shared by all recruiting routes). */
export function statusForRecruitingError(error: string): number {
  switch (error) {
    case 'forbidden': return 403
    case 'not_found': return 404
    case 'conflict':
    case 'invalid_transition':
    case 'duplicate_email':
    case 'overlap':
    case 'invalid_state':
    case 'form_frozen': return 409
    case 'rate_limited': return 429
    default: return 400
  }
}
