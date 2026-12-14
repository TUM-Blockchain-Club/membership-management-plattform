import type { ReactNode } from 'react'
import { RecruitingShell } from '@/app/dashboard/tabs/recruiting/shell/RecruitingShell'
import { RecruitingUnavailable } from '@/app/dashboard/tabs/recruiting/shell/RecruitingUnavailable'
import { loadRecruitingPage } from '@/app/dashboard/tabs/recruiting/shell/loadRecruitingPage'

// Layouts do not receive searchParams; the semester selector reads `?cycle=` on the client and each
// page resolves the same cycle on the server.
export default async function RecruitingLayout({ children }: { children: ReactNode }) {
  const context = await loadRecruitingPage(undefined)
  if (context.kind === 'unavailable') return <RecruitingUnavailable message={context.message} />
  return (
    <RecruitingShell
      cycles={context.cycles}
      canManageCycles={context.access.capabilities.manage_cycles}
      canCreateCycles={context.access.capabilities.create_cycles}
    >
      {children}
    </RecruitingShell>
  )
}
