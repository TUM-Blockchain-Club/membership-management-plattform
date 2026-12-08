import { redirect } from 'next/navigation'
import { AccessOverviewPage } from '@/app/dashboard/tabs/access-overview/AccessOverviewPage'
import { AccessOverviewError, requireAccessOverviewManager } from '@/lib/server/accessOverview'

export const metadata = { title: 'Access Overview – TBC Member Portal' }

export default async function Page() {
  try {
    await requireAccessOverviewManager()
  } catch (error) {
    if (error instanceof AccessOverviewError && error.status === 401) redirect('/signin')
    if (error instanceof AccessOverviewError && error.status === 403) redirect('/home')
    throw error
  }
  return <AccessOverviewPage />
}
