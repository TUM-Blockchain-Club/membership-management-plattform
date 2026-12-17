'use client'

import { use } from 'react'
import { DashboardContext } from '@/app/(dashboard)/_shell/DashboardContext'
import { EmailSignaturePage } from '@/app/(dashboard)/email-signature/_components/EmailSignaturePage'

export default function Page() {
  const dashboard = use(DashboardContext)!
  return <EmailSignaturePage member={dashboard.member} />
}
