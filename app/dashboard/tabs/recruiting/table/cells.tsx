'use client'

import { mailStatus } from '../processing'

import { AlertTriangleIcon, LoaderIcon, MailWarningIcon, StarIcon } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import { RECRUITING_REQUIRED_REVIEWS, RECRUITING_RECOMMENDATIONS } from '@/lib/recruiting/constants'
import { RECRUITING_UNRESPONSIVE_HINT } from '@/lib/recruiting/indicators'
import { RECOMMENDATION_LABELS } from '@/lib/recruiting/rubric'
import { MemberChip, MemberStack, StatusBadge, TestApplicationBadge, TONE_STYLES, WarningBadges } from '../shell/badges'
import { formatColumn, getColumn } from '../views/columns'
import type { RecruitingRow, RecruitingViewContext } from '../views/rowModel'

export type CellHandlers = {
  onTogglePotential?: (row: RecruitingRow) => void
  pendingMarks?: ReadonlySet<string>
}

// German time, like the schedule and semester dialogs that enter these values (a board member
// abroad must see the interview at the time that was agreed, not shifted to their zone).
const dateFormat = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Berlin', day: '2-digit', month: 'short', year: 'numeric' })
const dateTimeFormat = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Berlin', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })

export const formatDate = (value: string | null) => (value ? dateFormat.format(new Date(value)) : '')
export const formatDateTime = (value: string | null) => (value ? dateTimeFormat.format(new Date(value)) : '')

const muted = <span className="text-muted-foreground/50">–</span>

const RECOMMENDATION_STYLES: Record<string, string> = {
  strong_yes: 'text-emerald-300', yes: 'text-emerald-400/80', no: 'text-red-400/80', strong_no: 'text-red-300',
}
const SHORT_RECOMMENDATION: Record<string, string> = { strong_yes: '++', yes: '+', no: '−', strong_no: '−−' }

export function PotentialCell({ row, context, handlers }: { row: RecruitingRow; context: RecruitingViewContext; handlers: CellHandlers }) {
  const mine = row.item.potential_mark_member_ids.includes(context.viewerId)
  const pending = handlers.pendingMarks?.has(row.id)
  return (
    <span className="flex items-center gap-1.5">
      {handlers.onTogglePotential && (
        <button
          type="button"
          aria-pressed={mine}
          aria-label={mine ? 'Remove my potential mark' : 'Mark as potential'}
          disabled={pending}
          onClick={(event) => { event.stopPropagation(); handlers.onTogglePotential?.(row) }}
          className={cn('rounded p-0.5 transition-colors duration-100 hover:bg-muted', mine ? 'text-amber-400' : 'text-muted-foreground/60 hover:text-foreground')}
        >
          <StarIcon className={cn('size-3.5', mine && 'fill-current')} />
        </button>
      )}
      {row.potentialCount > 0 && <span className="text-xs tabular-nums text-muted-foreground">{row.potentialCount}</span>}
      <MemberStack ids={row.item.potential_mark_member_ids} members={context.members} label="Marked by " />
    </span>
  )
}

/** Cell content for a column id. */
export function renderCell(columnId: string, row: RecruitingRow, context: RecruitingViewContext, handlers: CellHandlers) {
  const { item, indicators } = row
  switch (columnId) {
    case 'name':
      return (
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="truncate font-medium text-foreground">{item.full_name}</span>
          {item.is_test && <TestApplicationBadge />}
          {item.pending_message_state && (
            <Tooltip>
              <TooltipTrigger asChild>
                <span className={item.pending_message_state === 'failed' ? 'text-red-400' : 'text-muted-foreground'}>
                  {item.pending_message_state === 'failed' ? <MailWarningIcon className="size-3.5" aria-label="Email failed" /> : <LoaderIcon className="size-3.5" aria-label={mailStatus(item.pending_message_state)} />}
                </span>
              </TooltipTrigger>
              <TooltipContent>{mailStatus(item.pending_message_state)}</TooltipContent>
            </Tooltip>
          )}
        </span>
      )
    case 'status':
      return <StatusBadge status={indicators.status} />
    case 'warnings':
      return row.warnings.length ? <WarningBadges warnings={row.warnings} compact /> : muted
    case 'knockout':
      return row.knockout ? <AlertTriangleIcon className="size-4 text-red-400" aria-label="Knockout warning" /> : muted
    case 'reviews': {
      const done = item.review_count >= RECRUITING_REQUIRED_REVIEWS
      return <span className={cn('tabular-nums', done ? 'text-foreground' : 'text-amber-300')}>{item.review_count}/{RECRUITING_REQUIRED_REVIEWS}</span>
    }
    case 'average_score':
      if (item.average_score === null) {
        return item.my_review_state === null && item.review_count > 0
          ? <Tooltip><TooltipTrigger asChild><span className="text-xs text-muted-foreground">hidden</span></TooltipTrigger><TooltipContent>Review or skip to see colleagues’ scores.</TooltipContent></Tooltip>
          : muted
      }
      return <span className="tabular-nums">{item.average_score.toFixed(2)}</span>
    case 'recommendation': {
      const tally = item.recommendation_tally
      if (!tally) return muted
      const entries = RECRUITING_RECOMMENDATIONS.filter((key) => tally[key] > 0).reverse()
      if (!entries.length) return muted
      return (
        <span className="flex gap-2 text-xs tabular-nums" aria-label={entries.map((key) => `${RECOMMENDATION_LABELS[key]} ${tally[key]}`).join(', ')}>
          {entries.map((key) => <span key={key} className={RECOMMENDATION_STYLES[key]}>{SHORT_RECOMMENDATION[key]}{tally[key]}</span>)}
        </span>
      )
    }
    case 'potential':
      return <PotentialCell row={row} context={context} handlers={handlers} />
    case 'owner':
      return item.owner_member_id ? <MemberChip member={context.members[item.owner_member_id]} /> : muted
    case 'co_interviewers':
      return item.co_interviewer_member_ids.length ? <MemberStack ids={item.co_interviewer_member_ids} members={context.members} /> : muted
    case 'submitted_at':
      return <span className="tabular-nums">{formatDate(item.submitted_at)}</span>
    case 'interview_at':
      return item.interview_at ? <span className="tabular-nums">{formatDateTime(item.interview_at)}</span> : muted
    case 'waiting_on':
      if (!indicators.waitingOn) return muted
      return <Badge variant="outline" className={indicators.waitingOn === 'board' ? 'border-amber-500/30 text-amber-200' : 'text-muted-foreground'}>{indicators.waitingOn === 'board' ? 'Us' : 'Applicant'}</Badge>
    case 'days_waiting':
      return indicators.daysWaiting === null ? muted : <span className={cn('tabular-nums font-medium', indicators.tone && TONE_STYLES[indicators.tone])}>{indicators.daysWaiting}d</span>
    case 'unresponsive':
      return indicators.unresponsive
        ? <Tooltip><TooltipTrigger asChild><Badge variant="outline" className="border-red-500/30 text-red-300">Unresponsive</Badge></TooltipTrigger><TooltipContent>{RECRUITING_UNRESPONSIVE_HINT}</TooltipContent></Tooltip>
        : muted
    case 'cv_status':
      return (
        <span className={cn('text-xs', item.cv_status === 'ok' ? 'text-muted-foreground' : item.cv_status === 'invalid' ? 'text-red-300' : 'text-amber-300')}>
          {formatColumn(getColumn('cv_status')!, row, context)}
        </span>
      )
    default: {
      const column = getColumn(columnId)
      if (!column) return null
      const text = formatColumn(column, row, context)
      if (!text) return muted
      return <span className={cn('truncate', column.kind === 'number' && 'tabular-nums')}>{text}</span>
    }
  }
}
