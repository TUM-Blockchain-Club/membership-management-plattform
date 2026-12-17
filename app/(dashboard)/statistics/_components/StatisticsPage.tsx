import { Building2Icon, UserCheckIcon, UserRoundIcon, UsersIcon } from 'lucide-react'
import { DepartmentBreakdown, StatusBreakdown } from '@/components/dashboard/Breakdowns'
import { StatCard } from '@/components/dashboard/StatCard'
import type { DashboardMember, DashboardStatistics } from '@/components/dashboard/types'

export function StatisticsPage({
  statistics,
  membersVisibleByRole,
}: {
  statistics: DashboardStatistics
  membersVisibleByRole: DashboardMember[]
}) {
  return (
    <div>
      <h2 className="mb-4 text-xl font-bold text-white sm:mb-6 sm:text-2xl">Organization Statistics</h2>

      <div className="mb-6 grid grid-cols-2 gap-3 sm:mb-8 sm:gap-4 md:gap-6 lg:grid-cols-4">
        <StatCard
          title="Total Members"
          value={statistics.total}
          icon={<UsersIcon className="size-5 sm:size-6 md:size-8" />}
          color="blue"
        />
        <StatCard
          title="Active Members"
          value={statistics.active}
          icon={<UserCheckIcon className="size-5 sm:size-6 md:size-8" />}
          color="green"
        />
        <StatCard
          title="Departments"
          value={statistics.departments}
          icon={<Building2Icon className="size-5 sm:size-6 md:size-8" />}
          color="purple"
        />
        <StatCard
          title="Ex-Core Members"
          value={statistics.exCore}
          icon={<UserRoundIcon className="size-5 sm:size-6 md:size-8" />}
          color="orange"
        />
      </div>

      <div className="grid grid-cols-1 gap-4 sm:gap-6 lg:grid-cols-2">
        <DepartmentBreakdown members={membersVisibleByRole.filter((member) => member.Status === 'Active')} />
        <StatusBreakdown members={membersVisibleByRole} />
      </div>
    </div>
  )
}
