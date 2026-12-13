import { NextResponse } from 'next/server'
import { parseBulkRequest } from '@/app/dashboard/tabs/recruiting/actions/actionModel'
import { markPotential, runAction, serverFailure } from '@/app/dashboard/tabs/recruiting/actions/actionServer'
import type { RecruitingBulkItemResult, RecruitingBulkResponse } from '@/app/dashboard/tabs/recruiting/actions/actionTypes'
import { recruitingErrorResponse, requireRecruitingApi } from '@/lib/server/recruiting/access'
import type { RecruitingApiError } from '@/lib/recruiting/types'

export const dynamic = 'force-dynamic'

/**
 * POST /api/recruiting/applications/bulk
 * `{ action: 'reject' | 'mark_potential', items: { id, expected_updated_at }[], payload? }` (≤ 100
 * items). Each item runs on its own (no shared transaction); rejections send their email one by
 * one. Returns a result per item in request order.
 */
export async function POST(request: Request) {
  const guard = await requireRecruitingApi('access')
  if (!guard.ok) return guard.response
  const body = await request.json().catch(() => null)
  const parsed = parseBulkRequest(body)
  if (!parsed.ok) return recruitingErrorResponse(400, 'invalid_payload', parsed.message, parsed.field)

  const results: RecruitingBulkItemResult[] = []
  for (const item of parsed.items) {
    try {
      if (parsed.action === 'mark_potential') {
        const result = await markPotential(guard.access, item.id)
        results.push(result.ok ? { id: item.id, ok: true, changed: result.changed } : { id: item.id, ok: false, error: result.error, message: result.message })
      } else {
        const result = await runAction(guard.access, item.id, 'reject', parsed.payload, item.expectedUpdatedAt)
        results.push(result.ok
          ? { id: item.id, ok: true, email: result.response.message as RecruitingBulkItemResult['email'] }
          : { id: item.id, ok: false, error: result.error, message: result.message })
      }
    } catch (error) {
      const failure = serverFailure(error, `bulk ${parsed.action}`)
      if (failure.error === 'setup_required') {
        return recruitingErrorResponse(503, failure.error as RecruitingApiError['error'], failure.message)
      }
      results.push({ id: item.id, ok: false, error: failure.error, message: failure.message })
    }
  }
  const succeeded = results.filter((result) => result.ok).length
  const response: RecruitingBulkResponse = { ok: true, action: parsed.action, results, succeeded, failed: results.length - succeeded }
  return NextResponse.json(response, { headers: { 'Cache-Control': 'private, no-store' } })
}
