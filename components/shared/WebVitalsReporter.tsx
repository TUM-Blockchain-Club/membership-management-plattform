'use client'

import { useReportWebVitals } from 'next/web-vitals'

type PlausibleFn = ((event: string, options?: { props?: Record<string, string> }) => void) & { q?: unknown[] }

declare global {
  interface Window {
    plausible?: PlausibleFn
  }
}

// Core Web Vitals only; FCP and TTFB are diagnostics, not user outcomes.
const REPORTED_METRICS = new Set(['LCP', 'CLS', 'INP'])

/** `/coffee-chats/admin/rounds/42` → `/coffee-chats/admin/rounds/:id`, so routes group without identifiers. */
function routeTemplate(pathname: string) {
  if (pathname.startsWith('/link-analytics/')) return '/link-analytics/:year/:slug'
  return pathname
    .split('/')
    .map((segment) => (/^\d+$|^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(segment) ? ':id' : segment))
    .join('/')
}

/**
 * Real-user Core Web Vitals, sent to the existing self-hosted Plausible as a
 * `Web Vitals` custom event. Props are the metric, Google's rating bucket
 * (good / needs-improvement / poor) and the route template: no user data,
 * query strings or identifiers. In Plausible, add the `Web Vitals` goal and
 * break it down by props to see the share of good visits per route.
 */
export function WebVitalsReporter() {
  useReportWebVitals((metric) => {
    if (process.env.NEXT_PUBLIC_LOG_WEB_VITALS === 'true') {
      console.info('[web-vitals]', {
        name: metric.name,
        value: metric.value,
        rating: metric.rating,
        id: metric.id,
        navigationType: metric.navigationType,
      })
    }

    if (!REPORTED_METRICS.has(metric.name)) return

    // Queue until the deferred Plausible script has loaded (its documented snippet).
    window.plausible ??= Object.assign(
      (...args: unknown[]) => {
        ;(window.plausible!.q ??= []).push(args)
      },
      { q: [] as unknown[] },
    ) as PlausibleFn
    window.plausible('Web Vitals', {
      props: { metric: metric.name, rating: metric.rating, route: routeTemplate(window.location.pathname) },
    })
  })

  return null
}
