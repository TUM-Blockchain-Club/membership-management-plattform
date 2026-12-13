import type { Metadata } from 'next'
import Link from 'next/link'
import { redirect } from 'next/navigation'
import { Button } from '@/components/ui/button'
import { RecruitingNotice } from '@/app/dashboard/tabs/recruiting/settings/RecruitingNotice'
import { RecruitingSettingsPage } from '@/app/dashboard/tabs/recruiting/settings/RecruitingSettingsPage'
import { getRecruitingAccess } from '@/lib/server/recruiting/access'
import { listCycles, RecruitingSetupError } from '@/lib/server/recruiting/db'

export const metadata: Metadata = {
  title: 'Recruiting Settings – TBC Member Portal',
}

export default async function Page() {
  let access
  let cycles
  try {
    access = await getRecruitingAccess()
    if (access?.capabilities.manage_cycles) cycles = await listCycles(access.db)
  } catch (error) {
    if (error instanceof RecruitingSetupError) {
      return <RecruitingNotice kind="unavailable" title={error.message}>The IT team needs to finish the recruiting setup first.</RecruitingNotice>
    }
    throw error
  }
  if (!access) redirect('/signin')

  if (!access.capabilities.manage_cycles || !cycles) {
    return (
      <RecruitingNotice
        kind="forbidden"
        title="Only the President and Vice President can manage semesters"
        action={access.capabilities.access ? <Button asChild variant="outline"><Link href="/recruiting">Back to applications</Link></Button> : undefined}
      >
        Creating semesters and changing application dates is limited to them, because the website follows these dates directly.
      </RecruitingNotice>
    )
  }

  return <RecruitingSettingsPage cycles={cycles} />
}
