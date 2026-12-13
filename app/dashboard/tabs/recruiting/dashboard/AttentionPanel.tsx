'use client'

// "Needs attention": the first thing a board member sees. One block per group that has items
// (worst first), each item linking to the application's side panel and each group to a filtered
// table view; empty groups collapse into one "all clear" line.
import { useState } from 'react'
import Link from 'next/link'
import {
  AlertTriangleIcon,
  ArrowRightIcon,
  CalendarClockIcon,
  CheckCircle2Icon,
  ClipboardListIcon,
  ClockIcon,
  MailXIcon,
  SirenIcon,
  UserXIcon,
  type LucideIcon,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { RECRUITING_UNRESPONSIVE_HINT } from '@/lib/recruiting/indicators'
import { cn } from '@/lib/utils'
import { formatInteger, plural } from './format'
import { applicationHref, attentionGroupHref, type AttentionGroup, type AttentionGroupKey } from './metrics'
import { VIZ } from './parts'

const PREVIEW = 5

const GROUPS: Record<AttentionGroupKey, { title: string; description: string; icon: LucideIcon; color: string; days: (days: number) => string }> = {
  waiting_red: {
    title: 'Waiting on us 7+ days',
    description: 'We owe these applicants the next step.',
    icon: SirenIcon, color: VIZ.critical, days: (d) => `waiting ${d} days`,
  },
  waiting_amber: {
    title: 'Waiting on us 3–6 days',
    description: 'These turn red at 7 days.',
    icon: ClockIcon, color: VIZ.warning, days: (d) => `waiting ${d} days`,
  },
  few_reviews: {
    title: 'Fewer than 2 reviews',
    description: 'Open applications, oldest first.',
    icon: ClipboardListIcon, color: VIZ.series1, days: (d) => `applied ${d} days ago`,
  },
  unresponsive: {
    title: 'Unresponsive applicants',
    description: RECRUITING_UNRESPONSIVE_HINT,
    icon: UserXIcon, color: VIZ.serious, days: (d) => `waiting on them ${d} days`,
  },
  failed_emails: {
    title: 'Emails failed',
    description: 'Sending gave up. Retry from the email history in the side panel.',
    icon: MailXIcon, color: VIZ.critical, days: (d) => `failed ${d} days ago`,
  },
  knockouts: {
    title: 'Knockout warnings, not decided',
    description: 'Usually means rejection; nothing happens automatically.',
    icon: AlertTriangleIcon, color: VIZ.critical, days: (d) => `applied ${d} days ago`,
  },
  invited_not_scheduled: {
    title: 'Invited, not scheduled after 4 days',
    description: 'Check whether they booked, or nudge them.',
    icon: CalendarClockIcon, color: VIZ.warning, days: (d) => `invited ${d} days ago`,
  },
}

function AttentionBlock({ group, cycleId }: { group: AttentionGroup; cycleId: string }) {
  const [expanded, setExpanded] = useState(false)
  const config = GROUPS[group.key]
  const Icon = config.icon
  const href = attentionGroupHref(cycleId, group.key)
  const items = expanded ? group.items : group.items.slice(0, PREVIEW)
  const headingId = `attention-${group.key}`
  return (
    <section aria-labelledby={headingId} className="flex min-w-0 flex-col gap-2 rounded-lg bg-muted/60 p-3" data-testid={`attention-${group.key}`}>
      <header className="flex items-start gap-2">
        <Icon aria-hidden className="mt-0.5 size-4 shrink-0" style={{ color: config.color }} />
        <div className="flex min-w-0 flex-1 flex-col">
          <h3 id={headingId} className="flex items-baseline gap-2 text-sm font-semibold text-foreground">
            <span className="truncate">{config.title}</span>
            <span className="shrink-0 tabular-nums text-muted-foreground">{formatInteger(group.count)}</span>
          </h3>
          <p className="text-xs text-muted-foreground">{config.description}</p>
        </div>
        {href && (
          <Button asChild variant="ghost" size="xs" className="shrink-0 text-muted-foreground">
            <Link href={href} aria-label={`Open “${config.title}” in the applications table`}>
              Table <ArrowRightIcon data-icon="inline-end" />
            </Link>
          </Button>
        )}
      </header>
      <ul className="flex flex-col">
        {items.map((item) => (
          <li key={item.id}>
            <Link
              href={applicationHref(cycleId, item.id)}
              className="-mx-1.5 flex min-w-0 items-baseline gap-3 rounded-md px-1.5 py-1 transition-colors duration-100 hover:bg-white/5"
            >
              <span className="min-w-0 flex-1 truncate text-sm text-foreground">{item.name}</span>
              {item.detail && <span className="hidden max-w-[45%] truncate text-xs text-muted-foreground sm:inline">{item.detail}</span>}
              {item.days !== null && (
                <span className="w-10 shrink-0 text-right text-xs tabular-nums text-muted-foreground" title={config.days(item.days)}>
                  {item.days} d
                </span>
              )}
            </Link>
          </li>
        ))}
      </ul>
      {group.count > PREVIEW && (
        <Button variant="ghost" size="xs" className="self-start text-muted-foreground" onClick={() => setExpanded((value) => !value)} aria-expanded={expanded}>
          {expanded ? 'Show fewer' : `Show all ${formatInteger(group.count)}`}
        </Button>
      )}
    </section>
  )
}

export function AttentionPanel({ groups, cycleId }: { groups: AttentionGroup[]; cycleId: string }) {
  const open = groups.filter((group) => group.count > 0)
  const clear = groups.filter((group) => group.count === 0)
  const total = new Set(open.flatMap((group) => group.items.map((item) => item.id))).size
  return (
    <section aria-labelledby="attention-title" className="flex flex-col gap-3" data-testid="attention">
      <div className="flex items-baseline justify-between gap-3">
        <h2 id="attention-title" className="text-lg font-semibold text-foreground">Needs attention</h2>
        <span className="text-sm text-muted-foreground">{total ? plural(total, 'application') : 'Nothing open'}</span>
      </div>
      {open.length > 0 ? (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 2xl:grid-cols-3">
          {open.map((group) => <AttentionBlock key={group.key} group={group} cycleId={cycleId} />)}
        </div>
      ) : (
        <p className="flex items-center gap-2 rounded-lg bg-muted/60 p-3 text-sm text-foreground">
          <CheckCircle2Icon aria-hidden className="size-4" style={{ color: VIZ.good }} />
          Nothing needs attention right now.
        </p>
      )}
      {open.length > 0 && clear.length > 0 && (
        <p className={cn('flex items-start gap-2 text-xs text-muted-foreground')}>
          <CheckCircle2Icon aria-hidden className="mt-px size-3.5 shrink-0" style={{ color: VIZ.good }} />
          <span>All clear: {clear.map((group) => GROUPS[group.key].title.toLowerCase()).join(' · ')}</span>
        </p>
      )}
    </section>
  )
}
