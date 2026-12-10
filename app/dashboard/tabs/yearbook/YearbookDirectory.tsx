'use client'

import { useDeferredValue, useMemo, useState } from 'react'
import { CheckIcon, ChevronDownIcon, ImageIcon, SearchIcon, UsersIcon } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { cn } from '@/lib/utils'
import {
  sortYearbookDirectoryMembers,
  type YearbookMemberSummary,
  type YearbookWrittenEntry,
} from '@/lib/yearbook'
import { YearbookMemberPhoto } from './YearbookMemberPhoto'

type Filter = 'all' | 'joined' | 'written' | 'todo'
const INITIAL_VISIBLE_COUNT = 48

export function YearbookDirectory({
  members,
  written,
  onSelect,
}: {
  members: YearbookMemberSummary[]
  written: YearbookWrittenEntry[]
  onSelect: (member: YearbookMemberSummary) => void
}) {
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<Filter>('all')
  const [showAll, setShowAll] = useState(false)
  const deferredQuery = useDeferredValue(query)
  const writtenBySubject = useMemo(() => new Map(written.map((entry) => [entry.subjectId, entry])), [written])

  const visible = useMemo(() => {
    const needle = deferredQuery.trim().toLowerCase()
    const matches = members.filter((member) => {
      if (needle && !`${member.name} ${member.department ?? ''} ${member.status ?? ''}`.toLowerCase().includes(needle)) {
        return false
      }
      if (filter === 'joined') return member.isParticipant
      if (filter === 'written') return writtenBySubject.has(member.id)
      if (filter === 'todo') return member.isParticipant && !writtenBySubject.has(member.id)
      return true
    })
    return sortYearbookDirectoryMembers(matches, writtenBySubject)
  }, [deferredQuery, filter, members, writtenBySubject])

  const displayed = showAll ? visible : visible.slice(0, INITIAL_VISIBLE_COUNT)
  const remaining = visible.length - displayed.length

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <InputGroup className="lg:max-w-sm">
          <InputGroupAddon>
            <SearchIcon />
          </InputGroupAddon>
          <InputGroupInput
            type="search"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value)
              setShowAll(false)
            }}
            placeholder="Search members, departments or status"
            aria-label="Search members"
          />
        </InputGroup>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <ToggleGroup
            type="single"
            variant="outline"
            size="sm"
            value={filter}
            onValueChange={(value) => {
              if (value) {
                setFilter(value as Filter)
                setShowAll(false)
              }
            }}
            aria-label="Filter members"
            className="flex-wrap"
          >
            <ToggleGroupItem value="all">All</ToggleGroupItem>
            <ToggleGroupItem value="joined">In the yearbook</ToggleGroupItem>
            <ToggleGroupItem value="todo">Not written yet</ToggleGroupItem>
            <ToggleGroupItem value="written">Written ({written.length})</ToggleGroupItem>
          </ToggleGroup>
        </div>
      </div>

      {visible.length === 0 ? (
        <Empty className="border">
          <EmptyHeader>
            <EmptyMedia variant="icon"><UsersIcon /></EmptyMedia>
            <EmptyTitle>No members found</EmptyTitle>
            <EmptyDescription>
              {filter === 'written' ? "You haven't written any messages yet." : 'Try another name or filter.'}
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <>
          <p className="text-xs text-muted-foreground">
            Showing {displayed.length} of {visible.length} member{visible.length === 1 ? '' : 's'} · Active members shown first
          </p>
          {/* Container queries size the grid by the space it actually has, with or without the sidebar. */}
          <div className="@container">
            <ul className="grid grid-cols-1 gap-3 @xl:grid-cols-2 @4xl:grid-cols-3 @6xl:grid-cols-4">
              {displayed.map((member) => {
                const entry = writtenBySubject.get(member.id)
                const subtitle = [
                  member.department || 'TBC member',
                  !member.isActive && member.status ? member.status : null,
                ]
                  .filter(Boolean)
                  .join(' · ')
                return (
                  <li key={member.id} className="flex">
                    <button
                      type="button"
                      onClick={() => onSelect(member)}
                      aria-label={`${entry ? 'Edit your message for' : 'Write a message for'} ${member.name}`}
                      className={cn(
                        'flex w-full items-center gap-3 rounded-xl border bg-card px-3.5 py-3 text-left transition-colors outline-none hover:border-border hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring',
                        entry && 'border-emerald-500/40 bg-emerald-500/10 hover:border-emerald-500/50 hover:bg-emerald-500/15',
                      )}
                    >
                      <span className="relative shrink-0">
                        <YearbookMemberPhoto
                          name={member.name}
                          src={member.pictureUrl}
                          className={cn('size-11 text-sm', entry && 'ring-2 ring-emerald-500/60')}
                        />
                        {entry?.hasPhoto && (
                          <span
                            title="You added a photo"
                            className="absolute -right-1 -bottom-1 flex size-5 items-center justify-center rounded-full bg-emerald-600 text-white ring-2 ring-card"
                          >
                            <ImageIcon className="size-3" aria-hidden="true" />
                            <span className="sr-only">with your photo</span>
                          </span>
                        )}
                      </span>
                      <span className="flex min-w-0 flex-1 flex-col gap-1">
                        <span className="truncate text-sm font-medium leading-tight">{member.name}</span>
                        <span className="truncate text-xs text-muted-foreground">{subtitle}</span>
                        <span className="mt-0.5 flex flex-wrap items-center gap-1">
                          {entry && (
                            <Badge className="h-5 border-emerald-500/30 bg-emerald-500/15 px-1.5 text-[11px] text-emerald-300">
                              <CheckIcon data-icon="inline-start" className="size-3" />
                              Written
                            </Badge>
                          )}
                          {member.isParticipant ? (
                            <Badge variant="secondary" className="h-5 px-1.5 text-[11px]">
                              In the yearbook
                            </Badge>
                          ) : (
                            <Badge variant="outline" className="h-5 px-1.5 text-[11px] text-muted-foreground">
                              Not joined
                            </Badge>
                          )}
                        </span>
                      </span>
                    </button>
                  </li>
                )
              })}
            </ul>
          </div>
        </>
      )}

      {remaining > 0 && (
        <Button variant="outline" className="self-center" onClick={() => setShowAll(true)}>
          <ChevronDownIcon data-icon="inline-start" />
          Show all members ({remaining} more)
        </Button>
      )}
    </div>
  )
}
