import type { Metadata } from 'next'
import { redirect } from 'next/navigation'
import { loadDashboard } from '@/app/dashboard/tabs/recruiting/dashboard/dashboardData'
import { RecruitingDashboard } from '@/app/dashboard/tabs/recruiting/dashboard/RecruitingDashboard'
import { RecruitingNotice } from '@/app/dashboard/tabs/recruiting/settings/RecruitingNotice'
import { getRecruitingAccess } from '@/lib/server/recruiting/access'
import { RecruitingSetupError, resolveSelectedCycle } from '@/lib/server/recruiting/db'

export const metadata: Metadata = {
  title: 'Recruiting Dashboard – TBC Member Portal',
  description: 'What needs attention in recruiting, and the numbers for the semester',
}

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = await searchParams
  let access
  let data
  try {
    access = await getRecruitingAccess()
    if (access?.capabilities.access) {
      const { cycle } = await resolveSelectedCycle(params.cycle, access.db)
      data = await loadDashboard(access.db, cycle)
    }
  } catch (error) {
    if (error instanceof RecruitingSetupError) {
      return <RecruitingNotice kind="unavailable" title={error.message}>The IT team needs to finish the recruiting setup first.</RecruitingNotice>
    }
    throw error
  }
  if (!access) redirect('/signin')
  if (!access.capabilities.access || !data) redirect('/home')

  // Keyed by cycle so switching semesters starts with that semester's server data.
  return <RecruitingDashboard key={data.cycle?.id ?? 'none'} initial={data} canManageCycles={access.capabilities.manage_cycles} />
}
