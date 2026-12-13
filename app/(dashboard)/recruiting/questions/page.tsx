import type { Metadata } from 'next'
import { NoCycleState } from '@/app/dashboard/tabs/recruiting/shell/NoCycleState'
import { RecruitingUnavailable } from '@/app/dashboard/tabs/recruiting/shell/RecruitingUnavailable'
import { loadRecruitingPage } from '@/app/dashboard/tabs/recruiting/shell/loadRecruitingPage'
import { QuestionsList } from '@/app/dashboard/tabs/recruiting/questions/QuestionsList'
import { getCycleFormDefinition } from '@/lib/server/recruiting/queries'

export const metadata: Metadata = { title: 'Recruiting questions – TBC Member Portal' }

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = await searchParams
  const context = await loadRecruitingPage(params.cycle)
  if (context.kind === 'unavailable') return <RecruitingUnavailable message={context.message} />
  const { access, cycle } = context
  if (!cycle) return <NoCycleState canManageCycles={access.capabilities.manage_cycles} />
  const definition = await getCycleFormDefinition(cycle, access.db)
  if (!definition) return <RecruitingUnavailable message={`Form version ${cycle.form_version} is missing.`} />
  return <QuestionsList definition={definition} cycleName={cycle.name} />
}
