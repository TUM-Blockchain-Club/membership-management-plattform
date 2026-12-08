'use client'

import { use } from 'react'
import { KeyRoundIcon } from 'lucide-react'
import { DashboardContext } from '@/app/dashboard/DashboardContext'
import { CHECKED_PLATFORMS } from '@/lib/accessOverview'
import { ConnectionsCard } from './ConnectionsCard'
import { PlatformAccessCard } from './PlatformAccessCard'

export function AccessOverviewPage() {
  const dashboard = use(DashboardContext)
  if (dashboard?.showAccessOverviewTab !== true) return null

  return (
    <section className="mx-auto flex w-full max-w-5xl flex-col gap-6">
      <header className="flex flex-col gap-2">
        <h2 className="flex items-center gap-3 text-2xl font-semibold tracking-tight sm:text-3xl">
          <KeyRoundIcon className="size-7 text-primary" />
          Access Overview
        </h2>
        <p className="text-sm text-muted-foreground">
          Compares who should have access to each platform with who has it now. This page only reads; it changes nothing.
        </p>
        <p className="text-sm text-muted-foreground">
          Checks run when you open this page or press Refresh. There is no automatic schedule yet.
        </p>
      </header>
      <ConnectionsCard />
      {CHECKED_PLATFORMS.map((platform) => (
        <PlatformAccessCard key={platform.id} id={platform.id} name={platform.name} />
      ))}
    </section>
  )
}
