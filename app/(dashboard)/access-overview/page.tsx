import { redirect } from 'next/navigation'
import { AccessOverviewPage } from '@/app/dashboard/tabs/access-overview/AccessOverviewPage'
import { AccessOverviewError, requireAccessOverviewManager } from '@/lib/server/accessOverview'
import { AdminAccessError, requireBoardAdminAccess } from '@/lib/server/adminAccess'

export const metadata = { title: 'Access Management – TBC Member Portal' }

// Either permission opens the page. Each section's API checks its own permission again.
async function requireAnyAccessPermission() {
  try {
    await requireAccessOverviewManager()
  } catch (error) {
    if (!(error instanceof AccessOverviewError) || error.status !== 403) throw error
    await requireBoardAdminAccess()
  }
}

export default async function Page() {
  try {
    await requireAnyAccessPermission()
  } catch (error) {
    if (error instanceof AccessOverviewError || error instanceof AdminAccessError) {
      if (error.status === 401) redirect('/signin')
      if (error.status === 403) redirect('/home')
    }
    throw error
  }
  return <AccessOverviewPage />
}
