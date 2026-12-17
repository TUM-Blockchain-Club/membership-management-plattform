'use client'

import { useMemo, useState, type ReactNode } from 'react'
import { CircleCheckIcon, PlugZapIcon, RefreshCwIcon, SearchIcon, SearchXIcon, UserPenIcon } from 'lucide-react'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group'
import { Skeleton } from '@/components/ui/skeleton'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import type { AccessOverviewResult, AccessOverviewSummary, CheckedPlatformId } from '@/lib/accessOverview'
import { formatCheckTime } from '../loadAccessData'
import {
  ACTION_CATEGORIES,
  CATEGORY_LABELS,
  ISSUE_CATEGORIES,
  countPeople,
  filterPersonRows,
  groupByPerson,
  type IssueCategory,
  type PersonRow,
} from './accessViews'
import { describeRole, isNonActive } from './StatusDisplay'
import type { CheckState } from './usePlatformAccess'

const CATEGORY_HINTS: Record<IssueCategory, string> = {
  missing: 'The rules give them access, but they do not have it yet.',
  remove: 'They have access the rules no longer give them.',
  wrongRole: 'They have access, with a different role than the rules give.',
  unmatched:
    'The rules give them access, but their profile lacks the field this platform is matched on. Add it, then press Refresh.',
  protectedAccounts: 'Owner and admin accounts. The automation never changes them.',
}

const EMPTY_MESSAGES: Record<IssueCategory, string> = {
  missing: 'Nobody is missing access.',
  remove: 'Nobody has access they should lose.',
  wrongRole: 'Everyone has the role the rules give.',
  unmatched: 'Every member can be matched.',
  protectedAccounts: 'No protected accounts on this platform.',
}

export type ProfileEditor = {
  /** False while the member directory loads, or when the viewer cannot edit profiles. */
  canEdit: (memberKey: number) => boolean
  open: (memberKey: number) => void
}

function PersonCell({ row }: { row: PersonRow }) {
  const title = row.name ?? row.account ?? 'Unknown account'
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <span className="flex flex-wrap items-center gap-2 font-medium break-words">
        {title}
        {isNonActive(row.memberStatus) && <Badge variant="outline">{row.memberStatus}</Badge>}
        {row.memberKey === null && (
          <Badge variant="outline" className="text-muted-foreground">
            No member profile
          </Badge>
        )}
      </span>
      {(row.department || (row.name && row.account)) && (
        <span
          className="max-w-xs truncate text-xs text-muted-foreground"
          title={[row.department, row.name && row.account].filter(Boolean).join(' · ')}
        >
          {[row.department, row.name && row.account].filter(Boolean).join(' · ')}
        </span>
      )}
    </div>
  )
}

function GroupChips({ groups }: { groups: string[] }) {
  return (
    <ul className="flex flex-wrap gap-1" aria-label={`${groups.length} ${groups.length === 1 ? 'group' : 'groups'}`}>
      {groups.map((group) => (
        <li key={group} className="max-w-full">
          <Badge variant="secondary" className="max-w-56" title={group}>
            <span className="truncate">{group}</span>
          </Badge>
        </li>
      ))}
    </ul>
  )
}

function PeopleTable({
  rows,
  category,
  profiles,
  platformName,
}: {
  rows: PersonRow[]
  category: IssueCategory
  profiles?: ProfileEditor
  platformName: string
}) {
  const showGroups = rows.some((row) => row.groups.length > 0)
  const showEdit = category === 'unmatched' && profiles !== undefined
  return (
    // Long lists scroll inside the card, so six platforms do not make the page endless.
    <Table className="min-w-[32rem]" containerClassName="max-h-[28rem] rounded-md border">
      <TableHeader className="sticky top-0 z-10 bg-card">
        <TableRow>
          <TableHead scope="col">Person</TableHead>
          {showGroups && <TableHead scope="col">Groups</TableHead>}
          <TableHead scope="col">{category === 'unmatched' ? 'Missing' : 'Role'}</TableHead>
          {showEdit && (
            <TableHead scope="col">
              <span className="sr-only">Actions</span>
            </TableHead>
          )}
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((row) => (
          <TableRow key={row.key}>
            <TableCell className="whitespace-normal">
              <PersonCell row={row} />
            </TableCell>
            {showGroups && (
              <TableCell className="whitespace-normal">
                {row.groups.length > 0 && <GroupChips groups={row.groups} />}
              </TableCell>
            )}
            <TableCell className="whitespace-normal text-muted-foreground">{describeRole(row)}</TableCell>
            {showEdit && (
              <TableCell className="text-right">
                {row.memberKey !== null && (
                  <Button
                    variant="outline"
                    size="xs"
                    disabled={!profiles.canEdit(row.memberKey)}
                    onClick={() => profiles.open(row.memberKey as number)}
                  >
                    <UserPenIcon aria-hidden />
                    Edit profile
                    <span className="sr-only">
                      {' '}
                      of {row.name ?? 'this member'}, to add the {row.missingField ?? 'missing field'} for{' '}
                      {platformName}
                    </span>
                  </Button>
                )}
              </TableCell>
            )}
          </TableRow>
        ))}
      </TableBody>
    </Table>
  )
}

function Results({ name, data, profiles }: { name: string; data: AccessOverviewSummary; profiles?: ProfileEditor }) {
  const [chosen, setChosen] = useState<IssueCategory | null>(null)
  const [query, setQuery] = useState('')
  const people = useMemo(
    () =>
      Object.fromEntries(ISSUE_CATEGORIES.map((category) => [category, groupByPerson(data[category])])) as Record<
        IssueCategory,
        PersonRow[]
      >,
    [data],
  )
  const counts = countPeople(data)
  const allCorrect = ACTION_CATEGORIES.every((category) => counts[category] === 0)
  if (allCorrect && counts.protectedAccounts === 0) {
    return (
      <Empty className="border">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <CircleCheckIcon className="text-success" />
          </EmptyMedia>
          <EmptyTitle>Everyone has the access they should have</EmptyTitle>
          <EmptyDescription>
            {counts.correct} {counts.correct === 1 ? 'member matches' : 'members match'} the rules on {name}.
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    )
  }

  // Open the first list that needs action, until someone picks a tab.
  const category = chosen ?? ISSUE_CATEGORIES.find((key) => counts[key] > 0) ?? 'missing'
  const rows = filterPersonRows(people[category], query)

  return (
    <div className="flex flex-col gap-3">
      {allCorrect && <p className="text-sm text-muted-foreground">Everyone has the access they should have.</p>}
      <Tabs value={category} onValueChange={(value) => setChosen(value as IssueCategory)} className="gap-3">
        <div className="-mx-1 overflow-x-auto px-1 pb-1">
          <TabsList aria-label={`${name} lists`}>
            {ISSUE_CATEGORIES.map((key) => (
              <TabsTrigger key={key} value={key} className="px-2.5">
                {CATEGORY_LABELS[key]}
                <Badge
                  variant={counts[key] > 0 && key !== 'protectedAccounts' ? 'default' : 'secondary'}
                  className="tabular-nums"
                >
                  {counts[key]}
                </Badge>
              </TabsTrigger>
            ))}
          </TabsList>
        </div>
        {/* One panel: the open list. Search applies to whichever list is open. */}
        <TabsContent value={category} className="flex flex-col gap-3">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-sm text-muted-foreground">{CATEGORY_HINTS[category]}</p>
            {people[category].length > 0 && (
              <InputGroup className="h-8 sm:w-64">
                <InputGroupAddon align="inline-start">
                  <SearchIcon aria-hidden />
                </InputGroupAddon>
                <InputGroupInput
                  type="search"
                  placeholder="Search name, account or group"
                  aria-label={`Search ${CATEGORY_LABELS[category]} on ${name}`}
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  className="text-sm"
                />
              </InputGroup>
            )}
          </div>
          {people[category].length === 0 ? (
            <Empty className="border">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <CircleCheckIcon className="text-success" />
                </EmptyMedia>
                <EmptyTitle>{EMPTY_MESSAGES[category]}</EmptyTitle>
              </EmptyHeader>
            </Empty>
          ) : rows.length === 0 ? (
            <Empty className="border">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <SearchXIcon />
                </EmptyMedia>
                <EmptyTitle>No matches</EmptyTitle>
                <EmptyDescription>No one in this list matches “{query.trim()}”.</EmptyDescription>
              </EmptyHeader>
              <EmptyContent>
                <Button variant="outline" size="sm" onClick={() => setQuery('')}>
                  Clear search
                </Button>
              </EmptyContent>
            </Empty>
          ) : (
            <PeopleTable rows={rows} category={category} profiles={profiles} platformName={name} />
          )}
        </TabsContent>
      </Tabs>
    </div>
  )
}

export function PlatformDetailCard({
  id,
  name,
  state,
  onRefresh,
  profiles,
  planPanel,
}: {
  id: CheckedPlatformId
  name: string
  state: CheckState<AccessOverviewResult>
  onRefresh: () => void
  profiles?: ProfileEditor
  /** Shown under a completed comparison: planning needs a connected platform. */
  planPanel?: ReactNode
}) {
  const { data, failure, loading } = state
  const checked = data?.status === 'checked' ? data : null
  const notConnected = data?.status === 'not_connected' && !failure

  return (
    <Card
      id={`platform-${id}`}
      tabIndex={-1}
      aria-busy={loading}
      className="scroll-mt-6 outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <CardHeader>
        <CardTitle>
          <h4>{name}</h4>
        </CardTitle>
        <CardDescription>
          {loading
            ? 'Checking…'
            : failure
              ? 'Check failed'
              : checked
                ? `${countPeople(checked).correct} correct · checked ${formatCheckTime(checked.checkedAt)}`
                : 'No credentials are stored for this platform.'}
        </CardDescription>
        {!notConnected && (
          <CardAction>
            <Button variant="outline" size="sm" disabled={loading} onClick={onRefresh}>
              <RefreshCwIcon aria-hidden className={loading ? 'animate-spin' : undefined} />
              {failure ? 'Try again' : 'Refresh'}
              <span className="sr-only"> {name}</span>
            </Button>
          </CardAction>
        )}
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {failure && !loading && (
          <Alert variant="destructive">
            <AlertDescription>{failure}</AlertDescription>
          </Alert>
        )}
        {notConnected ? (
          <Empty className="border">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <PlugZapIcon />
              </EmptyMedia>
              <EmptyTitle>Not connected</EmptyTitle>
              <EmptyDescription>
                No credentials for {name} are stored in the vault. Once they are added, check again.
              </EmptyDescription>
            </EmptyHeader>
            <EmptyContent>
              <Button variant="outline" size="sm" disabled={loading} onClick={onRefresh}>
                <RefreshCwIcon aria-hidden className={loading ? 'animate-spin' : undefined} />
                Check again
                <span className="sr-only"> {name}</span>
              </Button>
            </EmptyContent>
          </Empty>
        ) : checked ? (
          <Results name={name} data={checked} profiles={profiles} />
        ) : (
          loading && <Skeleton className="h-24 w-full" />
        )}
        {checked && planPanel}
      </CardContent>
    </Card>
  )
}
