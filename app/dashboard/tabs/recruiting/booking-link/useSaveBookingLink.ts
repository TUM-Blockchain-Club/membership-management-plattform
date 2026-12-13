'use client'

import { use, useState } from 'react'
import { DashboardContext } from '@/app/dashboard/DashboardContext'
import { isValidBookingUrl, normalizeBookingUrl } from './bookingUrl'

/** Saves the member's booking link through the recruiting API and updates the dashboard state. */
export function useSaveBookingLink() {
  const dashboard = use(DashboardContext)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function save(input: string, options: { allowEmpty?: boolean } = {}): Promise<boolean> {
    const url = normalizeBookingUrl(input)
    if (!url && !options.allowEmpty) {
      setError('Enter your booking link.')
      return false
    }
    if (url && !isValidBookingUrl(url)) {
      setError('Enter a full https:// link, for example https://calendly.com/your-name.')
      return false
    }
    setSaving(true)
    setError(null)
    try {
      const response = await fetch('/api/recruiting/booking-link', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: url || null }),
      })
      const payload = await response.json().catch(() => null)
      if (!response.ok || !payload?.ok) {
        setError(payload?.message ?? 'The link could not be saved. Try again.')
        return false
      }
      dashboard?.setRecruitingBookingUrl(payload.booking_url ?? null)
      return true
    } catch {
      setError('The link could not be saved. Check your connection and try again.')
      return false
    } finally {
      setSaving(false)
    }
  }

  return { bookingUrl: dashboard?.recruitingBookingUrl ?? null, save, saving, error, setError }
}
