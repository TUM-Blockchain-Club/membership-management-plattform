'use client'

import { use } from 'react'
import { KeyRoundIcon } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { DashboardContext } from '@/app/dashboard/DashboardContext'
import { CHECKED_PLATFORMS, OTHER_PLATFORMS } from '@/lib/accessOverview'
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
      </header>
      {CHECKED_PLATFORMS.map((platform) => (
        <PlatformAccessCard key={platform.id} id={platform.id} name={platform.name} />
      ))}
      <Card>
        <CardHeader>
          <CardTitle>Other platforms</CardTitle>
          <CardDescription>These are not checked automatically.</CardDescription>
        </CardHeader>
        <CardContent>
          <ul className="flex flex-col divide-y divide-border">
            {OTHER_PLATFORMS.map((platform) => (
              <li key={platform.id} className="flex items-center justify-between gap-3 py-2 text-sm">
                {platform.name}
                <Badge variant="outline">{platform.state}</Badge>
              </li>
            ))}
          </ul>
        </CardContent>
      </Card>
    </section>
  )
}
