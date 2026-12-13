import 'server-only'

import { redirect } from 'next/navigation'
import { getRecruitingAccess, type RecruitingAccess } from '@/lib/server/recruiting/access'
import { pickSelectedCycle, RecruitingSetupError } from '@/lib/server/recruiting/db'
import { getCyclesForRequest } from '@/lib/server/recruiting/queries'
import type { RecruitingCycle } from '@/lib/recruiting/types'

export type RecruitingPageContext =
  | { kind: 'ok'; access: RecruitingAccess; cycles: RecruitingCycle[]; cycle: RecruitingCycle | null }
  | { kind: 'unavailable'; message: string }

/**
 * Shared server-side entry for recruiting pages: signed-in member with the `access` capability
 * (others are redirected), the cycles and the selected one from `?cycle=`.
 */
export async function loadRecruitingPage(requestedCycle: string | string[] | undefined): Promise<RecruitingPageContext> {
  let access: RecruitingAccess | null
  let cycles: RecruitingCycle[]
  try {
    access = await getRecruitingAccess()
    if (access?.capabilities.access) cycles = await getCyclesForRequest()
    else cycles = []
  } catch (error) {
    if (error instanceof RecruitingSetupError) return { kind: 'unavailable', message: error.message }
    throw error
  }
  if (!access) redirect('/signin')
  if (!access.capabilities.access) redirect('/home')
  const requested = Array.isArray(requestedCycle) ? requestedCycle[0] : requestedCycle
  return { kind: 'ok', access, cycles, cycle: pickSelectedCycle(cycles, requested) }
}
