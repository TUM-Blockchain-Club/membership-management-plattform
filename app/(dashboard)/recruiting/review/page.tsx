import type { Metadata } from 'next'
import { redirect } from 'next/navigation'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { ReviewQueuePage } from '@/app/dashboard/tabs/recruiting/screening/ReviewQueuePage'
import { loadReviewQueue } from '@/app/dashboard/tabs/recruiting/screening/reviewData'
import { getRecruitingAccess } from '@/lib/server/recruiting/access'
import { RecruitingSetupError, resolveSelectedCycle } from '@/lib/server/recruiting/db'
import { getCycleFormDefinition } from '@/lib/server/recruiting/queries'
import type { RecruitingFormDefinition } from '@/lib/recruiting/formDefinition'

export const metadata: Metadata = {
  title: 'Review applications – TBC Member Portal',
  description: 'Review recruiting applications one at a time',
}

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = await searchParams
  let data
  let definition: RecruitingFormDefinition | null = null
  let viewerMemberId: number | null = null
  try {
    const access = await getRecruitingAccess()
    if (!access) redirect('/signin')
    if (!access.capabilities.access) redirect('/home')
    viewerMemberId = access.member.id
    const { cycle } = await resolveSelectedCycle(params.cycle, access.db)
    // Editor-made form versions live only in the database.
    const [queue, form] = await Promise.all([
      loadReviewQueue(access.db, cycle, access.member.id),
      cycle ? getCycleFormDefinition(cycle, access.db) : null,
    ])
    data = queue
    definition = form
  } catch (error) {
    if (!(error instanceof RecruitingSetupError)) throw error
    return (
      <Alert className="border-border bg-card">
        <AlertTitle>Recruiting isn&apos;t available</AlertTitle>
        <AlertDescription>{error.message}</AlertDescription>
      </Alert>
    )
  }

  // Keyed by cycle so switching semesters starts a fresh session.
  return <ReviewQueuePage key={data.cycle?.id ?? 'none'} initial={data} definition={definition} viewerMemberId={viewerMemberId} />
}
