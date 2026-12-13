import { isValidBookingUrl } from '@/app/dashboard/tabs/recruiting/booking-link/bookingUrl'
import { requireRecruitingApi, recruitingErrorResponse } from '@/lib/server/recruiting/access'
import { setBookingUrl } from '@/lib/server/recruiting/db'
import { handleRecruitingRoute, jsonOk, readJson, rpcErrorResponse } from '@/lib/server/recruiting/queries'

/** PUT /api/recruiting/booking-link `{ url: string | null }` — sets the viewer's own interview booking link. */
export async function PUT(request: Request) {
  return handleRecruitingRoute(async () => {
    const guard = await requireRecruitingApi('access')
    if (!guard.ok) return guard.response
    const payload = await readJson(request) as { url?: unknown } | undefined
    if (!payload || typeof payload !== 'object' || !('url' in payload) || (payload.url !== null && typeof payload.url !== 'string')) {
      return recruitingErrorResponse(400, 'invalid_payload', 'Send { url } with an https:// link or null.', 'url')
    }
    const url = typeof payload.url === 'string' ? payload.url.trim() : ''
    if (url && !isValidBookingUrl(url)) {
      return recruitingErrorResponse(400, 'invalid_payload', 'Enter a full https:// link, for example https://calendly.com/your-name.', 'url')
    }
    const result = await setBookingUrl(guard.access.member.id, url || null)
    if (!result.ok) return rpcErrorResponse(result)
    return jsonOk({ booking_url: result.booking_url })
  })
}
