// Derived per-row values for the applications views. Computed once per data refresh so filters,
// sorting, grouping, the board and CSV export all read the same numbers.
import { getRecruitingIndicators, type RecruitingIndicators } from '@/lib/recruiting/indicators'
import { getRecruitingWarnings, hasKnockoutWarning, type RecruitingWarning } from '@/lib/recruiting/knockouts'
import {
  normalizeDepartmentName,
  normalizeDepartmentRatings,
  topDepartments,
  type RecruitingDepartment,
} from '@/lib/recruiting/constants'
import type { RecruitingApplicationListItem, RecruitingMemberSummary } from '@/lib/recruiting/types'

export type RecruitingRow = {
  id: string
  item: RecruitingApplicationListItem
  indicators: RecruitingIndicators
  warnings: RecruitingWarning[]
  knockout: boolean
  /** Normalized department ratings (legacy aliases migrated to canonical names). */
  departmentRatings: Record<string, number>
  /** Normalized final department name, if set. */
  finalDepartment: string | null
  /** All canonical departments tied for the highest rating (> 0), in form order. */
  topDepartments: RecruitingDepartment[]
  /** Display label for top department(s): single name, comma-joined ties, or null when all are 0. */
  topDepartment: string | null
  potentialCount: number
}

export type RecruitingViewContext = {
  viewerId: number
  members: Record<number, RecruitingMemberSummary>
  now: Date
}

export function topDepartment(ratings: Record<string, number> | null | undefined): string | null {
  const depts = topDepartments(ratings)
  if (depts.length === 0) return null
  return depts.length === 1 ? depts[0] : depts.join(', ')
}

export function buildRow(item: RecruitingApplicationListItem, now: Date): RecruitingRow {
  const warnings = getRecruitingWarnings(
    { ...item, id: item.id },
    { duplicateNameIds: item.duplicate_name ? new Set([item.id]) : undefined },
  )
  const departmentRatings = normalizeDepartmentRatings(item.department_ratings)
  const topDepts = topDepartments(departmentRatings)
  return {
    id: item.id,
    item,
    indicators: getRecruitingIndicators(item, now),
    warnings,
    knockout: hasKnockoutWarning(warnings),
    departmentRatings,
    finalDepartment: normalizeDepartmentName(item.final_department),
    topDepartments: topDepts,
    topDepartment: topDepts.length === 0 ? null : topDepts.length === 1 ? topDepts[0] : topDepts.join(', '),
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
