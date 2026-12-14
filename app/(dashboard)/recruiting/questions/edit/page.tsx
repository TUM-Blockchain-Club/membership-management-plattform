import type { Metadata } from 'next'
import Link from 'next/link'
import { Button } from '@/components/ui/button'
import { FormEditorPage } from '@/app/dashboard/tabs/recruiting/questions/editor/FormEditorPage'
import { RecruitingNotice } from '@/app/dashboard/tabs/recruiting/settings/RecruitingNotice'
import { NoCycleState } from '@/app/dashboard/tabs/recruiting/shell/NoCycleState'
import { RecruitingUnavailable } from '@/app/dashboard/tabs/recruiting/shell/RecruitingUnavailable'
import { loadRecruitingPage } from '@/app/dashboard/tabs/recruiting/shell/loadRecruitingPage'
import { countCycleApplications } from '@/lib/server/recruiting/db'
import { getCycleFormDefinition } from '@/lib/server/recruiting/queries'

export const metadata: Metadata = { title: 'Edit application form – TBC Member Portal' }

/** Form editor (experiment). Board Members only; only for a semester without applications. */
export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = await searchParams
  const context = await loadRecruitingPage(params.cycle)
  if (context.kind === 'unavailable') return <RecruitingUnavailable message={context.message} />
  const { access, cycle } = context
  if (!cycle) return <NoCycleState canManageCycles={access.capabilities.manage_cycles} />
  const back = (
    <Button variant="outline" asChild>
      <Link href={`/recruiting/questions?cycle=${encodeURIComponent(cycle.id)}`}>Back to the questions</Link>
    </Button>
  )
  if (!access.capabilities.edit_templates) {
    return <RecruitingNotice kind="forbidden" title="Only board members can edit the application form" action={back}>You can still read the questions.</RecruitingNotice>
  }
  const [definition, applications] = await Promise.all([getCycleFormDefinition(cycle, access.db), countCycleApplications(cycle.id, access.db)])
  if (!definition) return <RecruitingUnavailable message={`Form version ${cycle.form_version} is missing.`} />
  if (applications > 0) {
    return (
      <RecruitingNotice kind="forbidden" title="The questions of this semester are frozen" action={back}>
        {cycle.name} already has {applications === 1 ? 'an application' : `${applications} applications`}. Changing the questions now would
        make answers incomparable, so the form can only be edited before the first application arrives.
      </RecruitingNotice>
    )
  }
  return <FormEditorPage key={`${cycle.id}:${cycle.form_version}`} cycleId={cycle.id} cycleName={cycle.name} definition={definition} />
}
