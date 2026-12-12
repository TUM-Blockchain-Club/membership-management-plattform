// Screening arithmetic (plan section 9). Pure functions shared by the review API, the review page,
// the side panel and the dashboard, so every surface shows the same numbers.
//
// - A review's score is the weighted mean of its five rubric scores (equal weights by default, so it
//   equals `reviewAverage` from rubric.ts and the list projection's `average_score`).
// - An application's aggregate is the mean of its submitted reviews' scores, their spread (population
//   standard deviation), the recommendation tally and a `needsDiscussion` flag.
// - Coverage: every application needs `RECRUITING_REQUIRED_REVIEWS` submitted reviews; skips do not count.
import {
  RECRUITING_RECOMMENDATIONS,
  RECRUITING_REQUIRED_REVIEWS,
  type RecruitingOutcome,
  type RecruitingRecommendation,
} from './constants'
import { isCompleteRubricScores, RUBRIC_KEYS } from './rubric'
import type { RecruitingRecommendationTally, RecruitingReviewKind, RecruitingReviewState } from './types'

/** Relative weight per rubric key. Equal by default; the rubric has no weights (plan section 9). */
export type RubricWeights = Readonly<Record<string, number>>

export const DEFAULT_RUBRIC_WEIGHTS: RubricWeights = Object.freeze(Object.fromEntries(RUBRIC_KEYS.map((key) => [key, 1])))

/**
 * Spread (standard deviation of the review scores) from which an application is flagged for
 * discussion. Two reviews 1.2 points apart (e.g. 2.0 and 3.2) have a spread of 0.6.
 */
export const RECRUITING_DISCUSS_SPREAD = 0.6

export type ReviewForScoring = {
  state: RecruitingReviewState
  scores: Record<string, number> | null | undefined
  recommendation: RecruitingRecommendation | null
  kind?: RecruitingReviewKind
}

export type DiscussionReason = 'spread' | 'recommendation_split'

export type ReviewAggregate = {
  /** Submitted board reviews with a complete rubric. */
  submittedCount: number
  skippedCount: number
  /** Mean of the submitted reviews' scores (1–4), null without submitted reviews. */
  mean: number | null
  /** Population standard deviation of the review scores; 0 with one review, null with none. */
  spread: number | null
  min: number | null
  max: number | null
  /** Mean per rubric criterion across submitted reviews. */
  criterionMeans: Record<string, number | null>
  tally: RecruitingRecommendationTally
  /** At least one reviewer leans yes (yes/strong yes) and at least one leans no. */
  recommendationSplit: boolean
  needsDiscussion: boolean
  discussionReasons: DiscussionReason[]
}

const POSITIVE: ReadonlySet<RecruitingRecommendation> = new Set(['yes', 'strong_yes'])

/** Weighted mean of one review's rubric scores, or null when the rubric is incomplete. */
export function reviewScore(scores: unknown, weights: RubricWeights = DEFAULT_RUBRIC_WEIGHTS): number | null {
  if (!isCompleteRubricScores(scores)) return null
  let total = 0
  let weightSum = 0
  for (const key of RUBRIC_KEYS) {
    const weight = weights[key] ?? 0
    total += scores[key] * weight
    weightSum += weight
  }
  return weightSum > 0 ? total / weightSum : null
}

export function emptyRecommendationTally(): RecruitingRecommendationTally {
  return Object.fromEntries(RECRUITING_RECOMMENDATIONS.map((value) => [value, 0])) as RecruitingRecommendationTally
}

export function tallyRecommendations(recommendations: (RecruitingRecommendation | null | undefined)[]): RecruitingRecommendationTally {
  const tally = emptyRecommendationTally()
  for (const value of recommendations) if (value && value in tally) tally[value] += 1
  return tally
}

/** True when the tally has votes on both sides of yes/no. */
export function isRecommendationSplit(tally: RecruitingRecommendationTally): boolean {
  const yes = tally.yes + tally.strong_yes
  const no = tally.no + tally.strong_no
  return yes > 0 && no > 0
}

export function mean(values: number[]): number | null {
  return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null
}

/** Population standard deviation (the reviewers are the whole population of interest). */
export function standardDeviation(values: number[]): number | null {
  const average = mean(values)
  if (average === null) return null
  return Math.sqrt(values.reduce((sum, value) => sum + (value - average) ** 2, 0) / values.length)
}

const isBoardReview = (review: ReviewForScoring) => (review.kind ?? 'board') === 'board'

/** Aggregate of an application's reviews. AI reviews (later) are ignored here. */
export function summarizeReviews(
  reviews: readonly ReviewForScoring[],
  options: { weights?: RubricWeights; spreadThreshold?: number } = {},
): ReviewAggregate {
  const { weights = DEFAULT_RUBRIC_WEIGHTS, spreadThreshold = RECRUITING_DISCUSS_SPREAD } = options
  const board = reviews.filter(isBoardReview)
  const submitted = board.filter((review) => review.state === 'submitted' && isCompleteRubricScores(review.scores))
  const scores = submitted.map((review) => reviewScore(review.scores, weights) as number)
  const spread = standardDeviation(scores)
  const tally = tallyRecommendations(submitted.map((review) => review.recommendation))
  const recommendationSplit = isRecommendationSplit(tally)
  const discussionReasons: DiscussionReason[] = []
  // Rounded so floating-point noise (e.g. 0.6000000001) never decides the flag.
  if (spread !== null && submitted.length >= 2 && roundTo(spread, 6) >= spreadThreshold) discussionReasons.push('spread')
  if (recommendationSplit) discussionReasons.push('recommendation_split')
  return {
    submittedCount: submitted.length,
    skippedCount: board.filter((review) => review.state === 'skipped').length,
    mean: mean(scores),
    spread,
    min: scores.length ? Math.min(...scores) : null,
    max: scores.length ? Math.max(...scores) : null,
    criterionMeans: Object.fromEntries(
      RUBRIC_KEYS.map((key) => [key, mean(submitted.map((review) => (review.scores as Record<string, number>)[key]))]),
    ),
    tally,
    recommendationSplit,
    needsDiscussion: discussionReasons.length > 0,
    discussionReasons,
  }
}

export const DISCUSSION_REASON_LABELS: Record<DiscussionReason, string> = {
  spread: 'Reviewers scored this very differently.',
  recommendation_split: 'Reviewers disagree on yes or no.',
}

// ---------------------------------------------------------------------------------------------
// Coverage
// ---------------------------------------------------------------------------------------------

/** Submitted reviews still missing before the application is covered (never negative). */
export function reviewsNeeded(submittedCount: number, required = RECRUITING_REQUIRED_REVIEWS): number {
  return Math.max(0, required - submittedCount)
}

export function hasEnoughReviews(submittedCount: number, required = RECRUITING_REQUIRED_REVIEWS): boolean {
  return reviewsNeeded(submittedCount, required) === 0
}

/** `1/2`-style label; counts above the requirement are shown as they are (`3/2`). */
export function reviewCoverageLabel(submittedCount: number, required = RECRUITING_REQUIRED_REVIEWS): string {
  return `${submittedCount}/${required}`
}

export type CoverageItem = { review_count: number; outcome: RecruitingOutcome | null }

export type ReviewCoverage = {
  /** Active applications (no outcome). */
  active: number
  /** Active applications with fewer than the required reviews. */
  needingReviews: number
  /** Active applications by submitted review count: 0, 1, … , `required` or more. */
  byCount: number[]
  /** Submitted reviews still missing across active applications. */
  missingReviews: number
}

export function summarizeCoverage(items: readonly CoverageItem[], required = RECRUITING_REQUIRED_REVIEWS): ReviewCoverage {
  const byCount = Array.from({ length: required + 1 }, () => 0)
  let needingReviews = 0
  let missingReviews = 0
  let active = 0
  for (const item of items) {
    if (item.outcome !== null) continue
    active += 1
    byCount[Math.min(item.review_count, required)] += 1
    const missing = reviewsNeeded(item.review_count, required)
    if (missing > 0) needingReviews += 1
    missingReviews += missing
  }
  return { active, needingReviews, byCount, missingReviews }
}

// ---------------------------------------------------------------------------------------------
// Review queue
// ---------------------------------------------------------------------------------------------

export type QueueCandidate = {
  id: string
  outcome: RecruitingOutcome | null
  review_count: number
  submitted_at: string
  my_review_state: RecruitingReviewState | null
}

/** Active applications the viewer has neither reviewed nor skipped. */
export function isInReviewQueue(item: QueueCandidate): boolean {
  return item.outcome === null && item.my_review_state === null
}

/** Fewest submitted reviews first, then oldest, then id (stable). */
export function compareReviewQueue(a: QueueCandidate, b: QueueCandidate): number {
  return (
    a.review_count - b.review_count ||
    Date.parse(a.submitted_at) - Date.parse(b.submitted_at) ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  )
}

export function buildReviewQueue<T extends QueueCandidate>(items: readonly T[]): T[] {
  return items.filter(isInReviewQueue).sort(compareReviewQueue)
}

// ---------------------------------------------------------------------------------------------
// Formatting
// ---------------------------------------------------------------------------------------------

export function roundTo(value: number, digits: number): number {
  const factor = 10 ** digits
  return Math.round(value * factor) / factor
}

/** `3.2`; `–` for null. */
export function formatScore(value: number | null | undefined, digits = 1): string {
  return value === null || value === undefined || Number.isNaN(value) ? '–' : roundTo(value, digits).toFixed(digits)
}
