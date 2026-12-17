import { redirect } from 'next/navigation'
import { AccessOverviewPage } from '@/app/(dashboard)/access-overview/_components/AccessOverviewPage'
import { AccessOverviewError, requireAccessOverviewManager } from '@/lib/server/accessOverview'

export const metadata = { title: 'Access Management – TBC Member Portal' }

// Only people the Access Management rules allow open the page (by default the President,
// Vice President and Head of IT). Each section's API checks its own permission again.
export default async function Page() {
  try {
    await requireAccessOverviewManager()
  } catch (error) {
    if (error instanceof AccessOverviewError) {
      if (error.status === 401) redirect('/signin')
      if (error.status === 403) redirect('/home')
    }
    throw error
  }
  return <AccessOverviewPage />
}
