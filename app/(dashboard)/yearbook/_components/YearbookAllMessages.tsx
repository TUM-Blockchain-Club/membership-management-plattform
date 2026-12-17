'use client'

import { useDeferredValue, useMemo, useState } from 'react'
import { format } from 'date-fns'
import { MessagesSquareIcon, SearchIcon } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent } from '@/components/ui/card'
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { groupYearbookMessagesBySubject, type YearbookAllMessage } from '@/lib/yearbook'
import { YearbookMemberPhoto } from './YearbookMemberPhoto'

type Filter = 'all' | 'printed' | 'not-printed'

const FILTER_ITEM_CLASS =
  'h-8 cursor-pointer select-none transition-none focus-visible:border-input focus-visible:ring-0 data-[state=on]:border-primary'

/** Admin-only overview of every message members wrote to each other, grouped by recipient. */
export function YearbookAllMessages({ messages }: { messages: YearbookAllMessage[] }) {
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<Filter>('all')
  const deferredQuery = useDeferredValue(query)

  const groups = useMemo(() => {
    const filtered =
      filter === 'all' ? messages : messages.filter((message) => message.isPrintable === (filter === 'printed'))
    return groupYearbookMessagesBySubject(filtered, deferredQuery)
  }, [deferredQuery, filter, messages])
  const shownCount = groups.reduce((total, group) => total + group.messages.length, 0)

  if (messages.length === 0) {
    return (
      <Empty className="border border-dashed border-border bg-card/40">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <MessagesSquareIcon />
          </EmptyMedia>
          <EmptyTitle>No messages yet</EmptyTitle>
          <EmptyDescription>Messages members write to each other show up here for yearbook admins.</EmptyDescription>
        </EmptyHeader>
      </Empty>
    )
  }

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <InputGroup className="h-8 w-full sm:w-64">
            <InputGroupAddon align="inline-start">
              <SearchIcon />
            </InputGroupAddon>
            <InputGroupInput
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search names or messages…"
              aria-label="Search all messages"
            />
          </InputGroup>
          <ToggleGroup
            type="single"
            variant="outline"
            size="sm"
            value={filter}
            onValueChange={(value) => value && setFilter(value as Filter)}
            aria-label="Filter messages"
          >
            <ToggleGroupItem value="all" className={FILTER_ITEM_CLASS}>
              All
            </ToggleGroupItem>
            <ToggleGroupItem value="printed" className={FILTER_ITEM_CLASS}>
              Printed
            </ToggleGroupItem>
            <ToggleGroupItem value="not-printed" className={FILTER_ITEM_CLASS}>
              Not printed
            </ToggleGroupItem>
          </ToggleGroup>
        </div>
        <p className="text-sm text-muted-foreground">
          {shownCount} of {messages.length} messages · {groups.length} {groups.length === 1 ? 'member' : 'members'}
        </p>
      </div>

      {groups.length === 0 ? (
        <p className="rounded-xl border border-dashed border-border p-4 text-sm text-muted-foreground">
          No messages match your search.
        </p>
      ) : (
        groups.map((group) => (
          <section
            key={group.subject.id}
            className="flex flex-col gap-3"
            aria-label={`Messages to ${group.subject.name}`}
          >
            <div className="flex items-center gap-3">
              <YearbookMemberPhoto
                name={group.subject.name}
                src={group.subject.pictureUrl}
                className="size-8 text-xs"
              />
              <h2 className="text-base font-semibold tracking-tight text-foreground">To {group.subject.name}</h2>
              <Badge variant="secondary">{group.messages.length}</Badge>
            </div>
            <div className="columns-1 gap-4 md:columns-2 xl:columns-3 [&>*]:mb-4">
              {group.messages.map((message) => (
                <Card key={message.id} className="break-inside-avoid gap-3 py-4 ring-border">
                  <CardContent className="flex flex-col gap-3 px-4">
                    <div className="flex items-center gap-3">
                      <YearbookMemberPhoto
                        name={message.author.name}
                        src={message.author.pictureUrl}
                        className="size-9 text-xs"
                      />
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-medium">From {message.author.name}</p>
                        <time className="text-xs text-muted-foreground" dateTime={message.updatedAt}>
                          {format(new Date(message.updatedAt), 'd MMM yyyy')}
                        </time>
                      </div>
                      {!message.isPrintable && (
                        <Badge
                          variant="outline"
                          className="text-muted-foreground"
                          title="The author or the recipient has not joined the yearbook"
                        >
                          Not printed
                        </Badge>
                      )}
                    </div>
                    <p className="whitespace-pre-line text-sm leading-relaxed">{message.body}</p>
                    {message.photoUrl && (
                      // Signed Supabase URLs cannot use the static next/image allowlist.
                      // eslint-disable-next-line @next/next/no-img-element -- short-lived signed URL; the image optimizer would cache it past expiry.
                      <img
                        src={message.photoUrl}
                        alt={`Photo from ${message.author.name} for ${message.subject.name}`}
                        loading="lazy"
                        className="h-auto w-full rounded-md"
                      />
                    )}
                  </CardContent>
                </Card>
              ))}
            </div>
          </section>
        ))
      )}
    </div>
  )
}
