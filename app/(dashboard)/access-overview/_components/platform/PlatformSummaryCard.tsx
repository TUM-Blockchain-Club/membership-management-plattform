'use client'

import { RefreshCwIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { cn } from '@/lib/utils'
import { CHECKED_PLATFORMS, type CheckedPlatformId } from '@/lib/accessOverview'
import { countPeople, type IssueCategory } from './accessViews'
import { CONNECTION_DISPLAY } from './StatusDisplay'
import type { PlatformAccess } from './usePlatformAccess'

const COUNT_COLUMNS: { key: 'correct' | Exclude<IssueCategory, 'protectedAccounts'>; label: string; tone: string }[] = [
  { key: 'correct', label: 'Correct', tone: 'text-success' },
  { key: 'missing', label: 'Missing', tone: 'text-warning' },
  { key: 'remove', label: 'Should lose', tone: 'text-destructive' },
  { key: 'wrongRole', label: 'Wrong role', tone: 'text-warning' },
  { key: 'unmatched', label: "Can't be matched", tone: 'text-warning' },
]

// The first column stays put while the counts scroll sideways on a phone. It needs an
// opaque background; the gradient layers the row hover colour over the card colour.
const STICKY = 'sticky left-0 z-10 bg-card'
const STICKY_HOVER = 'group-hover:bg-linear-to-r group-hover:from-muted/50 group-hover:to-muted/50'

function ConnectionCell({ access, id }: { access: PlatformAccess; id: CheckedPlatformId }) {
  const { data, loading, failure } = access.connections
  const status = data?.statuses[id]
  if (!status) {
    return loading ? (
      <Skeleton className="h-4 w-20" />
    ) : (
      <span className="text-muted-foreground">{failure ? 'Unknown' : '—'}</span>
    )
  }
  const { label, icon: Icon, className } = CONNECTION_DISPLAY[status]
  return (
    <span className="flex items-center gap-1.5">
      <Icon aria-hidden className={cn('size-4 shrink-0', className)} />
      {label}
    </span>
  )
}

function CountCells({ access, id }: { access: PlatformAccess; id: CheckedPlatformId }) {
  const { data, loading, failure } = access.platforms[id]
  const span = COUNT_COLUMNS.length

  if (data?.status === 'checked') {
    const counts = countPeople(data)
    return COUNT_COLUMNS.map(({ key, tone }) => (
      <TableCell
        key={key}
        className={cn('text-right tabular-nums', counts[key] > 0 ? cn('font-medium', tone) : 'text-muted-foreground')}
      >
        {counts[key]}
      </TableCell>
    ))
  }
  if (loading) {
    return COUNT_COLUMNS.map(({ key }) => (
      <TableCell key={key}>
        <Skeleton className="ml-auto h-4 w-6" />
      </TableCell>
    ))
  }
  return (
    <TableCell
      colSpan={span}
      className={cn('whitespace-normal', failure ? 'text-destructive' : 'text-muted-foreground')}
    >
      {failure ? 'Check failed' : 'Not connected'}
    </TableCell>
  )
}

export function PlatformSummaryCard({
  access,
  onOpen,
}: {
  access: PlatformAccess
  onOpen: (id: CheckedPlatformId) => void
}) {
  const busy = access.connections.loading || CHECKED_PLATFORMS.some(({ id }) => access.platforms[id].loading)

  return (
    <Card aria-busy={busy}>
      <CardHeader>
        <CardTitle>Summary</CardTitle>
        <CardDescription>
          People per platform. Each row fills in when its platform answers; select one to see who.
        </CardDescription>
        <CardAction>
          <Button variant="outline" size="sm" disabled={busy} onClick={access.refreshAll}>
            <RefreshCwIcon aria-hidden className={busy ? 'animate-spin' : undefined} />
            Refresh all
          </Button>
        </CardAction>
      </CardHeader>
      <CardContent>
        <Table className="min-w-[40rem]">
          <TableHeader>
            <TableRow>
              <TableHead scope="col" className={STICKY}>
                Platform
              </TableHead>
              <TableHead>Connection</TableHead>
              {COUNT_COLUMNS.map(({ key, label }) => (
                <TableHead key={key} className="text-right">
                  {label}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {CHECKED_PLATFORMS.map(({ id, name }) => (
              // The row is a large click target; the button inside it is the keyboard and screen reader target.
              <TableRow key={id} className="group cursor-pointer" onClick={() => onOpen(id)}>
                <TableHead scope="row" className={cn(STICKY, STICKY_HOVER)}>
                  <Button variant="link" size="sm" className="h-auto p-0 font-medium text-foreground">
                    {name}
                    <span className="sr-only">, show details</span>
                  </Button>
                </TableHead>
                <TableCell>
                  <ConnectionCell access={access} id={id} />
                </TableCell>
                <CountCells access={access} id={id} />
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  )
}
