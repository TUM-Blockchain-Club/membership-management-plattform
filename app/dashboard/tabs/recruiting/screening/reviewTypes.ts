// Response shapes of the screening endpoints (E3). Safe for client and server.
//   GET  /api/recruiting/review-queue?cycle=<id>   → RecruitingReviewQueueResponse
//   GET  /api/recruiting/reviews/[applicationId]   → RecruitingApplicationReviewsResponse
//   PUT  /api/recruiting/reviews/[applicationId]   → RecruitingSaveReviewResponse
import type { RecruitingOutcome, RecruitingRecommendation } from '@/lib/recruiting/constants'
import type { ReviewAggregate } from '@/lib/recruiting/scoring'
import type {
  RecruitingApplicationListItem,
  RecruitingCycle,
  RecruitingLongAnswers,
  RecruitingReviewRow,
  RecruitingReviewState,
  RecruitingVisibleReview,
} from '@/lib/recruiting/types'

/** A queue entry: the list projection plus what the review page needs to read the application. */
export type RecruitingReviewQueueItem = RecruitingApplicationListItem & {
  motivation_remote: string | null
  answers: RecruitingLongAnswers
  has_cv: boolean
}

export type RecruitingReviewQueueCounts = {
  /** Applications without an outcome in this cycle. */
  total_active: number
  /** Active applications with fewer than the required submitted reviews. */
  needing_reviews: number
  /** Total individual reviews still missing across active applications (Σ max(0, required - count)). */
  missing_reviews: number
  /** Applications in this cycle the viewer submitted a review for. */
  reviewed_by_me: number
  skipped_by_me: number
  /** Length of `items`. */
  in_queue: number
}

export type RecruitingReviewQueueResponse = {
  ok: true
  cycle: RecruitingCycle | null
  /** Active applications the viewer has neither reviewed nor skipped; fewest reviews first, then oldest. */
  items: RecruitingReviewQueueItem[]
  counts: RecruitingReviewQueueCounts
  required_reviews: number
}

export type RecruitingApplicationReviewsResponse = {
  ok: true
  application_id: string
  required_reviews: number
  /** Submitted board reviews (always visible). */
  review_count: number
  /** Application outcome when decided, else null. */
  outcome: RecruitingOutcome | null
  /** True when the application is decided and scoring is closed. */
  reviews_locked: boolean
  my_review: RecruitingReviewRow | null
  /**
   * Every review (the viewer's own included) once the viewer submitted or skipped; `null` while hidden
   * by the independence rule.
   */
  reviews: RecruitingVisibleReview[] | null
  /** Aggregate of the submitted reviews; `null` while hidden. */
  summary: ReviewAggregate | null
}

export type RecruitingSaveReviewResponse = RecruitingApplicationReviewsResponse & {
  /** The saved review (same as `my_review`). */
  review: RecruitingReviewRow
}

export type RecruitingSaveReviewRequest = {
  state: RecruitingReviewState
  scores?: Record<string, number>
  recommendation?: RecruitingRecommendation | null
  comment?: string | null
}
