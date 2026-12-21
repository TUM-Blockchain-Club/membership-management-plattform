'use client'

// Reviews for one application (side panel and review page): the rubric form, "Skip and show
// reviews", and colleagues' reviews once the viewer has submitted or skipped (the API enforces
// that; coordination §1.3).
import { useState } from 'react'
import useSWR, { useSWRConfig } from 'swr'
import { toast } from 'sonner'
import { EyeOffIcon, LockIcon, PencilIcon, RotateCwIcon } from 'lucide-react'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { hasEnoughReviews, reviewCoverageLabel } from '@/lib/recruiting/scoring'
import type { RecruitingReviewState } from '@/lib/recruiting/types'
import { cn } from '@/lib/utils'
import { clearReviewDraft, fetchApplicationReviews, reviewsUrl, saveReview } from './reviewClient'
import { ReviewForm, type ReviewFormValue } from './ReviewForm'
import { DiscussBadge, ReviewList, ReviewSummary } from './ReviewResults'
import type { RecruitingApplicationReviewsResponse, RecruitingSaveReviewRequest } from './reviewTypes'

export type ReviewSectionProps = {
  applicationId: string
  cycleId?: string | null
  viewerMemberId?: number | null
  /** Called after the viewer's review was saved (e.g. to refresh the table). */
  onChanged?: () => void
  /** Review page only: keyboard shortcuts for the form. */
  shortcuts?: boolean
  /** Review page only: called with the saved state. */
  onSaved?: (state: RecruitingReviewState) => void
  /** Called as the reviewer rates criteria (0–5) for mobile progress indicators. */
  onRatedCountChange?: (ratedCount: number) => void
  /** Hide the section heading (when the host already shows one). */
  hideHeading?: boolean
  className?: string
}

export function ReviewSection({
  applicationId,
  cycleId,
  viewerMemberId,
  onChanged,
  shortcuts = false,
  onSaved,
  onRatedCountChange,
  hideHeading = false,
  className,
}: ReviewSectionProps) {
  const key = reviewsUrl(applicationId)
  const { mutate: globalMutate } = useSWRConfig()
  const { data, error, isLoading, mutate } = useSWR<RecruitingApplicationReviewsResponse>(key, fetchApplicationReviews, {
    revalidateOnFocus: true,
  })
  const [editing, setEditing] = useState(false)
  const [saving, setSaving] = useState(false)

  async function save(payload: RecruitingSaveReviewRequest) {
    setSaving(true)
    try {
      const result = await saveReview(applicationId, payload)
      clearReviewDraft(cycleId, applicationId, viewerMemberId)
      await mutate(result, { revalidate: false })
      setEditing(false)
      toast.success(payload.state === 'skipped' ? 'Skipped. Colleagues’ reviews are now visible.' : 'Review saved.')
      void globalMutate(
        (cacheKey) =>
          typeof cacheKey === 'string' &&
          (cacheKey.startsWith('/api/recruiting/applications') ||
            cacheKey.startsWith('/api/recruiting/dashboard') ||
            cacheKey.startsWith('/api/recruiting/review-queue')),
      )
      onChanged?.()
      onSaved?.(payload.state)
    } catch (saveError) {
      toast.error(saveError instanceof Error ? saveError.message : 'The review could not be saved.')
    } finally {
      setSaving(false)
    }
  }

  const submit = (value: ReviewFormValue) => save({ state: 'submitted', ...value })
  const skip = () => save({ state: 'skipped' })

  if (isLoading && !data) {
    return (
      <section className={cn('flex flex-col gap-3', className)} aria-busy="true" aria-label="Reviews">
        <Skeleton className="h-5 w-32" />
        {Array.from({ length: 5 }, (_, index) => (
          <Skeleton key={index} className="h-14 w-full" />
        ))}
      </section>
    )
  }

  if (error || !data) {
    return (
      <Alert className={className}>
        <AlertTitle>Reviews could not be loaded</AlertTitle>
        <AlertDescription className="flex flex-col items-start gap-2">
          {error instanceof Error ? error.message : 'Something went wrong.'}
          <Button size="sm" variant="outline" onClick={() => mutate()}>
            <RotateCwIcon aria-hidden />
            Try again
          </Button>
        </AlertDescription>
      </Alert>
    )
  }

  const mine = data.my_review
  const locked = Boolean(data.reviews_locked || data.outcome !== null)
  const showForm = !locked && (!mine || editing)
  const covered = hasEnoughReviews(data.review_count, data.required_reviews)
  const others = (data.reviews ?? []).filter((review) => review.reviewer_member_id !== mine?.reviewer_member_id)

  return (
    <section className={cn('flex flex-col gap-4', className)} aria-label="Reviews">
      <header className="flex flex-wrap items-center gap-2">
        {!hideHeading && <h3 className="text-base font-semibold text-foreground">Reviews</h3>}
        <Badge
          variant="outline"
          className={cn('tabular-nums', covered ? 'border-emerald-600/40 text-emerald-700 dark:text-emerald-300' : 'text-muted-foreground')}
          title={`${data.review_count} of ${data.required_reviews} required reviews submitted`}
        >
          {reviewCoverageLabel(data.review_count, data.required_reviews)} reviews
        </Badge>
        {data.summary && <DiscussBadge summary={data.summary} />}
      </header>

      {locked ? (
        <div
          className="flex items-start gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2 text-sm text-muted-foreground"
          data-testid="reviews-locked-notice"
        >
          <LockIcon className="mt-0.5 size-4 shrink-0" aria-hidden />
          <span>Scoring is closed because this application is {data.outcome ?? 'decided'}.</span>
        </div>
      ) : showForm ? (
        <ReviewForm
          key={`${applicationId}:${mine?.updated_at ?? 'new'}`}
          initial={mine}
          saving={saving}
          onSubmit={submit}
          onSkip={mine ? undefined : skip}
          onCancel={editing ? () => setEditing(false) : undefined}
          shortcuts={shortcuts}
          cycleId={cycleId}
          applicationId={applicationId}
          viewerMemberId={viewerMemberId}
          onRatedCountChange={onRatedCountChange}
        />
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-muted/50 px-3 py-2 text-sm">
          <span className="text-muted-foreground">
            {mine?.state === 'skipped' ? 'You skipped this application.' : 'You reviewed this application.'}
          </span>
          <Button size="sm" variant="outline" onClick={() => setEditing(true)}>
            <PencilIcon aria-hidden />
            {mine?.state === 'skipped' ? 'Write a review' : 'Edit your review'}
          </Button>
        </div>
      )}

      {data.reviews && data.summary ? (
        <div className="flex flex-col gap-3">
          <ReviewSummary summary={data.summary} />
          {data.reviews.length > 0 && (
            <ReviewList
              reviews={editing && !locked ? others : data.reviews}
              viewerMemberId={mine?.reviewer_member_id ?? viewerMemberId ?? null}
            />
          )}
        </div>
      ) : (
        <p className="flex items-start gap-2 text-sm text-muted-foreground">
          <EyeOffIcon className="mt-0.5 size-4 shrink-0" aria-hidden />
          {data.review_count === 0
            ? 'Nobody has reviewed this application yet.'
            : `${data.review_count} ${data.review_count === 1 ? 'colleague has' : 'colleagues have'} reviewed this. Their reviews appear after you submit yours or skip.`}
        </p>
      )}
    </section>
  )
}
