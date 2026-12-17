'use client'

import { use, useMemo, useState, useTransition } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { BookHeartIcon, LockIcon } from 'lucide-react'
import { DashboardContext } from '@/app/(dashboard)/_shell/DashboardContext'
import { TAB_ROUTES } from '@/app/(dashboard)/_shell/routes'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import type { YearbookHomeData, YearbookMemberSummary, YearbookWrittenEntry } from '@/lib/yearbook'
import { YearbookAllMessages } from './YearbookAllMessages'
import { YearbookDirectory } from './YearbookDirectory'
import { YearbookEntryDialog } from './YearbookEntryDialog'
import { YearbookJoinSelector } from './YearbookJoinSelector'
import { YearbookMyPage } from './YearbookMyPage'
import { YearbookReceived } from './YearbookReceived'

type WrittenOverrides = Map<number, YearbookWrittenEntry | null>
const NO_OVERRIDES: WrittenOverrides = new Map()

const TAB_TRIGGER_CLASS =
  'cursor-pointer select-none px-3 outline-none transition-none focus-visible:border-transparent focus-visible:outline-none focus-visible:ring-0 data-[state=active]:bg-card data-[state=active]:text-foreground data-[state=active]:shadow-none group-data-[variant=default]/tabs-list:data-[state=active]:shadow-none dark:data-[state=active]:border-border dark:data-[state=active]:bg-card'

export function YearbookPage({ data }: { data: YearbookHomeData }) {
  const dashboard = use(DashboardContext)
  const router = useRouter()
  const [, startTransition] = useTransition()
  const [selected, setSelected] = useState<YearbookMemberSummary | null>(null)
  // Saved/deleted messages show immediately; the overrides are dropped as soon as
  // refreshed server data (a new `data.written` array) arrives.
  const [local, setLocal] = useState({ base: data.written, overrides: NO_OVERRIDES })
  const overrides = local.base === data.written ? local.overrides : NO_OVERRIDES
  const written = useMemo(() => {
    if (overrides.size === 0) return data.written
    const kept = data.written.filter((entry) => !overrides.has(entry.subjectId))
    const saved = [...overrides.values()].filter((entry): entry is YearbookWrittenEntry => entry !== null)
    return [...kept, ...saved]
  }, [data.written, overrides])
  const refresh = () => startTransition(() => router.refresh())

  function recordSaved(subjectId: number, entry: YearbookWrittenEntry | null) {
    setLocal({ base: data.written, overrides: new Map(overrides).set(subjectId, entry) })
    setSelected(null)
    refresh()
  }

  if (!data.edition) {
    return (
      <Empty className="border border-dashed border-border bg-card/40">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <BookHeartIcon />
          </EmptyMedia>
          <EmptyTitle>The yearbook isn&apos;t open yet</EmptyTitle>
          <EmptyDescription>
            Once the board opens this year&apos;s yearbook, you can join and write messages for other members here.
          </EmptyDescription>
        </EmptyHeader>
        {data.canManage && dashboard?.showYearbookAdminTab && (
          <EmptyContent>
            <Button asChild>
              <Link href={TAB_ROUTES['yearbook-admin']}>Open a yearbook</Link>
            </Button>
          </EmptyContent>
        )}
      </Empty>
    )
  }

  const { edition, isWritable, participation } = data

  if (!participation) {
    if (!isWritable) {
      return (
        <Alert className="border-border bg-card">
          <LockIcon />
          <AlertTitle>{edition.title} is closed</AlertTitle>
          <AlertDescription>You didn&apos;t join this yearbook. It is now being prepared for print.</AlertDescription>
        </Alert>
      )
    }
    return <YearbookJoinSelector edition={edition} participantCount={data.participantCount} />
  }

  const selectedEntry = selected ? (written.find((entry) => entry.subjectId === selected.id) ?? null) : null
  const printableReceived = data.received.filter((entry) => entry.isPrintable).length
  const allMessages = dashboard?.showYearbookAdminTab ? data.allMessages : null

  return (
    <div className="flex flex-col gap-6">
      {!isWritable && (
        <Alert className="border-border bg-card">
          <LockIcon />
          <AlertTitle>The yearbook is closed</AlertTitle>
          <AlertDescription>Messages and pages are locked while the yearbook is prepared for print.</AlertDescription>
        </Alert>
      )}

      <Tabs key={allMessages ? 'admin' : 'member'} defaultValue="write" className="gap-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <TabsList className="ring-1 ring-border">
            <TabsTrigger value="write" className={TAB_TRIGGER_CLASS}>
              Write messages
            </TabsTrigger>
            <TabsTrigger value="page" className={TAB_TRIGGER_CLASS}>
              My page
              {data.received.length > 0 && (
                <Badge variant="secondary" className="ml-1">
                  {data.received.length}
                </Badge>
              )}
            </TabsTrigger>
            {allMessages && (
              <TabsTrigger value="all" className={TAB_TRIGGER_CLASS}>
                All messages
                {allMessages.length > 0 && (
                  <Badge variant="secondary" className="ml-1">
                    {allMessages.length}
                  </Badge>
                )}
              </TabsTrigger>
            )}
          </TabsList>
        </div>

        <TabsContent value="write" className="flex flex-col gap-4">
          <p className="text-sm text-muted-foreground">
            Pick anyone in TBC and write them a message. You have written {written.length} so far.
          </p>
          <YearbookDirectory members={data.members} written={written} onSelect={setSelected} />
        </TabsContent>

        <TabsContent value="page" className="flex flex-col gap-8">
          <YearbookMyPage
            key={`${participation.quote ?? ''}|${participation.portraitUrl ?? ''}`}
            viewer={data.viewer}
            participation={participation}
            receivedCount={printableReceived}
            writable={isWritable}
            onChanged={refresh}
          />

          <section className="flex flex-col gap-3">
            <div className="flex flex-col gap-1">
              <div className="flex items-center gap-2">
                <h2 className="text-lg font-semibold tracking-tight text-foreground">About me</h2>
                {data.received.length > 0 && <Badge variant="secondary">{data.received.length}</Badge>}
              </div>
              <p className="text-sm text-muted-foreground">
                Messages from members who aren&apos;t in the yearbook are marked &ldquo;Not printed&rdquo; until they
                join.
              </p>
            </div>
            <YearbookReceived entries={data.received} />
          </section>
        </TabsContent>

        {allMessages && (
          <TabsContent value="all" className="flex flex-col gap-4">
            <p className="text-sm text-muted-foreground">
              Only yearbook admins see this tab. It shows every message members wrote to each other, grouped by
              recipient. Remove messages on the{' '}
              <Link href={TAB_ROUTES['yearbook-admin']} className="underline underline-offset-4">
                admin page
              </Link>
              .
            </p>
            <YearbookAllMessages messages={allMessages} />
          </TabsContent>
        )}
      </Tabs>

      {selected && (
        <YearbookEntryDialog
          key={selected.id}
          member={selected}
          entry={selectedEntry}
          writable={isWritable}
          onClose={() => setSelected(null)}
          onSaved={(entry) => recordSaved(selected.id, entry)}
        />
      )}
    </div>
  )
}
