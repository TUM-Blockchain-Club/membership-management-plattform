'use client'

import { use } from 'react'
import { DashboardContext } from '@/app/(dashboard)/_shell/DashboardContext'
import { StatisticsPage } from '@/app/(dashboard)/statistics/_components/StatisticsPage'

export default function Page() {
  const d = use(DashboardContext)!
  return <StatisticsPage statistics={d.statistics} membersVisibleByRole={d.membersVisibleByRole} />
}
