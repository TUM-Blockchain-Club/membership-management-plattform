'use client'

import { Badge } from '@/components/ui/badge'
import {
Card,
CardContent
} from '@/components/ui/card'
import type { LinkAnalyticsSummary } from '@/lib/server/linkAnalytics'
import { cn } from '@/lib/utils'
import { formatMunichDateTime,isTargetMismatch } from './linkAnalyticsUtils'


export function LinkStatusBadge({ link }: { link: LinkAnalyticsSummary }) {
  if (isTargetMismatch(link)) {
    return <Badge variant="destructive">Needs promotion</Badge>
  }

  if (link.definition.redirect_source === 'hardcoded') {
    return <Badge className="bg-blue-600 text-white hover:bg-blue-600">Hardlink</Badge>
  }

  return <Badge className="bg-emerald-600 text-white hover:bg-emerald-600">Softlink</Badge>
}

export function StatTile({
  label,
  value,
  detail,
}: {
  label: string
  value: string | number
  detail?: string
}) {
  return (
    <Card className="border-white/10 bg-white/[0.03] py-0">
      <CardContent className="px-4 py-4">
        <p className="text-xs font-medium uppercase tracking-[0.18em] text-white/40">{label}</p>
        <p className="mt-2 text-2xl font-semibold text-white">{value}</p>
        {detail && <p className="mt-1 text-xs text-white/45">{detail}</p>}
      </CardContent>
    </Card>
  )
}

export function AnalyticsHeader({
  title,
  description,
  generatedAt,
}: {
  title: string
  description: string
  generatedAt: string
}) {
  return (
    <section className="flex flex-col gap-5">
      <div className="flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
        <div>
          <h2 className="text-3xl font-semibold tracking-tight text-white">{title}</h2>
          <p className="mt-2 max-w-2xl text-sm leading-6 text-white/55">{description}</p>
        </div>
        <p className="text-xs text-white/35">
          Updated {formatMunichDateTime(generatedAt)} Munich time
        </p>
      </div>
    </section>
  )
}

export function BarList({
  buckets,
  maxValue,
  compact = false,
}: {
  buckets: Array<{ key: string; label: string; count: number }>
  maxValue?: number
  compact?: boolean
}) {
  const computedMax = maxValue ?? Math.max(1, ...buckets.map((bucket) => bucket.count))

  return (
    <div className={cn('flex flex-col', compact ? 'gap-2' : 'gap-3')}>
      {buckets.map((bucket) => (
        <div key={bucket.key} className="grid grid-cols-[4.5rem_1fr_3rem] items-center gap-3">
          <p className="truncate text-xs font-medium text-white/55">{bucket.label}</p>
          <div className="h-2 overflow-hidden rounded-full bg-white/10">
            <div
              className="h-full rounded-full bg-white"
              style={{ width: `${computedMax ? (bucket.count / computedMax) * 100 : 0}%` }}
            />
          </div>
          <p className="text-right font-mono text-xs text-white/70">{bucket.count}</p>
        </div>
      ))}
    </div>
  )
}

export function HourHeatmap({ buckets }: { buckets: LinkAnalyticsSummary['hourlyBuckets'] }) {
  const max = Math.max(1, ...buckets.map((bucket) => bucket.count))

  return (
    <div className="grid grid-cols-6 gap-2 sm:grid-cols-8 lg:grid-cols-12">
      {buckets.map((bucket) => (
        <div
          key={bucket.key}
          className="rounded-lg border border-white/10 bg-white/[0.03] px-2 py-2 text-center"
        >
          <p className="font-mono text-xs text-white/60">{bucket.label.slice(0, 2)}</p>
          <div className="mt-2 h-10 rounded bg-white/10">
            <div
              className="mt-auto rounded bg-white"
              style={{
                height: `${Math.max(8, (bucket.count / max) * 100)}%`,
              }}
            />
          </div>
          <p className="mt-1 font-mono text-xs text-white/70">{bucket.count}</p>
        </div>
      ))}
    </div>
  )
}
