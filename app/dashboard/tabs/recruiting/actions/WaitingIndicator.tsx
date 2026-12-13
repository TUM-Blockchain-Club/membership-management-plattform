'use client'

// "Waiting on" badge (plan 8.5): who has to act, for how many days (green < 3, amber 3–6, red ≥ 7),
// and the unresponsive hint after two unanswered follow-ups. Built on `getRecruitingIndicators`, so
// table, board and side panel agree.
import { ClockIcon, UserRoundXIcon } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import {
  getRecruitingIndicators,
  RECRUITING_UNRESPONSIVE_HINT,
  type RecruitingIndicatorInput,
  type RecruitingTone,
} from '@/lib/recruiting/indicators'
import { cn } from '@/lib/utils'

export const WAITING_TONE_CLASSES: Record<RecruitingTone, string> = {
  green: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300',
  amber: 'border-amber-500/40 bg-amber-500/10 text-amber-300',
  red: 'border-red-500/40 bg-red-500/10 text-red-300',
}

export type WaitingIndicatorProps = {
  application: RecruitingIndicatorInput
  /** Pass the same "now" as the rest of the view so counters agree. */
  now?: Date
  /** Table/board: short label ("Applicant · 4d") with details in the tooltip; the hint is an icon. */
  compact?: boolean
  className?: string
}

const plural = (days: number) => `${days} day${days === 1 ? '' : 's'}`

export function WaitingIndicator({ application, now, compact = false, className }: WaitingIndicatorProps) {
  const indicators = getRecruitingIndicators(application, now)
  if (indicators.waitingOn === null || indicators.daysWaiting === null || indicators.tone === null) return null
  const who = indicators.waitingOn === 'applicant' ? 'the applicant' : 'us'
  const label = compact
    ? `${indicators.waitingOn === 'applicant' ? 'Applicant' : 'Us'} · ${indicators.daysWaiting}d`
    : `Waiting on ${who} · ${plural(indicators.daysWaiting)}`
  const lastReply = indicators.daysSinceLastReply === null
    ? 'The applicant has not written yet.'
    : `Last reply from the applicant ${indicators.daysSinceLastReply === 0 ? 'today' : `${plural(indicators.daysSinceLastReply)} ago`}.`

  return (
    <span className={cn('inline-flex flex-wrap items-center gap-1.5', className)} data-testid="waiting-indicator">
      <Tooltip>
        <TooltipTrigger asChild>
          <Badge variant="outline" tabIndex={0} className={cn('cursor-default tabular-nums', WAITING_TONE_CLASSES[indicators.tone])}>
            <ClockIcon data-icon="inline-start" aria-hidden />
            {label}
          </Badge>
        </TooltipTrigger>
        <TooltipContent side="top" className="flex-col items-start gap-0.5">
          <span className="font-medium">Waiting on {who} for {plural(indicators.daysWaiting)}</span>
          <span>{lastReply}</span>
          {indicators.unresponsive && <span>{RECRUITING_UNRESPONSIVE_HINT}</span>}
        </TooltipContent>
      </Tooltip>
      {indicators.unresponsive && (compact ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <Badge variant="outline" tabIndex={0} className="cursor-default border-red-500/40 text-red-300" aria-label={RECRUITING_UNRESPONSIVE_HINT}>
              <UserRoundXIcon aria-hidden />
            </Badge>
          </TooltipTrigger>
          <TooltipContent side="top">{RECRUITING_UNRESPONSIVE_HINT}</TooltipContent>
        </Tooltip>
      ) : (
        <span className="inline-flex items-center gap-1 text-xs text-red-300">
          <UserRoundXIcon className="size-3.5" aria-hidden />
          {RECRUITING_UNRESPONSIVE_HINT}
        </span>
      ))}
    </span>
  )
}
