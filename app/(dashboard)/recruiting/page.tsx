import type { Metadata } from 'next'
import { ApplicationsWorkspace } from '@/app/dashboard/tabs/recruiting/table/ApplicationsWorkspace'
import { NoCycleState } from '@/app/dashboard/tabs/recruiting/shell/NoCycleState'
import { RecruitingUnavailable } from '@/app/dashboard/tabs/recruiting/shell/RecruitingUnavailable'
import { loadRecruitingPage } from '@/app/dashboard/tabs/recruiting/shell/loadRecruitingPage'
import { getCycleFormDefinition, listApplicationItems, listSavedViews } from '@/lib/server/recruiting/queries'
import type { RecruitingApplicationsResponse } from '@/lib/recruiting/types'

export const metadata: Metadata = { title: 'Recruiting – TBC Member Portal' }

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = await searchParams
  const context = await loadRecruitingPage(params.cycle)
  if (context.kind === 'unavailable') return <RecruitingUnavailable message={context.message} />
  const { access, cycles, cycle } = context
  if (!cycle) return <NoCycleState canCreateCycles={access.capabilities.create_cycles} />

  // The first page of data is rendered on the server; SWR then refreshes the same response shape.
  const [{ items, members }, savedViews, formDefinition] = await Promise.all([
    listApplicationItems(access.db, cycle.id, access.member.id),
    listSavedViews(access.db, access.member.id),
    getCycleFormDefinition(cycle, access.db),
  ])
  const initial: RecruitingApplicationsResponse = {
    ok: true,
    cycle,
    cycles,
    items,
    members,
    viewer: { member_id: access.member.id, capabilities: access.capabilities, booking_url: access.bookingUrl },
  }
  return <ApplicationsWorkspace key={cycle.id} initial={initial} savedViews={savedViews} formDefinition={formDefinition} />
}
