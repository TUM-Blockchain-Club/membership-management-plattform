// Browser helpers for the screening endpoints.
import { RECRUITING_RECOMMENDATIONS, type RecruitingRecommendation } from '@/lib/recruiting/constants'
import type { RecruitingApiError } from '@/lib/recruiting/types'
import type {
  RecruitingApplicationReviewsResponse,
  RecruitingReviewQueueResponse,
  RecruitingSaveReviewRequest,
  RecruitingSaveReviewResponse,
} from './reviewTypes'

export class RecruitingRequestError extends Error {
  constructor(message: string, public status: number, public code?: string, public field?: string) {
    super(message)
  }
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { cache: 'no-store', ...init, headers: { Accept: 'application/json', ...init?.headers } })
  const body = (await response.json().catch(() => null)) as (T & { ok?: boolean }) | RecruitingApiError | null
  if (!response.ok || !body || body.ok === false) {
    const error = body as RecruitingApiError | null
    throw new RecruitingRequestError(error?.message ?? 'Something went wrong. Try again.', response.status, error?.error, error?.field)
  }
  return body as T
}

export const reviewsUrl = (applicationId: string) => `/api/recruiting/reviews/${encodeURIComponent(applicationId)}`
export const reviewQueueUrl = (cycleId: string | null) =>
  `/api/recruiting/review-queue${cycleId ? `?cycle=${encodeURIComponent(cycleId)}` : ''}`

export const fetchApplicationReviews = (url: string) => request<RecruitingApplicationReviewsResponse>(url)
export const fetchReviewQueue = (url: string) => request<RecruitingReviewQueueResponse>(url)

export const saveReview = (applicationId: string, payload: RecruitingSaveReviewRequest) =>
  request<RecruitingSaveReviewResponse>(reviewsUrl(applicationId), {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })

export type ReviewDraft = {
  scores: Record<string, number>
  recommendation: RecruitingRecommendation | null
  comment: string
  updatedAt: string
}

export function reviewDraftKey(cycleId: string, applicationId: string, viewerMemberId: number): string {
  return `recruiting:review-draft:v1:${cycleId}:${applicationId}:${viewerMemberId}`
}

function getStorage(): Storage | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null
    return window.localStorage
  } catch {
    return null
  }
}

export function loadReviewDraft(
  cycleId: string | null | undefined,
  applicationId: string | null | undefined,
  viewerMemberId: number | null | undefined,
): ReviewDraft | null {
  if (!cycleId || !applicationId || viewerMemberId == null) return null
  try {
    const storage = getStorage()
    if (!storage) return null
    const raw = storage.getItem(reviewDraftKey(cycleId, applicationId, viewerMemberId))
    if (!raw) return null
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    const candidate = parsed as Record<string, unknown>
    const rawScores = candidate.scores
    if (!rawScores || typeof rawScores !== 'object' || Array.isArray(rawScores)) return null
    const scores: Record<string, number> = {}
    for (const [k, v] of Object.entries(rawScores as Record<string, unknown>)) {
      if (typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 4) {
        scores[k] = v
      }
    }
    const rawRec = candidate.recommendation
    const recommendation =
      rawRec === null || rawRec === undefined
        ? null
        : typeof rawRec === 'string' && (RECRUITING_RECOMMENDATIONS as readonly string[]).includes(rawRec)
          ? (rawRec as RecruitingRecommendation)
          : null
    const comment = typeof candidate.comment === 'string' ? candidate.comment : ''
    const updatedAt = typeof candidate.updatedAt === 'string' ? candidate.updatedAt : new Date().toISOString()
    return { scores, recommendation, comment, updatedAt }
  } catch {
    return null
  }
}

export function saveReviewDraft(
  cycleId: string | null | undefined,
  applicationId: string | null | undefined,
  viewerMemberId: number | null | undefined,
  draft: Omit<ReviewDraft, 'updatedAt'> & { updatedAt?: string },
): boolean {
  if (!cycleId || !applicationId || viewerMemberId == null) return false
  try {
    const storage = getStorage()
    if (!storage) return false
    const payload: ReviewDraft = {
      scores: { ...draft.scores },
      recommendation: draft.recommendation,
      comment: draft.comment,
      updatedAt: draft.updatedAt ?? new Date().toISOString(),
    }
    storage.setItem(reviewDraftKey(cycleId, applicationId, viewerMemberId), JSON.stringify(payload))
    return true
  } catch {
    return false
  }
}

export function clearReviewDraft(
  cycleId: string | null | undefined,
  applicationId: string | null | undefined,
  viewerMemberId: number | null | undefined,
): void {
  if (!cycleId || !applicationId || viewerMemberId == null) return
  try {
    const storage = getStorage()
    if (!storage) return
    storage.removeItem(reviewDraftKey(cycleId, applicationId, viewerMemberId))
  } catch {
    // Ignore storage errors when clearing a draft.
  }
}

/** True when a keyboard event comes from a text field (shortcuts must not fire there). */
export function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  if (target.isContentEditable) return true
  const tag = target.tagName
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true
  if (tag !== 'INPUT') return false
  const type = (target as HTMLInputElement).type
  return !['button', 'checkbox', 'radio', 'submit', 'reset'].includes(type)
}
