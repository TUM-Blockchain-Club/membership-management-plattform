'use client'

import { use } from 'react'
import { DashboardContext } from '@/app/(dashboard)/_shell/DashboardContext'
import { AttendancePage } from '@/app/(dashboard)/attendance/_components/AttendancePage'

export default function AttendancePageRoute() {
  const dashboard = use(DashboardContext)!
  const isBoard = dashboard.effectiveCanManageBoardTools

  return (
    <AttendancePage
      isBoard={Boolean(isBoard)}
      allMembers={dashboard.membersVisibleByRole}
    />
  )
}
