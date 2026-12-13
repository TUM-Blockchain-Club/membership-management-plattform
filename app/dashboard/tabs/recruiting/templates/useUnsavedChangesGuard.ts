'use client'

import { useCallback, useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'

/**
 * Warns before unsaved edits are lost: the browser prompt on reload/close, and a confirmation for
 * in-app links (the sidebar uses <Link>, which the App Router cannot block). Link clicks are caught
 * in the capture phase before Next.js handles them; the caller renders the confirmation from
 * `pendingHref`. Browser back/forward is not intercepted.
 */
export function useUnsavedChangesGuard(dirty: boolean) {
  const router = useRouter()
  const [pendingHref, setPendingHref] = useState<string | null>(null)

  useEffect(() => {
    if (!dirty) return
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = ''
    }
    const onClick = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
      const anchor = event.target instanceof Element ? event.target.closest('a[href]') : null
      if (!(anchor instanceof HTMLAnchorElement)) return
      if ((anchor.target && anchor.target !== '_self') || anchor.hasAttribute('download')) return
      const url = new URL(anchor.href, window.location.href)
      if (url.origin !== window.location.origin) return
      if (url.pathname === window.location.pathname && url.search === window.location.search) return
      event.preventDefault()
      event.stopPropagation()
      setPendingHref(`${url.pathname}${url.search}${url.hash}`)
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    document.addEventListener('click', onClick, true)
    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload)
      document.removeEventListener('click', onClick, true)
    }
  }, [dirty])

  const cancelNavigation = useCallback(() => setPendingHref(null), [])
  const confirmNavigation = useCallback(() => {
    if (pendingHref) router.push(pendingHref)
    setPendingHref(null)
  }, [pendingHref, router])

  return { pendingHref, cancelNavigation, confirmNavigation }
}
