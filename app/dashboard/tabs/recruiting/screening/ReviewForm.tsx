'use client'

// The rubric form: five criteria scored 1–4 (anchor text for the hovered/selected score), an
// overall recommendation and an optional comment. With `shortcuts`, the keyboard drives it:
// 1–4 score the focused criterion and advance, y/n (Shift for strong) pick the recommendation,
// c jumps to the comment, Enter submits, s skips.
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { EyeIcon, Loader2Icon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { RECRUITING_LIMITS, RECRUITING_RECOMMENDATIONS, type RecruitingRecommendation } from '@/lib/recruiting/constants'
import { RECOMMENDATION_LABELS, RECRUITING_RUBRIC, type RubricScore } from '@/lib/recruiting/rubric'
import { formatScore, reviewScore } from '@/lib/recruiting/scoring'
import type { RecruitingReviewRow } from '@/lib/recruiting/types'
import { cn } from '@/lib/utils'
import { clearReviewDraft, isTypingTarget, loadReviewDraft, saveReviewDraft } from './reviewClient'
import { Kbd } from './Kbd'

export type ReviewFormValue = {
  scores: Record<string, number>
  recommendation: RecruitingRecommendation
  comment: string | null
}

export type ReviewFormProps = {
  initial: RecruitingReviewRow | null
  saving: boolean
  onSubmit: (value: ReviewFormValue) => void
  /** Shown as "Skip & show reviews" when given. */
  onSkip?: () => void
  onCancel?: () => void
  shortcuts?: boolean
  cycleId?: string | null
  applicationId?: string
  viewerMemberId?: number | null
  onRatedCountChange?: (ratedCount: number) => void
}

const SCORES: RubricScore[] = [1, 2, 3, 4]
const RECOMMENDATION_FOCUS = RECRUITING_RUBRIC.length

export const RECOMMENDATION_SHORTCUTS: Record<RecruitingRecommendation, string> = {
  strong_no: '⇧N',
  no: 'N',
  yes: 'Y',
  strong_yes: '⇧Y',
}

const RECOMMENDATION_SELECTED: Record<RecruitingRecommendation, string> = {
  strong_no: 'data-[state=on]:border-destructive data-[state=on]:bg-destructive/15 data-[state=on]:text-destructive',
  no: 'data-[state=on]:border-destructive/60 data-[state=on]:bg-destructive/10',
  yes: 'data-[state=on]:border-emerald-600/60 data-[state=on]:bg-emerald-500/10 dark:data-[state=on]:border-emerald-400/60',
  strong_yes:
    'data-[state=on]:border-emerald-600 data-[state=on]:bg-emerald-500/20 data-[state=on]:text-emerald-800 dark:data-[state=on]:border-emerald-400 dark:data-[state=on]:text-emerald-200',
}

function initialScores(review: RecruitingReviewRow | null): Record<string, number> {
  return review?.state === 'submitted' ? { ...review.scores } : {}
}

export function ReviewForm({
  initial,
  saving,
  onSubmit,
  onSkip,
  onCancel,
  shortcuts = false,
  cycleId,
  applicationId,
  viewerMemberId,
  onRatedCountChange,
}: ReviewFormProps) {
  const [storedDraft] = useState(() => loadReviewDraft(cycleId, applicationId, viewerMemberId))
  const [scores, setScores] = useState<Record<string, number>>(() =>
    storedDraft ? { ...storedDraft.scores } : initialScores(initial),
  )
  const [recommendation, setRecommendation] = useState<RecruitingRecommendation | null>(() =>
    storedDraft ? storedDraft.recommendation : initial?.state === 'submitted' ? initial.recommendation : null,
  )
  const [comment, setComment] = useState(() => (storedDraft ? storedDraft.comment : (initial?.comment ?? '')))
  const [hasDraft, setHasDraft] = useState(() => Boolean(storedDraft))
  const [draftSaved, setDraftSaved] = useState(false)
  const [focus, setFocus] = useState(0)
  const [hover, setHover] = useState<{ key: string; score: number } | null>(null)
  const [showErrors, setShowErrors] = useState(false)
  const commentRef = useRef<HTMLTextAreaElement>(null)
  const commentId = useId()

  const latestRef = useRef({ scores, recommendation, comment })
  useEffect(() => {
    latestRef.current = { scores, recommendation, comment }
  }, [comment, recommendation, scores])

  const ratedCount = RECRUITING_RUBRIC.filter((criterion) => Boolean(scores[criterion.key])).length
  const missing = RECRUITING_RUBRIC.filter((criterion) => !scores[criterion.key]).map((criterion) => criterion.key)
  const complete = missing.length === 0 && recommendation !== null
  const preview = missing.length === 0 ? reviewScore(scores) : null

  useEffect(() => {
    onRatedCountChange?.(ratedCount)
  }, [onRatedCountChange, ratedCount])

  const persistDraft = useCallback(
    (next: { scores: Record<string, number>; recommendation: RecruitingRecommendation | null; comment: string }) => {
      latestRef.current = next
      const isEmpty = Object.keys(next.scores).length === 0 && next.recommendation === null && next.comment.trim() === ''
      if (isEmpty && !initial) {
        clearReviewDraft(cycleId, applicationId, viewerMemberId)
        setHasDraft(false)
        setDraftSaved(false)
        return
      }
      const saved = saveReviewDraft(cycleId, applicationId, viewerMemberId, next)
      if (saved) {
        setHasDraft(true)
        setDraftSaved(true)
      }
    },
    [applicationId, cycleId, initial, viewerMemberId],
  )

  const submit = useCallback(() => {
    if (saving) return
    if (!complete || !recommendation) {
      setShowErrors(true)
      const firstMissing = RECRUITING_RUBRIC.findIndex((criterion) => !scores[criterion.key])
      setFocus(firstMissing === -1 ? RECOMMENDATION_FOCUS : firstMissing)
      return
    }
    onSubmit({ scores, recommendation, comment: comment.trim() || null })
  }, [comment, complete, onSubmit, recommendation, saving, scores])

  const setScore = useCallback((index: number, value: number) => {
    const criterion = RECRUITING_RUBRIC[index]
    if (!criterion) return
    const nextScores = { ...latestRef.current.scores, [criterion.key]: value }
    setScores(nextScores)
    persistDraft({ ...latestRef.current, scores: nextScores })
  }, [persistDraft])

  const updateRecommendation = useCallback((next: RecruitingRecommendation) => {
    setRecommendation(next)
    persistDraft({ ...latestRef.current, recommendation: next })
  }, [persistDraft])

  const updateComment = useCallback((next: string) => {
    setComment(next)
    persistDraft({ ...latestRef.current, comment: next })
  }, [persistDraft])

  const discardDraft = useCallback(() => {
    clearReviewDraft(cycleId, applicationId, viewerMemberId)
    const nextScores = initialScores(initial)
    const nextRec = initial?.state === 'submitted' ? initial.recommendation : null
    const nextComment = initial?.comment ?? ''
    latestRef.current = { scores: nextScores, recommendation: nextRec, comment: nextComment }
    setScores(nextScores)
    setRecommendation(nextRec)
    setComment(nextComment)
    setHasDraft(false)
    setDraftSaved(false)
    setShowErrors(false)
  }, [applicationId, cycleId, initial, viewerMemberId])

  const handleCancel = useCallback(() => {
    clearReviewDraft(cycleId, applicationId, viewerMemberId)
    setHasDraft(false)
    setDraftSaved(false)
    onCancel?.()
  }, [applicationId, cycleId, onCancel, viewerMemberId])

  useEffect(() => {
    if (!shortcuts) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.altKey) return
      if (isTypingTarget(event.target)) {
        if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
          event.preventDefault()
          submit()
        } else if (event.key === 'Escape' && event.target instanceof HTMLElement) {
          event.target.blur()
        }
        return
      }
      if (event.metaKey || event.ctrlKey) return
      const digit = Number(event.key)
      if (Number.isInteger(digit) && digit >= 1 && digit <= 4) {
        event.preventDefault()
        if (focus >= RECOMMENDATION_FOCUS) {
          updateRecommendation(RECRUITING_RECOMMENDATIONS[digit - 1])
        } else {
          setScore(focus, digit)
          setFocus(focus + 1)
        }
        return
      }
      const byKey: Record<string, RecruitingRecommendation> = { y: 'yes', Y: 'strong_yes', n: 'no', N: 'strong_no' }
      if (event.key in byKey) {
        event.preventDefault()
        updateRecommendation(byKey[event.key])
        setFocus(RECOMMENDATION_FOCUS)
      } else if (event.key === 'Enter') {
        // Let buttons and links handle their own Enter.
        if (event.target instanceof HTMLElement && event.target.closest('button, a')) return
        event.preventDefault()
        submit()
      } else if (event.key === 's' && onSkip) {
        event.preventDefault()
        onSkip()
      } else if (event.key === 'c') {
        event.preventDefault()
        commentRef.current?.focus()
      }
    }
    // Capture phase: runs before page-level shortcuts, which skip handled (defaultPrevented) events.
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [focus, onSkip, setScore, shortcuts, submit, updateRecommendation])

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault()
        submit()
      }}
    >
      <ol className="flex flex-col gap-1">
        {RECRUITING_RUBRIC.map((criterion, index) => {
          const value = scores[criterion.key] as RubricScore | undefined
          const shown = hover?.key === criterion.key ? (hover.score as RubricScore) : value
          const invalid = showErrors && !value
          const focused = shortcuts && focus === index
          return (
            <li
              key={criterion.key}
              data-focused={focused || undefined}
              onPointerDown={() => setFocus(index)}
              className={cn(
                'rounded-lg border border-transparent px-3 py-2 transition-colors',
                focused && 'border-border bg-muted/50',
                invalid && 'border-destructive/50',
              )}
            >
              <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
                <div className="min-w-0 flex-1 basis-48">
                  <p id={`${commentId}-${criterion.key}`} className="text-sm font-medium text-foreground">
                    {criterion.label}
                  </p>
                  <p className="text-xs text-muted-foreground">{criterion.question}</p>
                </div>
                <ToggleGroup
                  type="single"
                  variant="outline"
                  spacing={0}
                  value={value ? String(value) : ''}
                  onValueChange={(next) => {
                    if (next) setScore(index, Number(next))
                    setFocus(index)
                  }}
                  aria-labelledby={`${commentId}-${criterion.key}`}
                  onPointerLeave={() => setHover(null)}
                >
                  {SCORES.map((score) => (
                    <ToggleGroupItem
                      key={score}
                      value={String(score)}
                      size="lg"
                      className="w-11 tabular-nums"
                      aria-label={`${score}: ${criterion.anchors[score]}`}
                      onPointerEnter={(event) => {
                        if (event.pointerType === 'mouse') setHover({ key: criterion.key, score })
                      }}
                    >
                      {score}
                    </ToggleGroupItem>
                  ))}
                </ToggleGroup>
              </div>
              {(shown || invalid || focused) && (
                <p className={cn('mt-1.5 min-h-4 text-xs', shown ? 'text-foreground/80' : 'text-muted-foreground/70')} aria-live="polite">
                  {shown ? (
                    <>
                      <span className="font-medium tabular-nums">{shown}</span> · {criterion.anchors[shown]}
                    </>
                  ) : invalid ? (
                    <span className="text-destructive">Pick a score.</span>
                  ) : focused ? (
                    '1 weak · 4 outstanding'
                  ) : null}
                </p>
              )}
            </li>
          )
        })}
      </ol>

      <div
        className={cn(
          'flex flex-col gap-2 rounded-lg border border-transparent px-3 py-2.5 transition-colors',
          shortcuts && focus === RECOMMENDATION_FOCUS && 'border-border bg-muted/50',
          showErrors && !recommendation && 'border-destructive/50',
        )}
        onPointerDown={() => setFocus(RECOMMENDATION_FOCUS)}
      >
        <div className="flex items-baseline justify-between gap-2">
          <p id={`${commentId}-recommendation`} className="text-sm font-medium text-foreground">
            Overall recommendation
          </p>
          {preview !== null && (
            <span className="text-xs text-muted-foreground">
              Score <span className="font-medium tabular-nums text-foreground">{formatScore(preview)}</span> / 4
            </span>
          )}
        </div>
        <ToggleGroup
          type="single"
          variant="outline"
          value={recommendation ?? ''}
          onValueChange={(next) => {
            if (next) updateRecommendation(next as RecruitingRecommendation)
          }}
          spacing={1.5}
          aria-labelledby={`${commentId}-recommendation`}
          className="grid w-full grid-cols-2"
        >
          {RECRUITING_RECOMMENDATIONS.map((value) => (
            <ToggleGroupItem key={value} value={value} size="lg" className={cn('min-w-0 px-3', shortcuts && 'sm:justify-between', RECOMMENDATION_SELECTED[value])}>
              <span className="truncate">{RECOMMENDATION_LABELS[value]}</span>
              {shortcuts && <Kbd className="hidden sm:inline-flex">{RECOMMENDATION_SHORTCUTS[value]}</Kbd>}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
        {showErrors && !recommendation && <p className="text-xs text-destructive">Choose a recommendation.</p>}
      </div>

      <div className="flex flex-col gap-1.5 px-3">
        <label htmlFor={commentId} className="flex items-baseline justify-between text-sm font-medium text-foreground">
          <span>
            Comment <span className="font-normal text-muted-foreground">(optional)</span>
          </span>
          {shortcuts && <Kbd className="hidden sm:inline-flex">C</Kbd>}
        </label>
        <Textarea
          id={commentId}
          ref={commentRef}
          value={comment}
          maxLength={RECRUITING_LIMITS.reviewCommentMaxLength}
          onChange={(event) => updateComment(event.target.value)}
          placeholder="Anything colleagues should know"
          rows={3}
          className="min-h-20 resize-y"
        />
        {comment.length > RECRUITING_LIMITS.reviewCommentMaxLength - 200 && (
          <p className="text-right text-xs text-muted-foreground tabular-nums">
            {comment.length}/{RECRUITING_LIMITS.reviewCommentMaxLength}
          </p>
        )}
      </div>

      <div className="flex flex-col gap-3 px-3">
        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit" disabled={saving}>
            {saving && <Loader2Icon className="animate-spin" aria-hidden />}
            {initial?.state === 'submitted' ? 'Update review' : 'Submit review'}
            {shortcuts && <Kbd className="hidden border-primary-foreground/30 bg-primary-foreground/10 text-primary-foreground sm:inline-flex">↵</Kbd>}
          </Button>
          {onCancel && (
            <Button type="button" variant="ghost" onClick={handleCancel} disabled={saving}>
              Cancel
            </Button>
          )}
          {hasDraft && (
            <Button type="button" variant="ghost" size="sm" onClick={discardDraft} disabled={saving} data-testid="review-discard-draft">
              Discard draft
            </Button>
          )}
          {draftSaved && (
            <span className="text-xs text-muted-foreground" data-testid="review-draft-saved">
              Draft saved
            </span>
          )}
          {showErrors && !complete && (
            <p className="text-xs text-destructive">Score all five criteria and choose a recommendation.</p>
          )}
        </div>
        {onSkip && (
          <div className="flex flex-col items-start gap-1 border-t border-border pt-3">
            <Button type="button" variant="outline" size="sm" onClick={onSkip} disabled={saving}>
              <EyeIcon aria-hidden />
              Skip &amp; show reviews
              {shortcuts && <Kbd className="hidden sm:inline-flex">S</Kbd>}
            </Button>
            <p className="text-xs text-muted-foreground">
              Records an abstention / recusal (for example, you know them) and reveals colleagues&apos;
              reviews. A skip doesn&apos;t count towards the 2 reviews.
            </p>
          </div>
        )}
      </div>
    </form>
  )
}
