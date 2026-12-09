'use client'

import useSWR from 'swr'
import { CircleAlertIcon, CircleCheckIcon, CircleDashedIcon, ClipboardListIcon, MailCheckIcon, RefreshCwIcon } from 'lucide-react'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { PLATFORMS, type AccessConnections } from '@/lib/accessOverview'
import { formatCheckTime, LOAD_ON_REQUEST, loadAccessData } from './loadAccessData'

const GROUPS = [
  { status: 'connected', label: 'Connected', hint: 'The platform accepted our credentials just now.', icon: CircleCheckIcon, color: 'text-emerald-500' },
  { status: 'automatic', label: 'Automatic (Google Sign-In)', hint: 'Members get access automatically when they sign in with their TBC Gmail. No separate access management is needed.', icon: MailCheckIcon, color: 'text-sky-500' },
  { status: 'failed', label: 'Connection failed', hint: 'Credentials are stored, but the platform did not accept them or did not answer.', icon: CircleAlertIcon, color: 'text-destructive' },
  { status: 'setup_needed', label: 'Not finished', hint: 'The adapter is written, but its credentials are missing, so it cannot connect yet.', icon: CircleDashedIcon, color: 'text-amber-500' },
  { status: 'manual', label: 'Manual checklist', hint: 'No automatic connection. Access is checked by hand.', icon: ClipboardListIcon, color: 'text-muted-foreground' },
] as const

export function ConnectionsCard() {
  const { data, error, isValidating, mutate } = useSWR(
    '/api/access-overview/connections', loadAccessData<AccessConnections>, LOAD_ON_REQUEST)
  const connected = data ? PLATFORMS.filter(({ id }) => data.statuses[id] === 'connected').length : 0

  return (
    <Card aria-busy={isValidating}>
      <CardHeader>
        <CardTitle>Connections</CardTitle>
        <CardDescription>
          {isValidating
            ? 'Checking…'
            : data && !error
              ? `${connected} of ${PLATFORMS.length} platforms connected · checked at ${formatCheckTime(data.checkedAt)}`
              : 'Check failed'}
        </CardDescription>
        <CardAction>
          <Button variant="outline" size="sm" disabled={isValidating} onClick={() => void mutate()} aria-label="Check all connections again">
            <RefreshCwIcon className={isValidating ? 'animate-spin' : undefined} />
            {error ? 'Try again' : 'Refresh'}
          </Button>
        </CardAction>
      </CardHeader>
      <CardContent>
        {error && !isValidating
          ? <Alert variant="destructive"><AlertDescription>The connections could not be checked.</AlertDescription></Alert>
          : !data
            ? <Skeleton className="h-40 w-full" />
            : (
              <ul className="flex flex-col divide-y divide-border">
                {GROUPS.map(({ status, label, hint, icon: Icon, color }) => {
                  const platforms = PLATFORMS.filter(({ id }) => data.statuses[id] === status)
                  if (platforms.length === 0) return null
                  return (
                    <li key={status} className="flex flex-col gap-2 py-3">
                      <span className="flex items-center gap-2 text-sm font-medium">
                        <Icon className={`size-4 ${color}`} />
                        {label}
                      </span>
                      <p className="text-xs text-muted-foreground">{hint}</p>
                      <div className="flex flex-wrap gap-2">
                        {platforms.map(({ id, name }) => <Badge key={id} variant="outline">{name}</Badge>)}
                      </div>
                    </li>
                  )
                })}
              </ul>
            )}
      </CardContent>
    </Card>
  )
}
