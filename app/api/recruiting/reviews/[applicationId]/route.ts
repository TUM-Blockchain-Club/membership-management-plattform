import { isApplicationId, loadApplicationReviews, screeningFailure } from '@/app/dashboard/tabs/recruiting/screening/reviewData'
import type { RecruitingSaveReviewResponse } from '@/app/dashboard/tabs/recruiting/screening/reviewTypes'
import { RECRUITING_LIMITS, RECRUITING_RECOMMENDATIONS, type RecruitingRecommendation } from '@/lib/recruiting/constants'
import { isCompleteRubricScores } from '@/lib/recruiting/rubric'
import { recruitingErrorResponse, requireRecruitingApi, statusForRecruitingError } from '@/lib/server/recruiting/access'
import { submitReview } from '@/lib/server/recruiting/db'

export const dynamic = 'force-dynamic'

type Props = { params: Promise<{ applicationId: string }> }

const NO_STORE = { 'Cache-Control': 'private, no-store' }
const notFound = () => recruitingErrorResponse(404, 'not_found', 'This application does not exist.')

/**
 * GET /api/recruiting/reviews/[applicationId]
 * The viewer's own review and the submitted count. Colleagues' reviews and the aggregate are only
 * included once the viewer submitted or skipped (`reviews: null` and `summary: null` before).
 */
export async function GET(_request: Request, props: Props) {
  const guard = await requireRecruitingApi('access')
  if (!guard.ok) return guard.response
  const { applicationId } = await props.params
  if (!isApplicationId(applicationId)) return notFound()
  try {
    const body = await loadApplicationReviews(guard.access.db, applicationId, guard.access.member.id)
    return body ? Response.json(body, { headers: NO_STORE }) : notFound()
  } catch (error) {
    const failure = screeningFailure(error, 'load reviews')
    return recruitingErrorResponse(failure.status, failure.error, failure.message)
  }
}

type ParsedReview =
  | { ok: true; state: 'submitted'; scores: Record<string, number>; recommendation: RecruitingRecommendation; comment: string | null }
  | { ok: true; state: 'skipped' }
  | { ok: false; field?: string; message: string }

function parseReview(body: unknown): ParsedReview {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { ok: false, message: 'Send a JSON object.' }
  const { state, scores, recommendation, comment } = body as Record<string, unknown>
  if (state === 'skipped') return { ok: true, state }
  if (state !== 'submitted') return { ok: false, field: 'state', message: 'State must be "submitted" or "skipped".' }
  if (!isCompleteRubricScores(scores)) return { ok: false, field: 'scores', message: 'Score every criterion from 1 to 4.' }
  if (typeof recommendation !== 'string' || !(RECRUITING_RECOMMENDATIONS as readonly string[]).includes(recommendation)) {
    return { ok: false, field: 'recommendation', message: 'Choose an overall recommendation.' }
  }
  if (comment !== undefined && comment !== null && typeof comment !== 'string') {
    return { ok: false, field: 'comment', message: 'The comment must be text.' }
  }
  const trimmed = typeof comment === 'string' ? comment.trim() : ''
  if (trimmed.length > RECRUITING_LIMITS.reviewCommentMaxLength) {
    return { ok: false, field: 'comment', message: `Keep the comment under ${RECRUITING_LIMITS.reviewCommentMaxLength} characters.` }
  }
  return { ok: true, state, scores, recommendation: recommendation as RecruitingRecommendation, comment: trimmed || null }
}

const RPC_MESSAGES: Record<string, string> = {
  forbidden: 'You do not have permission to do this in recruiting.',
  not_found: 'This application does not exist.',
  invalid_payload: 'The review is incomplete.',
  reviews_closed: 'Reviews are closed once an application is decided or withdrawn.',
}

/**
 * PUT /api/recruiting/reviews/[applicationId]
 * `{ state: 'submitted', scores, recommendation, comment? }` or `{ state: 'skipped' }` ("Skip and show
 * reviews"). Upserts the viewer's review and returns it with every review now visible.
 */
export async function PUT(request: Request, props: Props) {
  const guard = await requireRecruitingApi('access')
  if (!guard.ok) return guard.response
  const { access } = guard
  const { applicationId } = await props.params
  if (!isApplicationId(applicationId)) return notFound()

  let body: unknown
  try {
    body = await request.json()
  } catch {
    body = null
  }
  const parsed = parseReview(body)
  if (!parsed.ok) return recruitingErrorResponse(400, 'invalid_payload', parsed.message, parsed.field)

  try {
    const { data: appRow, error: appError } = await access.db
      .from('recruiting_applications')
      .select('id, outcome')
      .eq('id', applicationId)
      .maybeSingle()
    if (appError) {
      const failure = screeningFailure(appError, 'check application status')
      return recruitingErrorResponse(failure.status, failure.error, failure.message)
    }
    if (!appRow) return notFound()
    if ((appRow as { outcome?: string | null }).outcome !== null && (appRow as { outcome?: string | null }).outcome !== undefined) {
      return recruitingErrorResponse(409, 'reviews_closed', RPC_MESSAGES.reviews_closed)
    }
    const result = await submitReview(
      parsed.state === 'submitted'
        ? { actorMemberId: access.member.id, applicationId, state: 'submitted', scores: parsed.scores, recommendation: parsed.recommendation, comment: parsed.comment }
        : { actorMemberId: access.member.id, applicationId, state: 'skipped' },
    )
    if (!result.ok) {
      const errorCode = result.error as string
      const status = errorCode === 'reviews_closed' ? 409 : statusForRecruitingError(errorCode)
      return recruitingErrorResponse(status, result.error, RPC_MESSAGES[errorCode] ?? 'The review could not be saved.', result.field)
    }
    const reviews = await loadApplicationReviews(access.db, applicationId, access.member.id)
    if (!reviews) return notFound()
    const response: RecruitingSaveReviewResponse = { ...reviews, review: result.review }
    return Response.json(response, { headers: NO_STORE })
  } catch (error) {
    if (error instanceof Error && error.message.includes('reviews_closed')) {
      return recruitingErrorResponse(409, 'reviews_closed', RPC_MESSAGES.reviews_closed)
    }
    const failure = screeningFailure(error, 'save review')
    return recruitingErrorResponse(failure.status, failure.error, failure.message)
  }
}
