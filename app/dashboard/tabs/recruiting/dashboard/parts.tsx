'use client'

// Small building blocks shared by the dashboard sections: the section card, stat tiles, member
// avatars, the thin/tall segmented bars and the chart palette (dataviz skill, dark mode on the
// card surface #1c1c1c; validated with the skill's palette validator).
import type { ReactNode } from 'react'
import { Avatar, AvatarFallback, AvatarLazyImage } from '@/components/ui/avatar'
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import { formatInteger, formatPercent } from './format'

/** Chart colours. Series 1/2 are the dark categorical slots; the ramp is the ordinal blue ramp. */
export const VIZ = {
  series1: '#338ced',
  series2: '#e76624',
  /** De-emphasis gray for "context" marks (exits, skipped, unknown). */
  muted: '#6b6b6b',
  track: 'rgba(255, 255, 255, 0.06)',
  grid: '#303030',
  axis: '#474747',
  ramp: ['#1757ac', '#338ced', '#84b9f3'] as const,
  critical: '#dc3c3d',
  serious: '#f18a59',
  warning: '#fbb315',
  good: '#0aac23',
} as const

export function DashboardCard({
  title,
  description,
  action,
  children,
  className,
  id,
}: {
  title: string
  description?: ReactNode
  action?: ReactNode
  children: ReactNode
  className?: string
  id?: string
}) {
  const headingId = id ? `${id}-title` : undefined
  return (
    <Card className={cn('min-w-0', className)} aria-labelledby={headingId} role="region">
      <CardHeader>
        <CardTitle id={headingId} className="font-semibold">{title}</CardTitle>
        {description && <CardDescription>{description}</CardDescription>}
        {action && <CardAction>{action}</CardAction>}
      </CardHeader>
      <CardContent className="min-w-0">{children}</CardContent>
    </Card>
  )
}

export function StatTile({ label, value, detail, testId }: { label: string; value: ReactNode; detail?: ReactNode; testId?: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-1 rounded-xl bg-card px-4 py-3 ring-1 ring-foreground/10" data-testid={testId}>
      <span className="truncate text-xs font-medium text-muted-foreground">{label}</span>
      <span className="truncate text-2xl leading-tight font-semibold text-foreground">{value}</span>
      {detail && <span className="text-xs text-muted-foreground">{detail}</span>}
    </div>
  )
}

const initials = (name: string) =>
  name.split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]?.toUpperCase()).join('') || '?'

export function MemberAvatar({ name, pictureUrl, className }: { name: string; pictureUrl: string | null; className?: string }) {
  return (
    <Avatar size="sm" aria-hidden className={className}>
      <AvatarLazyImage src={pictureUrl} displaySize={24} />
      <AvatarFallback className="text-[0.625rem]">{initials(name)}</AvatarFallback>
    </Avatar>
  )
}

export type Segment = { key: string; label: string; value: number; color: string; textColor?: string }

/** One part of a segmented bar, with a tooltip on hover and keyboard focus. */
function SegmentPart({ segment, total, tall }: { segment: Segment; total: number; tall: boolean }) {
  const share = total > 0 ? segment.value / total : 0
  const text = `${segment.label}: ${formatInteger(segment.value)} (${formatPercent(share)})`
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          tabIndex={0}
          aria-label={text}
          className={cn(
            'flex min-w-0 items-center outline-none focus-visible:ring-2 focus-visible:ring-ring',
            tall ? 'rounded-[4px] px-2 text-xs font-semibold' : 'rounded-full',
          )}
          style={{ flexGrow: segment.value, flexBasis: 0, backgroundColor: segment.color, color: segment.textColor ?? '#ffffff' }}
        >
          {/* Only print the share where it fits; the legend, tooltip and figures carry it otherwise. */}
          {tall && share >= 0.12 && <span className="truncate">{formatPercent(share)}</span>}
        </span>
      </TooltipTrigger>
      <TooltipContent side="top">{text}</TooltipContent>
    </Tooltip>
  )
}

/** Thin (8px, no text) or tall (28px, shares printed) segmented bar; zero parts draw nothing. */
export function SegmentedBar({ segments, tall = false, label }: { segments: Segment[]; tall?: boolean; label: string }) {
  const total = segments.reduce((sum, segment) => sum + segment.value, 0)
  if (total === 0) return <div className={cn('rounded-full', tall ? 'h-7' : 'h-2')} style={{ backgroundColor: VIZ.track }} aria-label={`${label}: none`} role="img" />
  return (
    <div role="group" aria-label={label} className={cn('flex w-full gap-[2px]', tall ? 'h-7' : 'h-2')}>
      {segments.filter((segment) => segment.value > 0).map((segment) => (
        <SegmentPart key={segment.key} segment={segment} total={total} tall={tall} />
      ))}
    </div>
  )
}

export function Legend({ items, className }: { items: { label: string; color: string }[]; className?: string }) {
  return (
    <ul className={cn('flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground', className)}>
      {items.map((item) => (
        <li key={item.label} className="flex items-center gap-1.5">
          <span aria-hidden className="size-2.5 rounded-[3px]" style={{ backgroundColor: item.color }} />
          {item.label}
        </li>
      ))}
    </ul>
  )
}

/** A horizontal bar on a track, 0–max; the 4px rounded end is the data end. */
export function MeterBar({ value, max, color = VIZ.series1, className }: { value: number; max: number; color?: string; className?: string }) {
  const width = max > 0 ? Math.max(0, Math.min(1, value / max)) * 100 : 0
  return (
    <div aria-hidden className={cn('h-2 w-full overflow-hidden rounded-[4px]', className)} style={{ backgroundColor: VIZ.track }}>
      {width > 0 && <div className="h-full rounded-r-[4px]" style={{ width: `${width}%`, backgroundColor: color }} />}
    </div>
  )
}
