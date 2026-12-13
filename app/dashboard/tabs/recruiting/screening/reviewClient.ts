// Browser helpers for the screening endpoints.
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
