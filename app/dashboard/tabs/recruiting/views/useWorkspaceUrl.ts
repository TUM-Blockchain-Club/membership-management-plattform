'use client'

import { useCallback } from 'react'
import { usePathname, useSearchParams } from 'next/navigation'

/**
 * Updates the query string without a server round trip. Next.js syncs `window.history`
 * pushState/replaceState with `useSearchParams`, so view changes stay client-side.
 */
export function useWorkspaceUrl() {
  const searchParams = useSearchParams()
  const pathname = usePathname()
  const update = useCallback((changes: Record<string, string | null>, mode: 'push' | 'replace' = 'replace') => {
    const params = new URLSearchParams(window.location.search)
    for (const [key, value] of Object.entries(changes)) {
      if (value === null || value === '') params.delete(key)
      else params.set(key, value)
    }
    const query = params.toString()
    const url = `${pathname}${query ? `?${query}` : ''}`
    if (mode === 'push') window.history.pushState(null, '', url)
    else window.history.replaceState(null, '', url)
  }, [pathname])
  return { searchParams, update }
}
