'use client'

import { useDeferredValue, useMemo, useState } from 'react'
import { CheckIcon, ChevronDownIcon, ImageIcon, SearchIcon, UsersIcon, XIcon } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { cn } from '@/lib/utils'
import { sortYearbookDirectoryMembers, type YearbookMemberSummary, type YearbookWrittenEntry } from '@/lib/yearbook'
import { YearbookMemberPhoto } from './YearbookMemberPhoto'

type Filter = 'all' | 'joined' | 'written' | 'todo'
const INITIAL_VISIBLE_COUNT = 48

const FILTER_ITEM_CLASS =
  'h-8 cursor-pointer select-none transition-none focus-visible:border-input focus-visible:ring-0 data-[state=on]:border-primary'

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
      if (
        needle &&
        !`${member.name} ${member.department ?? ''} ${member.status ?? ''}`.toLowerCase().includes(needle)
      ) {
        return false
      }
      if (filter === 'joined') return member.isParticipant
      if (filter === 'written') return writtenBySubject.has(member.id)
      if (filter === 'todo') return member.isParticipant && !writtenBySubject.has(member.id)
      return true
    })
    return sortYearbookDirectoryMembers(matches)
  }, [deferredQuery, filter, members, writtenBySubject])

  const displayed = showAll ? visible : visible.slice(0, INITIAL_VISIBLE_COUNT)
  const remaining = visible.length - displayed.length
  const hasActiveFilters = query.trim().length > 0 || filter !== 'all'

  function clearFilters() {
    setQuery('')
    setFilter('all')
    setShowAll(false)
  }

  return (
    <div className="flex flex-col gap-5">
      {/* ── Filter toolbar (aligned with /members & /events) ──── */}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <InputGroup className="h-8 w-full sm:w-64">
            <InputGroupAddon align="inline-start">
              <SearchIcon />
            </InputGroupAddon>
            <InputGroupInput
              type="search"
              value={query}
              onChange={(event) => {
                setQuery(event.target.value)
                setShowAll(false)
              }}
              placeholder="Search members or departments…"
              aria-label="Search members"
              className="text-sm"
            />
          </InputGroup>

          {hasActiveFilters && (
            <Button
              variant="ghost"
              size="sm"
              onClick={clearFilters}
              className="h-8 text-muted-foreground hover:text-foreground"
            >
              <XIcon data-icon="inline-start" />
              Clear
            </Button>
          )}
        </div>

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
          <ToggleGroupItem value="all" className={FILTER_ITEM_CLASS}>
            All
          </ToggleGroupItem>
          <ToggleGroupItem value="joined" className={FILTER_ITEM_CLASS}>
            Joined
          </ToggleGroupItem>
          <ToggleGroupItem value="todo" className={FILTER_ITEM_CLASS}>
            Not written yet
          </ToggleGroupItem>
          <ToggleGroupItem value="written" className={FILTER_ITEM_CLASS}>
            Written ({written.length})
          </ToggleGroupItem>
        </ToggleGroup>
      </div>

      {visible.length === 0 ? (
        <Empty className="border border-dashed border-border bg-card/40">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <UsersIcon />
            </EmptyMedia>
            <EmptyTitle>No members found</EmptyTitle>
            <EmptyDescription>
              {filter === 'written' ? "You haven't written any messages yet." : 'Try another name or filter.'}
            </EmptyDescription>
          </EmptyHeader>
          {hasActiveFilters && (
            <EmptyContent>
              <Button variant="outline" size="sm" onClick={clearFilters}>
                Clear filters
              </Button>
            </EmptyContent>
          )}
        </Empty>
      ) : (
        /* Container queries keep cards compact and evenly sized with or without the sidebar. */
        <div className="@container">
          <ul className="grid grid-cols-2 gap-3 @md:grid-cols-3 @2xl:grid-cols-4 @4xl:grid-cols-5">
            {displayed.map((member) => {
              const entry = writtenBySubject.get(member.id)
              const departmentLabel = member.department?.trim() || 'TBC member'
              return (
                <li key={member.id} className="flex">
                  <button
                    type="button"
                    onClick={() => onSelect(member)}
                    aria-label={`${entry ? 'Edit your message for' : 'Write a message for'} ${member.name} (${member.isParticipant ? 'Joined' : 'Not joined'})`}
                    className={cn(
                      'group flex h-full w-full cursor-pointer flex-col overflow-hidden rounded-xl bg-card text-left transition outline-none focus-visible:ring-2 focus-visible:ring-ring',
                      entry
                        ? 'ring-2 ring-emerald-400/70 hover:ring-emerald-400'
                        : member.isParticipant
                          ? 'ring-1 ring-border hover:ring-foreground/25'
                          : 'ring-1 ring-border opacity-75 hover:opacity-100 hover:ring-foreground/20',
                    )}
                  >
                    <div className="relative aspect-square w-full overflow-hidden bg-muted">
                      <YearbookMemberPhoto
                        name={member.name}
                        src={member.pictureUrl}
                        rounded="none"
                        className={cn(
                          'size-full object-cover object-[50%_20%] transition-transform duration-300 group-hover:scale-[1.03]',
                          !member.isParticipant && 'grayscale-[65%] group-hover:grayscale-[20%]',
                        )}
                        fallbackClassName={cn(
                          'size-full bg-gradient-to-br text-3xl font-semibold tracking-tight text-foreground/75 select-none',
                          member.isParticipant
                            ? 'from-blue-500/25 via-indigo-500/15 to-card'
                            : 'from-white/10 via-white/5 to-card',
                        )}
                      />

                      {entry && (
                        <div className="pointer-events-none absolute top-2 left-2 flex items-center gap-1">
                          <Badge
                            variant="outline"
                            className="h-5 border-emerald-400/50 bg-black/75 px-2 text-[11px] font-medium text-emerald-300"
                          >
                            <CheckIcon data-icon="inline-start" />
                            Written
                          </Badge>
                        </div>
                      )}
                    </div>

                    <div className="flex flex-1 flex-col justify-between gap-2 p-2.5">
                      <div className="min-w-0">
                        <p className="line-clamp-2 text-[15px] font-semibold leading-tight text-foreground">
                          {member.name}
                        </p>
                        <p className="mt-0.5 truncate text-xs text-muted-foreground">{departmentLabel}</p>
                      </div>

                      <div className="flex items-center justify-between gap-1 pt-0.5">
                        <Badge
                          variant="outline"
                          className={cn(
                            'h-5 gap-1.5 px-2 text-[11px] font-medium',
                            member.isParticipant
                              ? 'border-emerald-500/35 bg-emerald-500/15 text-emerald-300'
                              : 'border-border bg-white/[0.04] text-muted-foreground',
                          )}
                        >
                          <span
                            aria-hidden="true"
                            className={cn(
                              'size-1.5 rounded-full',
                              member.isParticipant ? 'bg-emerald-400' : 'bg-muted-foreground/45',
                            )}
                          />
                          {member.isParticipant ? 'Joined' : 'Not joined'}
                        </Badge>
                        {entry?.hasPhoto && (
                          <span title="You added a photo" className="text-emerald-400">
                            <ImageIcon className="size-3.5" aria-hidden="true" />
                            <span className="sr-only">with your photo</span>
                          </span>
                        )}
                      </div>
                    </div>
                  </button>
                </li>
              )
            })}
          </ul>
        </div>
      )}

      {remaining > 0 && (
        <Button variant="outline" size="sm" className="self-center" onClick={() => setShowAll(true)}>
          <ChevronDownIcon data-icon="inline-start" />
          Show all members ({remaining} more)
        </Button>
      )}
    </div>
  )
}
