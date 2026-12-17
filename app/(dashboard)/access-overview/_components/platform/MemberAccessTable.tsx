'use client'

import { useMemo, useState } from 'react'
import { PlugZapIcon, SearchIcon, SearchXIcon, UserPenIcon, UsersIcon } from 'lucide-react'
import { Alert, AlertAction, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import { Field, FieldLabel } from '@/components/ui/field'
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { CHECKED_PLATFORMS } from '@/lib/accessOverview'
import { cn } from '@/lib/utils'
import {
  buildMemberRows,
  filterMemberRows,
  type DirectoryMember,
  type MemberCell,
  type MemberCellStatus,
  type MemberRow,
} from './accessViews'
import type { ProfileEditor } from './PlatformDetailCard'
import { CELL_DISPLAY, isNonActive } from './StatusDisplay'
import type { PlatformAccess } from './usePlatformAccess'

type MemberDirectory = {
  members: readonly DirectoryMember[]
  loaded: boolean
  error: string | null
  retry: () => void
}

const LEGEND: readonly MemberCellStatus[] = [
  'correct',
  'missing',
  'remove',
  'wrongRole',
  'unmatched',
  'protectedAccounts',
  'none',
  'unknown',
]

// See PlatformSummaryCard: the name column stays put while platforms scroll sideways.
const STICKY = 'sticky left-0 z-10 bg-card'
const STICKY_HOVER = 'group-hover:bg-linear-to-r group-hover:from-muted/50 group-hover:to-muted/50'

function StatusCell({ cell, platform }: { cell: MemberCell; platform: string }) {
  const { label, icon: Icon, className } = CELL_DISPLAY[cell.status]
  const groups = cell.groups.length > 0 ? `: ${cell.groups.join(', ')}` : ''
  return (
    <TableCell className="text-center" title={`${platform}: ${label}${groups}`}>
      <Icon aria-hidden className={cn('mx-auto size-4', className)} />
      <span className="sr-only">
        {label}
        {groups}
      </span>
    </TableCell>
  )
}

function MemberCellContent({ row, profiles }: { row: MemberRow; profiles?: ProfileEditor }) {
  const unmatched = row.memberKey !== null && Object.values(row.cells).some((cell) => cell.status === 'unmatched')
  return (
    <div className="flex min-w-0 flex-col items-start gap-1">
      <span className="flex flex-wrap items-center gap-2 font-medium break-words">
        {row.name}
        {isNonActive(row.memberStatus) && <Badge variant="outline">{row.memberStatus}</Badge>}
        {!row.isMember && (
          <Badge variant="outline" className="text-muted-foreground">
            No member profile
          </Badge>
        )}
      </span>
      {unmatched && profiles && row.memberKey !== null && (
        <Button
          variant="outline"
          size="xs"
          disabled={!profiles.canEdit(row.memberKey)}
          onClick={() => profiles.open(row.memberKey as number)}
        >
          <UserPenIcon aria-hidden />
          Edit profile
          <span className="sr-only"> of {row.name}</span>
        </Button>
      )}
    </div>
  )
}

export function MemberAccessTable({
  access,
  directory,
  profiles,
}: {
  access: PlatformAccess
  directory: MemberDirectory
  profiles?: ProfileEditor
}) {
  const [query, setQuery] = useState('')
  const [onlyIssues, setOnlyIssues] = useState(true)
  const results = useMemo(
    () => Object.fromEntries(CHECKED_PLATFORMS.map(({ id }) => [id, access.platforms[id].data])),
    [access.platforms],
  )
  const rows = useMemo(() => buildMemberRows(results, directory.members), [results, directory.members])
  const visible = filterMemberRows(rows, { query, onlyIssues })
  const anyChecked = CHECKED_PLATFORMS.some(({ id }) => access.platforms[id].data?.status === 'checked')
  const anyLoading = CHECKED_PLATFORMS.some(({ id }) => access.platforms[id].loading)
  const waiting = (!anyChecked && anyLoading) || (!directory.loaded && !directory.error)
  // Without a single checked platform there is nothing to compare; saying "no issues" would mislead.
  const nothingChecked = !anyChecked && !anyLoading

  return (
    <Card aria-busy={waiting || anyLoading}>
      <CardHeader>
        <CardTitle>
          <h4>By member</h4>
        </CardTitle>
        <CardDescription>
          One row per person, one column per platform. Platforms that could not be checked show as not checked.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {directory.error && (
          <Alert variant="destructive">
            <AlertDescription>
              The member list could not be loaded, so some names and statuses are missing.
            </AlertDescription>
            <AlertAction>
              <Button variant="outline" size="sm" onClick={directory.retry}>
                Try again
              </Button>
            </AlertAction>
          </Alert>
        )}
        <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center">
          <InputGroup className="h-8 sm:w-64">
            <InputGroupAddon align="inline-start">
              <SearchIcon aria-hidden />
            </InputGroupAddon>
            <InputGroupInput
              type="search"
              placeholder="Search by name"
              aria-label="Search members by name"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              className="text-sm"
            />
          </InputGroup>
          <Field orientation="horizontal" className="w-fit">
            <Switch id="access-only-issues" checked={onlyIssues} onCheckedChange={setOnlyIssues} />
            <FieldLabel htmlFor="access-only-issues">Only members with issues</FieldLabel>
          </Field>
          <p className="text-xs text-muted-foreground sm:ml-auto">
            {waiting ? 'Loading…' : `${visible.length} of ${rows.length} people`}
          </p>
        </div>
        <ul aria-label="Legend" className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
          {LEGEND.map((status) => {
            const { label, icon: Icon, className } = CELL_DISPLAY[status]
            return (
              <li key={status} className="flex items-center gap-1.5">
                <Icon aria-hidden className={cn('size-3.5', className)} />
                {label}
              </li>
            )
          })}
        </ul>
        {waiting ? (
          <Skeleton className="h-48 w-full" />
        ) : nothingChecked ? (
          <Empty className="border">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <PlugZapIcon />
              </EmptyMedia>
              <EmptyTitle>No platform could be checked</EmptyTitle>
              <EmptyDescription>
                None of the platforms returned results, so there is nothing to compare yet. The summary above shows why.
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : visible.length === 0 ? (
          <Empty className="border">
            <EmptyHeader>
              <EmptyMedia variant="icon">{query.trim() ? <SearchXIcon /> : <UsersIcon />}</EmptyMedia>
              <EmptyTitle>
                {query.trim() ? 'No matches' : onlyIssues ? 'No one has an issue' : 'No one to show'}
              </EmptyTitle>
              <EmptyDescription>
                {query.trim()
                  ? `No one matches “${query.trim()}”.`
                  : onlyIssues
                    ? 'Everyone on the checked platforms has the access the rules give them.'
                    : 'No one has or should have access on the checked platforms.'}
              </EmptyDescription>
            </EmptyHeader>
            {(query.trim() || onlyIssues) && (
              <EmptyContent>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => (query.trim() ? setQuery('') : setOnlyIssues(false))}
                >
                  {query.trim() ? 'Clear search' : 'Show everyone'}
                </Button>
              </EmptyContent>
            )}
          </Empty>
        ) : (
          <Table className="min-w-[40rem]" containerClassName="max-h-[70vh] rounded-md border">
            <TableHeader className="sticky top-0 z-20 bg-card">
              <TableRow>
                <TableHead scope="col" className={cn(STICKY, 'z-30')}>
                  Member
                </TableHead>
                {CHECKED_PLATFORMS.map(({ id, name }) => (
                  <TableHead key={id} scope="col" className="w-24 text-center whitespace-normal">
                    {name}
                  </TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {visible.map((row) => (
                <TableRow key={row.key} className="group">
                  <TableHead
                    scope="row"
                    className={cn(STICKY, STICKY_HOVER, 'h-auto min-w-44 py-2 font-normal whitespace-normal')}
                  >
                    <MemberCellContent row={row} profiles={profiles} />
                  </TableHead>
                  {CHECKED_PLATFORMS.map(({ id, name }) => (
                    <StatusCell key={id} cell={row.cells[id]} platform={name} />
                  ))}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  )
}
