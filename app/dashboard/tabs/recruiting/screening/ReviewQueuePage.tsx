'use client'

// Focused review mode (/recruiting/review): one application at a time from the viewer's queue,
// answers on the left, the rubric on the right, keyboard driven.
import { use, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { ArrowDownIcon, CheckCircle2Icon, ChevronLeftIcon, ChevronRightIcon, KeyboardIcon, PartyPopperIcon } from 'lucide-react'
import { DashboardContext } from '@/app/dashboard/DashboardContext'
import { Button } from '@/components/ui/button'
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { formatRecruitingDeadline } from '@/lib/recruiting/constants'
import { getFormDefinition, RECRUITING_FORM_V1, type RecruitingFormDefinition } from '@/lib/recruiting/formDefinition'
import type { RecruitingReviewState } from '@/lib/recruiting/types'
import { cn } from '@/lib/utils'
import { ApplicationAnswers } from './ApplicationAnswers'
import { Kbd } from './Kbd'
import { fetchReviewQueue, isTypingTarget, reviewQueueUrl } from './reviewClient'
import { ReviewSection } from './ReviewSection'
import type { RecruitingReviewQueueResponse } from './reviewTypes'

export function deadlineText(dueAt: string, now: number): string {
  const { relative, isPast } = formatRecruitingDeadline(dueAt, new Date(now))
  return isPast ? `screening deadline passed ${relative}` : `screening deadline ${relative}`
}

const SHORTCUTS: [string[], string][] = [
  [['1', '–', '4'], 'Score the highlighted criterion and move on'],
  [['Y', 'N'], 'Yes / No'],
  [['⇧Y', '⇧N'], 'Strong Yes / Strong No'],
  [['C'], 'Write a comment (Esc to leave it)'],
  [['↵'], 'Submit; after saving, go to the next one'],
  [['S'], 'Skip and show reviews'],
  [['J', 'K'], 'Next / previous application'],
]

function ShortcutLegend() {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="ghost" size="sm" className="hidden text-muted-foreground md:inline-flex">
          <KeyboardIcon aria-hidden />
          Shortcuts
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80">
        <ul className="flex flex-col gap-2 text-sm">
          {SHORTCUTS.map(([keys, label]) => (
            <li key={label} className="flex items-center justify-between gap-3">
              <span className="text-muted-foreground">{label}</span>
              <span className="flex shrink-0 gap-1">
                {keys.map((key) => (key === '–' ? <span key={key} className="text-muted-foreground">–</span> : <Kbd key={key}>{key}</Kbd>))}
              </span>
            </li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  )
}

export function ReviewQueuePage({
  initial,
  definition: serverDefinition = null,
  viewerMemberId = null,
}: {
  initial: RecruitingReviewQueueResponse
  /** The semester's form (from the database for versions created by the form editor). */
  definition?: RecruitingFormDefinition | null
  viewerMemberId?: number | null
}) {
  const dashboard = use(DashboardContext)
  const { cycle } = initial
  // The queue is a snapshot for this session so j/k stay stable; counts refresh after each save.
  const items = initial.items
  const [counts, setCounts] = useState(initial.counts)
  const [index, setIndex] = useState(0)
  const [done, setDone] = useState<Record<string, RecruitingReviewState>>({})
  const [ratedCount, setRatedCount] = useState(0)
  const [now] = useState(() => Date.now())
  const topRef = useRef<HTMLDivElement>(null)
  const scorecardRef = useRef<HTMLElement>(null)
  const definition = useMemo(() => serverDefinition ?? (cycle ? getFormDefinition(cycle.form_version) : null) ?? RECRUITING_FORM_V1, [cycle, serverDefinition])

  const current = index < items.length ? items[index] : null
  const remaining = items.filter((item) => !done[item.id]).length

  const go = useCallback((next: number) => {
    setIndex(Math.max(0, Math.min(items.length, next)))
    topRef.current?.scrollIntoView({ block: 'start' })
  }, [items.length])

  const goToNextOpen = useCallback(() => {
    const after = items.findIndex((item, position) => position > index && !done[item.id])
    const any = items.findIndex((item) => !done[item.id])
    go(after !== -1 ? after : any !== -1 && any !== index ? any : items.length)
  }, [done, go, index, items])

  const refreshCounts = useCallback(async () => {
    if (!cycle) return
    try {
      const fresh = await fetchReviewQueue(reviewQueueUrl(cycle.id))
      setCounts(fresh.counts)
    } catch {
      // Counts are informational; keep the last ones.
    }
  }, [cycle])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || isTypingTarget(event.target)) return
      if (event.key === 'j') {
        event.preventDefault()
        go(index + 1)
      } else if (event.key === 'k') {
        event.preventDefault()
        go(index - 1)
      } else if (event.key === 'Enter' && current && done[current.id]) {
        if (event.target instanceof HTMLElement && event.target.closest('button, a')) return
        event.preventDefault()
        goToNextOpen()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [current, done, go, goToNextOpen, index])

  if (dashboard?.forceMemberView) {
    return <p className="text-sm text-muted-foreground">Recruiting is hidden in Normal Member View.</p>
  }

  if (!cycle) {
    return (
      <Empty className="border border-dashed border-border bg-card/40">
        <EmptyHeader>
          <EmptyTitle>No semester yet</EmptyTitle>
          <EmptyDescription>Once a recruiting semester exists, its applications appear here for review.</EmptyDescription>
        </EmptyHeader>
      </Empty>
    )
  }

  const deadline = deadlineText(cycle.screening_due_at, now)
  const progress = (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground" data-testid="review-queue-counts">
      <span>
        Waiting for you: <span className="font-medium text-foreground tabular-nums">{counts.in_queue}</span>
      </span>
      <span aria-hidden>·</span>
      <span>
        Below 2-review target: <span className="font-medium text-foreground tabular-nums">{counts.needing_reviews}</span>
      </span>
      <span aria-hidden>·</span>
      <span>
        Individual reviews missing: <span className="font-medium text-foreground tabular-nums">{counts.missing_reviews}</span>
      </span>
      <span aria-hidden>·</span>
      <span>{deadline}</span>
    </div>
  )

  return (
    <div ref={topRef} className="flex scroll-mt-20 flex-col gap-5 pb-16 lg:pb-0">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div className="flex min-w-0 flex-col gap-1">
          <h1 className="text-2xl font-semibold tracking-tight text-foreground sm:text-3xl">Review applications</h1>
          <div className="hidden lg:block">{progress}</div>
        </div>
        {items.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5">
            <ShortcutLegend />
            <span className="mr-1 text-sm text-muted-foreground tabular-nums" aria-live="polite">
              {current ? `${index + 1} of ${items.length}` : `${items.length} of ${items.length}`}
            </span>
            <Button variant="outline" size="icon" onClick={() => go(index - 1)} disabled={index === 0} aria-label="Previous application (K)">
              <ChevronLeftIcon />
            </Button>
            <Button variant="outline" size="icon" onClick={() => go(index + 1)} disabled={index >= items.length} aria-label="Next application (J)">
              <ChevronRightIcon />
            </Button>
            {current && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => go(index + 1)}
                disabled={index >= items.length}
                data-testid="review-next-without-reviewing"
              >
                Next without reviewing
              </Button>
            )}
          </div>
        )}
      </div>

      {/* Mobile/narrow summary above the first card */}
      <div className="flex flex-col gap-1 rounded-lg border border-border bg-muted/30 px-3 py-2 text-xs text-muted-foreground lg:hidden" data-testid="review-mobile-summary">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span>
            Waiting for you: <span className="font-medium text-foreground tabular-nums">{remaining}</span>
          </span>
          <span>{deadline}</span>
        </div>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
          <span>
            Below 2-review target: <span className="font-medium text-foreground tabular-nums">{counts.needing_reviews}</span>
          </span>
          <span aria-hidden>·</span>
          <span>
            Individual reviews missing: <span className="font-medium text-foreground tabular-nums">{counts.missing_reviews}</span>
          </span>
        </div>
      </div>

      {current ? (
        <>
          <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(22rem,26rem)] lg:gap-8">
            <ApplicationAnswers key={current.id} item={current} definition={definition} className="rounded-xl border border-border bg-card p-4 sm:p-6" />
            <aside ref={scorecardRef} className="scroll-mt-4 lg:sticky lg:top-4 lg:max-h-[calc(100dvh-2rem)] lg:self-start lg:overflow-y-auto">
              <div className="rounded-xl border border-border bg-card p-3 sm:p-4">
                {done[current.id] && (
                  <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-lg bg-emerald-500/10 px-3 py-2 text-sm text-emerald-800 dark:text-emerald-200">
                    <span className="flex items-center gap-2">
                      <CheckCircle2Icon className="size-4" aria-hidden />
                      {done[current.id] === 'skipped' ? 'Skipped' : 'Saved'}
                    </span>
                    <Button size="sm" onClick={goToNextOpen}>
                      {remaining > 0 ? 'Next application' : 'Finish'}
                      <Kbd className="hidden border-primary-foreground/30 bg-primary-foreground/10 text-primary-foreground sm:inline-flex">↵</Kbd>
                    </Button>
                  </div>
                )}
                <ReviewSection
                  key={current.id}
                  applicationId={current.id}
                  cycleId={cycle.id}
                  viewerMemberId={viewerMemberId}
                  shortcuts
                  onSaved={(state) => setDone((previous) => ({ ...previous, [current.id]: state }))}
                  onChanged={refreshCounts}
                  onRatedCountChange={setRatedCount}
                />
              </div>
            </aside>
          </div>
          {!done[current.id] && (
            <div className="fixed inset-x-0 bottom-3 z-30 flex justify-center px-4 lg:hidden">
              <Button
                type="button"
                size="sm"
                className="shadow-lg"
                onClick={() => scorecardRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
                data-testid="review-scorecard-jump"
              >
                <ArrowDownIcon className="size-4" aria-hidden />
                Scorecard · {ratedCount}/5 rated
              </Button>
            </div>
          )}
        </>
      ) : (
        <Empty className="border border-dashed border-border bg-card/40">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <PartyPopperIcon />
            </EmptyMedia>
            <EmptyTitle>{items.length === 0 ? 'Nothing left to review' : remaining === 0 ? 'Queue done' : 'End of the queue'}</EmptyTitle>
            <EmptyDescription>
              {remaining > 0
                ? `${remaining} ${remaining === 1 ? 'application is' : 'applications are'} still waiting for your review.`
                : counts.total_active === 0
                  ? `${cycle.name} has no open applications.`
                  : `You have reviewed or skipped every open application in ${cycle.name}.`}
              {remaining === 0 && cycle.phase === 'open' && ' New applications show up here as they come in.'}
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent className={cn('flex-row flex-wrap justify-center')}>
            {remaining > 0 && <Button onClick={goToNextOpen}>Continue reviewing</Button>}
            <Button variant="outline" asChild>
              <Link href={`/recruiting?cycle=${encodeURIComponent(cycle.id)}`}>All applications</Link>
            </Button>
          </EmptyContent>
        </Empty>
      )}
    </div>
  )
}
