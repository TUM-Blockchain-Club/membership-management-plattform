'use client'

import { use } from 'react'
import { DashboardContext } from '@/app/(dashboard)/_shell/DashboardContext'
import { NewsletterPage } from '@/app/(dashboard)/newsletter/_components/NewsletterPage'

export default function Page() {
  const d = use(DashboardContext)!
  return (
    <NewsletterPage
      canManageNewsletter={d.showNewsletterTab}
    />
  )
}
