'use client'

// Client helpers for pipeline actions: the fetch wrapper with conflict handling, toasts that
// explain what happened to the email, and the action-bar context (viewer, automation, interviewers).
import useSWR, { mutate } from 'swr'
import { toast } from 'sonner'
import type { RecruitingAction } from '@/lib/recruiting/pipeline'
import type { RecruitingActionResponse } from '@/lib/recruiting/types'
import { actionSuccessText, CONFLICT_MESSAGE, type RecruitingActionPayload } from './actionModel'
import type { RecruitingActionContextResponse, RecruitingActionPreviewResponse, RecruitingBulkResponse } from './actionTypes'

export type RecruitingActionFailure = { ok: false; status: number; error: string; message: string; field?: string }
export type RecruitingActionResult = { ok: true; response: RecruitingActionResponse } | RecruitingActionFailure

const actionsUrl = (applicationId: string) => `/api/recruiting/applications/${encodeURIComponent(applicationId)}/actions`

async function postJson<T>(url: string, body: unknown): Promise<{ ok: true; body: T } | RecruitingActionFailure> {
  try {
    const response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    const payload = await response.json().catch(() => null)
    if (!response.ok || !payload?.ok) {
      return {
        ok: false,
        status: response.status,
        error: payload?.error ?? 'server_error',
        message: payload?.message ?? 'Something went wrong. Try again.',
        ...(payload?.field ? { field: payload.field } : {}),
      }
    }
    return { ok: true, body: payload as T }
  } catch {
    return { ok: false, status: 0, error: 'network', message: 'Network error. Nothing was changed; try again.' }
  }
}

/** Runs one pipeline action. Never throws. */
export async function runRecruitingAction(
  applicationId: string,
  action: RecruitingAction,
  payload: RecruitingActionPayload | undefined,
  expectedUpdatedAt: string,
): Promise<RecruitingActionResult> {
  const result = await postJson<RecruitingActionResponse>(actionsUrl(applicationId), { action, payload: payload ?? {}, expected_updated_at: expectedUpdatedAt })
  if (result.ok) {
    const encodedId = encodeURIComponent(applicationId)
    void mutate(`/api/recruiting/applications/${encodedId}/messages`)
    void mutate(`/api/recruiting/reviews/${encodedId}`)
    return { ok: true, response: result.body }
  }
  return result
}

export async function fetchActionPreview(applicationId: string, action: RecruitingAction) {
  const result = await postJson<RecruitingActionPreviewResponse>(`${actionsUrl(applicationId)}/preview`, { action })
  if (!result.ok) throw new Error(result.message)
  return result.body
}

export async function runBulkAction(body: {
  action: 'reject' | 'mark_potential'
  items: { id: string; expected_updated_at: string }[]
  payload?: RecruitingActionPayload
}) {
  return postJson<RecruitingBulkResponse>('/api/recruiting/applications/bulk', body)
}

/**
 * Toasts for a finished action. On a conflict (or any state change by someone else) it calls
 * `onChanged` so the caller refetches. Returns whether the action succeeded.
 */
export function reportActionResult(action: RecruitingAction, name: string, result: RecruitingActionResult, onChanged: () => void): boolean {
  if (!result.ok) {
    if (result.error === 'conflict' || result.error === 'invalid_transition' || result.error === 'not_found') {
      toast.error(result.error === 'conflict' ? CONFLICT_MESSAGE : result.message)
      onChanged()
    } else {
      toast.error(result.message)
    }
    return false
  }
  const message = result.response.message
  const done = actionSuccessText(action, name)
  if (!message || message.state === 'sent') toast.success(done)
  else if (message.state === 'queued') {
    const description = message.error === 'not_configured'
      ? 'Email delivery is disabled in this environment; the email waits in the queue.'
      : message.error === 'preview_recipient_mismatch'
        ? 'Preview delivery is restricted to the configured test recipient; this email was not sent.'
        : 'Sending failed for now and will retry automatically.'
    toast.message(done.replace(/ sent to /, ' queued for '), { description })
  } else {
    const description = message.error === 'preview_recipient_mismatch'
      ? 'Preview delivery is restricted to the configured test recipient.'
      : 'Check the Email tab; you can retry from there.'
    toast.error(`${done.replace(/\.$/, '')}, but the email could not be sent.`, { description })
  }
  onChanged()
  return true
}

export const actionContextKey = (applicationId: string) => actionsUrl(applicationId)

async function contextFetcher(url: string): Promise<RecruitingActionContextResponse> {
  const response = await fetch(url, { cache: 'no-store' })
  const body = await response.json().catch(() => null)
  if (!response.ok || !body?.ok) throw new Error(body?.message ?? 'Could not load the actions.')
  return body as RecruitingActionContextResponse
}

/** Viewer capabilities, booking link, automation switch and co-interviewer choices for one application. */
export function useActionContext(applicationId: string | null) {
  return useSWR(applicationId ? actionContextKey(applicationId) : null, contextFetcher, { revalidateOnFocus: true, dedupingInterval: 5000 })
}
