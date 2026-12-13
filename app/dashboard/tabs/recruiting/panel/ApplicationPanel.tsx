'use client'

import { useEffect, useRef, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import useSWR from 'swr'
import { ChevronDownIcon, ChevronUpIcon, ExternalLinkIcon, MailIcon, StarIcon, XIcon } from 'lucide-react'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import { RECRUITING_UNRESPONSIVE_HINT } from '@/lib/recruiting/indicators'
import type { RecruitingFormDefinition } from '@/lib/recruiting/formDefinition'
import type { RecruitingApplicationDetail, RecruitingApplicationDetailResponse } from '@/lib/recruiting/types'
import { ActionBar } from '../actions/ActionBar'
import { EmailHistory } from '../email/EmailHistory'
import { ReviewSection } from '../screening/ReviewSection'
import { MemberChip, MemberStack, StatusBadge, TONE_STYLES, WarningBadges } from '../shell/badges'
import { formatDate, formatDateTime } from '../table/cells'
import type { RecruitingRow, RecruitingViewContext } from '../views/rowModel'
import { ActivityTimeline } from './ActivityTimeline'
import { AnswersByStep } from './answers'
import { CvViewer } from './CvViewer'
import { NotesSection } from './NotesSection'

async function loadDetail(url: string): Promise<RecruitingApplicationDetail> {
  const response = await fetch(url, { cache: 'no-store' })
  const payload = (await response.json().catch(() => null)) as RecruitingApplicationDetailResponse | { message?: string } | null
  if (!response.ok || !payload || !('ok' in payload)) throw new Error((payload as { message?: string } | null)?.message ?? 'The application could not be loaded.')
  return payload.application
}

export const detailKey = (id: string) => `/api/recruiting/applications/${id}`

type Props = {
  row: RecruitingRow
  formDefinition: RecruitingFormDefinition | null
  context: RecruitingViewContext
  position: { index: number; total: number }
  onClose: () => void
  onNavigate: (offset: -1 | 1) => void
  onChanged: () => void
  onTogglePotential: (row: RecruitingRow) => Promise<void>
  markPending: boolean
}

/**
 * Right-hand side panel (non-modal split view on desktop, full screen on mobile). `?app=<id>` in
 * the URL; j/k and Esc are handled by the workspace so they work with focus anywhere.
 */
export function ApplicationPanel({ row, formDefinition, context, position, onClose, onNavigate, onChanged, onTogglePotential, markPending }: Props) {
  const { data: detail, error, mutate } = useSWR(detailKey(row.id), loadDetail, { revalidateOnFocus: true, keepPreviousData: false })
  const headingRef = useRef<HTMLHeadingElement>(null)
  const { item, indicators } = row
  const mine = item.potential_mark_member_ids.includes(context.viewerId)

  useEffect(() => {
    headingRef.current?.focus({ preventScroll: true })
  }, [row.id])

  const refresh = () => {
    void mutate()
    onChanged()
  }

  // Portalled to <body>: the dashboard content is its own stacking context below the top bar.
  const mounted = useSyncExternalStore(() => () => {}, () => true, () => false)
  if (!mounted) return null
  return createPortal(
    <aside
      aria-labelledby="application-panel-title"
      data-testid="application-panel"
      data-application-id={row.id}
      className="fixed inset-y-0 right-0 z-40 flex w-full flex-col border-l border-border bg-popover text-popover-foreground shadow-2xl sm:w-[min(44rem,92vw)] xl:w-[min(48rem,50vw)]"
    >
      <header className="flex flex-col gap-3 border-b border-border p-4">
        <div className="flex items-start gap-2">
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <h2 id="application-panel-title" ref={headingRef} tabIndex={-1} className="truncate text-lg font-semibold outline-none">{item.full_name}</h2>
            <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
              <span className="font-mono">{item.reference}</span>
              <span>Applied {formatDate(item.submitted_at)}</span>
              <a href={`mailto:${item.email}`} className="inline-flex items-center gap-1 hover:text-foreground"><MailIcon className="size-3" />{item.email}</a>
              {item.linkedin_url && <a href={item.linkedin_url} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1 hover:text-foreground">LinkedIn<ExternalLinkIcon className="size-3" /></a>}
              {item.github_url && <a href={item.github_url} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1 hover:text-foreground">GitHub<ExternalLinkIcon className="size-3" /></a>}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-0.5">
            <span className="mr-1 hidden text-xs tabular-nums text-muted-foreground sm:inline">{position.index + 1} / {position.total}</span>
            <Tooltip><TooltipTrigger asChild><Button variant="ghost" size="icon-sm" aria-label="Previous application (k)" disabled={position.index <= 0} onClick={() => onNavigate(-1)}><ChevronUpIcon /></Button></TooltipTrigger><TooltipContent>Previous <kbd>k</kbd></TooltipContent></Tooltip>
            <Tooltip><TooltipTrigger asChild><Button variant="ghost" size="icon-sm" aria-label="Next application (j)" disabled={position.index >= position.total - 1} onClick={() => onNavigate(1)}><ChevronDownIcon /></Button></TooltipTrigger><TooltipContent>Next <kbd>j</kbd></TooltipContent></Tooltip>
            <Tooltip><TooltipTrigger asChild><Button variant="ghost" size="icon-sm" aria-label="Close panel (Esc)" onClick={onClose} data-testid="panel-close"><XIcon /></Button></TooltipTrigger><TooltipContent>Close <kbd>Esc</kbd></TooltipContent></Tooltip>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <StatusBadge status={indicators.status} />
          {indicators.waitingOn && indicators.daysWaiting !== null && (
            <span className={cn('text-xs', indicators.tone && TONE_STYLES[indicators.tone])}>
              Waiting on {indicators.waitingOn === 'board' ? 'us' : 'the applicant'} · {indicators.daysWaiting}d
            </span>
          )}
          {indicators.unresponsive && <span className="text-xs text-red-300">{RECRUITING_UNRESPONSIVE_HINT}</span>}
          <WarningBadges warnings={row.warnings} />
        </div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
          <span className="flex items-center gap-2">
            <span className="text-xs text-muted-foreground">Owner</span>
            {item.owner_member_id ? <MemberChip member={context.members[item.owner_member_id]} /> : <span className="text-muted-foreground">–</span>}
          </span>
          {item.co_interviewer_member_ids.length > 0 && (
            <span className="flex items-center gap-2"><span className="text-xs text-muted-foreground">Co-interviewer</span><MemberStack ids={item.co_interviewer_member_ids} members={context.members} /></span>
          )}
          {item.interview_at && <span className="text-xs text-muted-foreground">Interview {formatDateTime(item.interview_at)}</span>}
          <span className="ml-auto flex items-center gap-2">
            <MemberStack ids={item.potential_mark_member_ids} members={context.members} max={5} label="Marked by " />
            <Button
              variant={mine ? 'secondary' : 'outline'}
              size="sm"
              aria-pressed={mine}
              disabled={markPending}
              onClick={() => onTogglePotential(row).then(() => mutate())}
              data-testid="panel-potential"
            >
              <StarIcon data-icon="inline-start" className={cn(mine && 'fill-amber-400 text-amber-400')} />
              {mine ? 'Marked potential' : 'Mark potential'}
            </Button>
          </span>
        </div>
        <ActionBar application={item} onChanged={refresh} showAssignees={false} />
      </header>

      <Tabs defaultValue="application" className="min-h-0 flex-1 gap-0">
        <div className="overflow-x-auto border-b border-border px-4 py-2">
          <TabsList>
            <TabsTrigger value="application">Application</TabsTrigger>
            <TabsTrigger value="cv">CV</TabsTrigger>
            <TabsTrigger value="review">Review{item.review_count ? ` (${item.review_count})` : ''}</TabsTrigger>
            <TabsTrigger value="notes">Notes{detail?.notes.length ? ` (${detail.notes.length})` : ''}</TabsTrigger>
            <TabsTrigger value="email">Email</TabsTrigger>
            <TabsTrigger value="activity">Activity</TabsTrigger>
          </TabsList>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-4">
          {error && <Alert variant="destructive" className="mb-3"><AlertDescription>{error.message}</AlertDescription></Alert>}
          <TabsContent value="application">
            {detail ? <AnswersByStep detail={detail} definition={formDefinition} /> : <PanelSkeleton />}
          </TabsContent>
          <TabsContent value="cv" className="h-full">
            <CvViewer applicationId={row.id} hasCv={detail ? detail.has_cv : item.cv_status !== 'missing'} status={item.cv_status} />
          </TabsContent>
          <TabsContent value="review"><ReviewSection applicationId={row.id} onChanged={refresh} /></TabsContent>
          <TabsContent value="notes">{detail ? <NotesSection detail={detail} onAdded={() => mutate()} /> : <PanelSkeleton />}</TabsContent>
          <TabsContent value="email"><EmailHistory applicationId={row.id} /></TabsContent>
          <TabsContent value="activity">{detail ? <ActivityTimeline detail={detail} /> : <PanelSkeleton />}</TabsContent>
        </div>
      </Tabs>
    </aside>,
    document.body,
  )
}

function PanelSkeleton() {
  return (
    <div className="flex flex-col gap-3" aria-busy="true">
      {Array.from({ length: 5 }, (_, index) => (
        <div key={index} className="flex flex-col gap-1.5"><Skeleton className="h-3 w-40" /><Skeleton className="h-4 w-full" /></div>
      ))}
    </div>
  )
}
