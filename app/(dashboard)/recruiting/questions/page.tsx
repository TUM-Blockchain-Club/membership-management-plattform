import type { Metadata } from 'next'
import { NoCycleState } from '@/app/dashboard/tabs/recruiting/shell/NoCycleState'
import { RecruitingUnavailable } from '@/app/dashboard/tabs/recruiting/shell/RecruitingUnavailable'
import { loadRecruitingPage } from '@/app/dashboard/tabs/recruiting/shell/loadRecruitingPage'
import { EditFormButton } from '@/app/dashboard/tabs/recruiting/questions/EditFormButton'
import { QuestionsList } from '@/app/dashboard/tabs/recruiting/questions/QuestionsList'
import { countCycleApplications } from '@/lib/server/recruiting/db'
import { getCycleFormDefinition } from '@/lib/server/recruiting/queries'

export const metadata: Metadata = { title: 'Recruiting questions – TBC Member Portal' }

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = await searchParams
  const context = await loadRecruitingPage(params.cycle)
  if (context.kind === 'unavailable') return <RecruitingUnavailable message={context.message} />
  const { access, cycle } = context
  if (!cycle) return <NoCycleState canManageCycles={access.capabilities.manage_cycles} />
  const canEdit = access.capabilities.edit_templates
  const [definition, applications] = await Promise.all([
    getCycleFormDefinition(cycle, access.db),
    canEdit ? countCycleApplications(cycle.id, access.db) : Promise.resolve(0),
  ])
  if (!definition) return <RecruitingUnavailable message={`Form version ${cycle.form_version} is missing.`} />
  const action = canEdit ? (
    <EditFormButton
      cycleId={cycle.id}
      frozenReason={applications > 0 ? `${cycle.name} already has applications, so its questions are frozen.` : null}
    />
  ) : null
  return <QuestionsList definition={definition} cycleName={cycle.name} action={action} />
}
