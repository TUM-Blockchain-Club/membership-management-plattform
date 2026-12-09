import { redirect } from 'next/navigation'
import { JoinersPage } from '@/app/dashboard/tabs/joiners/JoinersPage'
import { JoinerFunnelError, requireJoinerManager } from '@/lib/server/joiners/auth'

export const metadata = { title: 'New Joiners – TBC Member Portal' }

export default async function Page() {
  try {
    await requireJoinerManager()
  } catch (error) {
    if (error instanceof JoinerFunnelError && error.status === 401) redirect('/signin')
    if (error instanceof JoinerFunnelError && error.status === 403) redirect('/home')
    throw error
  }
  return <JoinersPage />
}
