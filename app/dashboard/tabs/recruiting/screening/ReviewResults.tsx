'use client'

// Colleagues' reviews once they are visible: the aggregate (mean, spread, tally, "Discuss") and one
// card per reviewer with their scores, recommendation and comment.
import { MessageSquareWarningIcon } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { RECRUITING_RECOMMENDATIONS, type RecruitingRecommendation } from '@/lib/recruiting/constants'
import { RECOMMENDATION_LABELS, RECRUITING_RUBRIC } from '@/lib/recruiting/rubric'
import { DISCUSSION_REASON_LABELS, formatScore, reviewScore, type ReviewAggregate } from '@/lib/recruiting/scoring'
import type { RecruitingVisibleReview } from '@/lib/recruiting/types'
import { cn } from '@/lib/utils'

export const CRITERION_SHORT_LABELS: Record<string, string> = {
  motivation: 'Motivation',
  blockchain: 'Blockchain',
  proof_of_work: 'Proof of work',
  initiative: 'Initiative',
  department_fit: 'Dept. fit',
}

const RECOMMENDATION_TONE: Record<RecruitingRecommendation, string> = {
  strong_no: 'border-destructive/40 bg-destructive/15 text-destructive',
  no: 'border-destructive/30 text-destructive',
  yes: 'border-emerald-600/40 text-emerald-700 dark:border-emerald-400/40 dark:text-emerald-300',
  strong_yes: 'border-emerald-600/50 bg-emerald-500/15 text-emerald-800 dark:border-emerald-400/50 dark:text-emerald-200',
}

export function RecommendationBadge({ value, className }: { value: RecruitingRecommendation; className?: string }) {
  return (
    <Badge variant="outline" className={cn(RECOMMENDATION_TONE[value], className)}>
      {RECOMMENDATION_LABELS[value]}
    </Badge>
  )
}

export function DiscussBadge({ summary }: { summary: ReviewAggregate }) {
  if (!summary.needsDiscussion) return null
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Badge tabIndex={0} variant="outline" className="cursor-default border-amber-500/50 bg-amber-500/10 text-amber-800 dark:text-amber-200">
          <MessageSquareWarningIcon data-icon="inline-start" aria-hidden />
          Discuss
        </Badge>
      </TooltipTrigger>
      <TooltipContent side="top" className="flex-col items-start gap-0.5">
        {summary.discussionReasons.map((reason) => (
          <span key={reason}>{DISCUSSION_REASON_LABELS[reason]}</span>
        ))}
      </TooltipContent>
    </Tooltip>
  )
}

const dateFormat = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' })

function initials(name: string) {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]?.toUpperCase()).join('')
}

export function ReviewSummary({ summary }: { summary: ReviewAggregate }) {
  if (summary.submittedCount === 0) {
    return <p className="text-sm text-muted-foreground">No submitted reviews yet.</p>
  }
  const votes = RECRUITING_RECOMMENDATIONS.filter((value) => summary.tally[value] > 0)
  return (
    <dl className="grid grid-cols-[auto_auto_1fr] items-end gap-x-5 gap-y-1">
      <div>
        <dt className="text-xs text-muted-foreground">Average</dt>
        <dd className="text-2xl font-semibold tabular-nums text-foreground">
          {formatScore(summary.mean)}
          <span className="text-sm font-normal text-muted-foreground"> / 4</span>
        </dd>
      </div>
      <div>
        <dt className="text-xs text-muted-foreground">Spread</dt>
        <dd className="pb-0.5 text-base font-medium tabular-nums text-foreground">
          {summary.submittedCount > 1 ? `±${formatScore(summary.spread)}` : '–'}
        </dd>
      </div>
      <div className="min-w-0">
        <dt className="sr-only">Recommendations</dt>
        <dd className="flex flex-wrap justify-end gap-1 pb-0.5">
          {votes.map((value) => (
            <span key={value} className="inline-flex items-center gap-1 text-xs text-muted-foreground tabular-nums">
              {summary.tally[value]}×<RecommendationBadge value={value} />
            </span>
          ))}
        </dd>
      </div>
    </dl>
  )
}

function ReviewCard({ review, mine }: { review: RecruitingVisibleReview; mine: boolean }) {
  const name = review.reviewer?.name ?? 'Former member'
  const score = reviewScore(review.scores)
  return (
    <li className="rounded-lg border border-border bg-card px-3 py-2.5">
      <div className="flex items-center gap-2.5">
        <span
          aria-hidden
          className="flex size-7 shrink-0 items-center justify-center rounded-full bg-muted text-[11px] font-medium text-muted-foreground"
        >
          {initials(name)}
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium text-foreground">
            {name}
            {mine && <span className="font-normal text-muted-foreground"> (you)</span>}
          </p>
          <p className="truncate text-xs text-muted-foreground">
            {[review.reviewer?.department, dateFormat.format(new Date(review.submitted_at))].filter(Boolean).join(' · ')}
          </p>
        </div>
        {review.state === 'submitted' && review.recommendation ? (
          <div className="flex shrink-0 items-center gap-2">
            <span className="text-sm font-semibold tabular-nums text-foreground">{formatScore(score)}</span>
            <RecommendationBadge value={review.recommendation} />
          </div>
        ) : (
          <Badge variant="outline" className="shrink-0 text-muted-foreground">Skipped</Badge>
        )}
      </div>
      {review.state === 'submitted' && (
        <dl className="mt-2.5 grid grid-cols-5 gap-1">
          {RECRUITING_RUBRIC.map((criterion) => (
            <div key={criterion.key} className="flex flex-col items-center gap-0.5 rounded-md bg-muted/50 px-1 py-1 text-center">
              <dt className="text-[10px] leading-tight text-muted-foreground sm:text-[11px]">
                <Tooltip>
                  <TooltipTrigger asChild>
                    <span className="cursor-default">{CRITERION_SHORT_LABELS[criterion.key] ?? criterion.label}</span>
                  </TooltipTrigger>
                  <TooltipContent side="top">{criterion.label}</TooltipContent>
                </Tooltip>
              </dt>
              <dd className="text-sm font-semibold tabular-nums text-foreground">{review.scores[criterion.key] ?? '–'}</dd>
            </div>
          ))}
        </dl>
      )}
      {review.comment && <p className="mt-2 text-sm whitespace-pre-line text-foreground/90">{review.comment}</p>}
    </li>
  )
}

export function ReviewList({ reviews, viewerMemberId }: { reviews: RecruitingVisibleReview[]; viewerMemberId: number | null }) {
  // Colleagues first (newest last), your own at the end.
  const sorted = [...reviews].sort(
    (a, b) => Number(a.reviewer_member_id === viewerMemberId) - Number(b.reviewer_member_id === viewerMemberId),
  )
  return (
    <ul className="flex flex-col gap-2">
      {sorted.map((review) => (
        <ReviewCard key={review.id} review={review} mine={review.reviewer_member_id === viewerMemberId} />
      ))}
    </ul>
  )
}
