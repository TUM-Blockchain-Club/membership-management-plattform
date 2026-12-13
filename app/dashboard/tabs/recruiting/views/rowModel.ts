// Derived per-row values for the applications views. Computed once per data refresh so filters,
// sorting, grouping, the board and CSV export all read the same numbers.
import { getRecruitingIndicators, type RecruitingIndicators } from '@/lib/recruiting/indicators'
import { getRecruitingWarnings, hasKnockoutWarning, type RecruitingWarning } from '@/lib/recruiting/knockouts'
import { RECRUITING_DEPARTMENTS } from '@/lib/recruiting/constants'
import type { RecruitingApplicationListItem, RecruitingMemberSummary } from '@/lib/recruiting/types'

export type RecruitingRow = {
  id: string
  item: RecruitingApplicationListItem
  indicators: RecruitingIndicators
  warnings: RecruitingWarning[]
  knockout: boolean
  /** Department(s) with the highest rating; ties keep form order. Null when all are 0. */
  topDepartment: string | null
  potentialCount: number
}

export type RecruitingViewContext = {
  viewerId: number
  members: Record<number, RecruitingMemberSummary>
  now: Date
}

export function topDepartment(ratings: Record<string, number>): string | null {
  let best: string | null = null
  let bestValue = 0
  for (const department of RECRUITING_DEPARTMENTS) {
    const value = ratings?.[department] ?? 0
    if (value > bestValue) {
      best = department
      bestValue = value
    }
  }
  return best
}

export function buildRow(item: RecruitingApplicationListItem, now: Date): RecruitingRow {
  const warnings = getRecruitingWarnings(
    { ...item, id: item.id },
    { duplicateNameIds: item.duplicate_name ? new Set([item.id]) : undefined },
  )
  return {
    id: item.id,
    item,
    indicators: getRecruitingIndicators(item, now),
    warnings,
    knockout: hasKnockoutWarning(warnings),
    topDepartment: topDepartment(item.department_ratings),
    potentialCount: item.potential_mark_member_ids.length,
  }
}

export function buildRows(items: RecruitingApplicationListItem[], now: Date): RecruitingRow[] {
  return items.map((item) => buildRow(item, now))
}

export function memberName(context: Pick<RecruitingViewContext, 'members'>, id: number | null | undefined): string {
  if (id === null || id === undefined) return ''
  return context.members[id]?.name ?? `Member #${id}`
}
