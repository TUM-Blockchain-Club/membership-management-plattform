import { RECRUITING_LIMITS } from '@/lib/recruiting/constants'

/** Same rule as `recruiting_set_booking_url`: https, a host with a dot, no spaces, ≤ 500 characters. */
const BOOKING_URL_PATTERN = /^https:\/\/[^\s/]+\.\S+$/

export function isValidBookingUrl(value: string): boolean {
  const url = value.trim()
  return BOOKING_URL_PATTERN.test(url) && url.length <= RECRUITING_LIMITS.bookingUrlMaxLength
}

/** Adds https:// to a pasted bare link (`calendly.com/x`) so members do not have to. */
export function normalizeBookingUrl(value: string): string {
  const url = value.trim()
  if (!url) return ''
  if (/^https:\/\//i.test(url)) return url
  if (/^http:\/\//i.test(url)) return url
  return /^[^\s/:]+\.[^\s]+$/.test(url) ? `https://${url}` : url
}
