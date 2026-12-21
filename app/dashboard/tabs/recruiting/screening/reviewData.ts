import 'server-only'

// Server-side reads for screening (E3): the review queue and an application's reviews with the
// independence rule (others' reviews stay hidden until the viewer submitted or skipped). Used by
// the /api/recruiting/{review-queue,reviews} routes and the /recruiting/review page. Service role
// only; callers check the `access` capability first.
import {
  normalizeDepartmentName,
  normalizeDepartmentRatings,
  RECRUITING_REQUIRED_REVIEWS,
  type RecruitingOutcome,
  type RecruitingRecommendation,
} from '@/lib/recruiting/constants'
import { findDuplicateNameIds } from '@/lib/recruiting/knockouts'
import { buildReviewQueue, summarizeReviews, tallyRecommendations, reviewScore, mean } from '@/lib/recruiting/scoring'
import type {
  RecruitingApplicationListItem,
  RecruitingCycle,
  RecruitingLongAnswers,
  RecruitingMemberSummary,
  RecruitingReviewRow,
  RecruitingVisibleReview,
} from '@/lib/recruiting/types'
import { RecruitingDbError, RecruitingSetupError, type RecruitingDbClient } from '@/lib/server/recruiting/db'
import type {
  RecruitingApplicationReviewsResponse,
  RecruitingReviewQueueItem,
  RecruitingReviewQueueResponse,
} from './reviewTypes'

const MISSING_CODES = new Set(['PGRST202', 'PGRST205', '42P01', '42883'])

function fail(error: { code?: string; message?: string }, what: string): never {
  if (MISSING_CODES.has(error.code ?? '')) throw new RecruitingSetupError(`${what}: apply supabase/recruiting.sql (${error.code})`)
  throw new RecruitingDbError(`${what} failed: ${error.message ?? 'unknown error'}`, error.code)
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export const isApplicationId = (value: unknown): value is string => typeof value === 'string' && UUID_PATTERN.test(value)

export const REVIEW_COLUMNS =
  'id, cycle_id, application_id, reviewer_member_id, kind, state, scores, recommendation, comment, submitted_at, created_at, updated_at'

const LIST_COLUMNS = [
  'id', 'cycle_id', 'reference', 'submitted_at', 'source', 'full_name', 'email', 'linkedin_url', 'github_url', 'in_munich',
  'university', 'university_other', 'subject', 'degree', 'degree_other', 'semester', 'hours_per_week', 'hackathon_before',
  'onboarding_available', 'department_ratings', 'cv_status', 'stage', 'outcome', 'outcome_at', 'final_department',
  'owner_member_id', 'co_interviewer_member_ids', 'interview_at', 'gmail_thread_id', 'last_outbound_at', 'last_inbound_at',
  'follow_up_count', 'next_follow_up_at', 'unresponsive_at', 'updated_at',
].join(', ')

const LIST_COLUMNS_WITH_TEST = `${LIST_COLUMNS}, is_test`

type ListRow = Omit<RecruitingApplicationListItem,
  'review_count' | 'my_review_state' | 'average_score' | 'recommendation_tally' | 'potential_mark_member_ids' | 'pending_message_state' | 'duplicate_name'>

type ReviewLite = Pick<RecruitingReviewRow, 'application_id' | 'reviewer_member_id' | 'kind' | 'state' | 'scores' | 'recommendation'>

const pictureUrl = (value: unknown) => (typeof value === 'string' && /^https:\/\//.test(value) ? value : null)

export async function loadMemberSummaries(db: RecruitingDbClient, ids: number[]): Promise<Record<number, RecruitingMemberSummary>> {
  const unique = [...new Set(ids)]
  if (!unique.length) return {}
  const { data, error } = await db.from('members_main').select('id, Name, Department, Picture').in('id', unique)
  if (error) fail(error, 'loadMemberSummaries')
  const members: Record<number, RecruitingMemberSummary> = {}
  for (const row of (data ?? []) as { id: number; Name: string | null; Department: string | null; Picture?: string | null }[]) {
    members[row.id] = { id: row.id, name: row.Name?.trim() || 'Member', department: row.Department ?? null, picture_url: pictureUrl(row.Picture) }
  }
  return members
}

/**
 * The viewer's own review, the submitted count and, only once the viewer submitted or skipped, every
 * review with reviewer names and the aggregate. Null when the application does not exist.
 */
export async function loadApplicationReviews(
  db: RecruitingDbClient,
  applicationId: string,
  viewerMemberId: number,
): Promise<RecruitingApplicationReviewsResponse | null> {
  const application = await db.from('recruiting_applications').select('id, outcome').eq('id', applicationId).maybeSingle()
  if (application.error) fail(application.error, 'loadApplicationReviews')
  if (!application.data) return null

  const outcome = ((application.data as { id: string; outcome?: RecruitingOutcome | null }).outcome ?? null) as RecruitingOutcome | null
  const reviewsLocked = outcome !== null

  const { data, error } = await db
    .from('recruiting_reviews')
    .select(REVIEW_COLUMNS)
    .eq('application_id', applicationId)
    .order('submitted_at', { ascending: true })
  if (error) fail(error, 'loadApplicationReviews')
  const rows = (data ?? []) as RecruitingReviewRow[]
  const board = rows.filter((row) => row.kind === 'board')
  const myReview = board.find((row) => row.reviewer_member_id === viewerMemberId) ?? null
  const reviewCount = board.filter((row) => row.state === 'submitted').length
  const base = {
    ok: true as const,
    application_id: applicationId,
    required_reviews: RECRUITING_REQUIRED_REVIEWS,
    review_count: reviewCount,
    outcome,
    reviews_locked: reviewsLocked,
    my_review: myReview,
  }
  // Independence rule (coordination §1.3): nothing about colleagues' reviews leaves the server
  // before the viewer has a review of their own (submitted or skipped), unless scoring is locked
  // because the application already has a final outcome (R14).
  if (!myReview && !reviewsLocked) return { ...base, reviews: null, summary: null }

  const members = await loadMemberSummaries(db, rows.map((row) => row.reviewer_member_id))
  const reviews: RecruitingVisibleReview[] = rows.map((row) => ({
    ...withoutCycle(row),
    reviewer: members[row.reviewer_member_id] ?? null,
  }))
  return { ...base, reviews, summary: summarizeReviews(rows) }
}

function withoutCycle(row: RecruitingReviewRow): Omit<RecruitingReviewRow, 'cycle_id'> {
  const copy: Partial<RecruitingReviewRow> = { ...row }
  delete copy.cycle_id
  return copy as Omit<RecruitingReviewRow, 'cycle_id'>
}

type PendingRow = { application_id: string; state: 'queued' | 'sending' | 'failed'; created_at: string }

/** The viewer's review queue for one cycle plus coverage counts. */
export async function loadReviewQueue(
  db: RecruitingDbClient,
  cycle: RecruitingCycle | null,
  viewerMemberId: number,
): Promise<RecruitingReviewQueueResponse> {
  const empty = { total_active: 0, needing_reviews: 0, missing_reviews: 0, reviewed_by_me: 0, skipped_by_me: 0, in_queue: 0 }
  if (!cycle) return { ok: true, cycle: null, items: [], counts: empty, required_reviews: RECRUITING_REQUIRED_REVIEWS }

  const [applicationsWithTest, reviewResult, marks, pending, details] = await Promise.all([
    db.from('recruiting_applications').select(LIST_COLUMNS_WITH_TEST).eq('cycle_id', cycle.id),
    db.from('recruiting_reviews').select('application_id, reviewer_member_id, kind, state, scores, recommendation').eq('cycle_id', cycle.id),
    db.from('recruiting_potential_marks').select('application_id, member_id').eq('cycle_id', cycle.id),
    db.from('recruiting_messages').select('application_id, state, created_at').eq('cycle_id', cycle.id)
      .eq('direction', 'out').in('state', ['queued', 'sending', 'failed']),
    // Long answers only for active applications; decided ones never enter the queue.
    db.from('recruiting_applications').select('id, motivation_remote, answers, cv_path').eq('cycle_id', cycle.id).is('outcome', null),
  ])
  const applications =
    applicationsWithTest.error?.code === '42703'
      ? await db.from('recruiting_applications').select(LIST_COLUMNS).eq('cycle_id', cycle.id)
      : applicationsWithTest
  for (const result of [applications, reviewResult, marks, pending, details]) if (result.error) fail(result.error, 'loadReviewQueue')

  const allRows = (applications.data ?? []) as unknown as ListRow[]
  const rows = allRows.filter((row) => row.is_test !== true)
  const reviewRows = (reviewResult.data ?? []) as ReviewLite[]
  const reviewsByApp = groupBy(reviewRows.filter((review) => review.kind === 'board'), (review) => review.application_id)
  const marksByApp = groupBy((marks.data ?? []) as { application_id: string; member_id: number }[], (mark) => mark.application_id)
  const pendingByApp = new Map<string, PendingRow>()
  for (const row of (pending.data ?? []) as PendingRow[]) {
    const current = pendingByApp.get(row.application_id)
    if (!current || Date.parse(row.created_at) > Date.parse(current.created_at)) pendingByApp.set(row.application_id, row)
  }
  const detailById = new Map(
    ((details.data ?? []) as { id: string; motivation_remote: string | null; answers: RecruitingLongAnswers | null; cv_path: string | null }[])
      .map((row) => [row.id, row]),
  )
  const duplicateNames = findDuplicateNameIds(rows)

  let reviewedByMe = 0
  let skippedByMe = 0
  let needingReviews = 0
  let missingReviews = 0
  let totalActive = 0
  const listItems = rows.map((row) => {
    const reviews = reviewsByApp.get(row.id) ?? []
    const submitted = reviews.filter((review) => review.state === 'submitted')
    const mine = reviews.find((review) => review.reviewer_member_id === viewerMemberId)
    const visible = Boolean(mine)
    if (mine?.state === 'submitted') reviewedByMe += 1
    if (mine?.state === 'skipped') skippedByMe += 1
    if (row.outcome === null) {
      totalActive += 1
      if (submitted.length < RECRUITING_REQUIRED_REVIEWS) {
        needingReviews += 1
        missingReviews += RECRUITING_REQUIRED_REVIEWS - submitted.length
      }
    }
    const scores = submitted.map((review) => reviewScore(review.scores)).filter((value): value is number => value !== null)
    return {
      ...row,
      department_ratings: normalizeDepartmentRatings(row.department_ratings),
      final_department: normalizeDepartmentName(row.final_department),
      review_count: submitted.length,
      my_review_state: mine?.state ?? null,
      average_score: visible ? mean(scores) : null,
      recommendation_tally: visible ? tallyRecommendations(submitted.map((review) => review.recommendation as RecruitingRecommendation | null)) : null,
      potential_mark_member_ids: (marksByApp.get(row.id) ?? []).map((mark) => mark.member_id),
      pending_message_state: pendingByApp.get(row.id)?.state ?? null,
      duplicate_name: duplicateNames.has(row.id),
    } satisfies RecruitingApplicationListItem
  })

  const items: RecruitingReviewQueueItem[] = buildReviewQueue(listItems).map((item) => {
    const detail = detailById.get(item.id)
    return { ...item, motivation_remote: detail?.motivation_remote ?? null, answers: detail?.answers ?? {}, has_cv: item.cv_status === 'ok' && Boolean(detail?.cv_path) }
  })
  return {
    ok: true,
    cycle,
    items,
    counts: {
      total_active: totalActive,
      needing_reviews: needingReviews,
      missing_reviews: missingReviews,
      reviewed_by_me: reviewedByMe,
      skipped_by_me: skippedByMe,
      in_queue: items.length,
    },
    required_reviews: RECRUITING_REQUIRED_REVIEWS,
  }
}

function groupBy<T>(items: T[], key: (item: T) => string): Map<string, T[]> {
  const map = new Map<string, T[]>()
  for (const item of items) {
    const value = key(item)
    const list = map.get(value)
    if (list) list.push(item)
    else map.set(value, [item])
  }
  return map
}

/** Unexpected errors in screening routes: 503 when recruiting is not set up, else 500. */
export function screeningFailure(error: unknown, what: string): { status: number; error: 'setup_required' | 'server_error'; message: string } {
  if (error instanceof RecruitingSetupError) return { status: 503, error: 'setup_required', message: error.message }
  console.error(`[recruiting] ${what}`, error instanceof Error ? error.message : error)
  return { status: 500, error: 'server_error', message: 'Something went wrong. Try again.' }
}
