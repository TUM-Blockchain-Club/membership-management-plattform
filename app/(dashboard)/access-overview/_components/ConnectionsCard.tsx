'use client'

import { RefreshCwIcon } from 'lucide-react'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { PLATFORMS, type AccessConnections, type ConnectionStatus } from '@/lib/accessOverview'
import { cn } from '@/lib/utils'
import { formatCheckTime } from './loadAccessData'
import { CONNECTION_DISPLAY } from './platform/StatusDisplay'
import type { CheckState } from './platform/usePlatformAccess'

const GROUP_ORDER: readonly ConnectionStatus[] = ['connected', 'automatic', 'failed', 'setup_needed', 'manual']

/** Every platform, including those without an automatic check. */
export function ConnectionsCard({ state, onRefresh }: { state: CheckState<AccessConnections>; onRefresh: () => void }) {
  const { data, failure, loading } = state
  const connected = data ? PLATFORMS.filter(({ id }) => data.statuses[id] === 'connected').length : 0

  return (
    <Card aria-busy={loading}>
      <CardHeader>
        <CardTitle>
          <h4>All connections</h4>
        </CardTitle>
        <CardDescription>
          {loading
            ? 'Checking…'
            : data && !failure
              ? `${connected} of ${PLATFORMS.length} platforms connected · checked ${formatCheckTime(data.checkedAt)}`
              : 'Check failed'}
        </CardDescription>
        <CardAction>
          <Button variant="outline" size="sm" disabled={loading} onClick={onRefresh}>
            <RefreshCwIcon aria-hidden className={loading ? 'animate-spin' : undefined} />
            {failure ? 'Try again' : 'Refresh'}
            <span className="sr-only"> all connections</span>
          </Button>
        </CardAction>
      </CardHeader>
      <CardContent>
        {failure && !loading ? (
          <Alert variant="destructive">
            <AlertDescription>The connections could not be checked.</AlertDescription>
          </Alert>
        ) : !data ? (
          <Skeleton className="h-40 w-full" />
        ) : (
          <ul className="flex flex-col divide-y divide-border">
            {GROUP_ORDER.map((status) => {
              const platforms = PLATFORMS.filter(({ id }) => data.statuses[id] === status)
              if (platforms.length === 0) return null
              const { label, hint, icon: Icon, className } = CONNECTION_DISPLAY[status]
              return (
                <li key={status} className="flex flex-col gap-2 py-3">
                  <span className="flex items-center gap-2 text-sm font-medium">
                    <Icon aria-hidden className={cn('size-4', className)} />
                    {label}
                  </span>
                  <p className="text-xs text-muted-foreground">{hint}</p>
                  <div className="flex flex-wrap gap-2">
                    {platforms.map(({ id, name }) => (
                      <Badge key={id} variant="outline">
                        {name}
                      </Badge>
                    ))}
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
