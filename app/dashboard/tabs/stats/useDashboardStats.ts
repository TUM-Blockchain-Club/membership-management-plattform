import { useMemo } from 'react'
import type { DashboardMember, DashboardStats } from '@/app/components/dashboard/types'

/**
 * Advisors count as active members in the statistics. This is for counting only;
 * access checks have their own rules (see `canReceiveAdminAccess` for admin access).
 */
export function countsAsActiveMember(member: Pick<DashboardMember, 'Status'>): boolean {
  return member.Status === 'Active' || member.Status === 'Advisor'
}

export function useDashboardStats(membersVisibleByRole: DashboardMember[]): DashboardStats {
  return useMemo(() => {
    const deptSet = new Set<string>()
    membersVisibleByRole.forEach((m) => {
      if (m.Department) {
        m.Department
          .split(',')
          .map((d) => d.trim())
          .filter(Boolean)
          .forEach((d) => deptSet.add(d))
      }
    })

    return {
      total: membersVisibleByRole.length,
      active: membersVisibleByRole.filter(countsAsActiveMember).length,
      departments: deptSet.size,
      exCore: membersVisibleByRole.filter((m) => m.Role === 'Ex-Core Member').length,
    }
  }, [membersVisibleByRole])
}
