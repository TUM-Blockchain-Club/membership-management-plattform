'use client'

import { AlertTriangleIcon, InfoIcon } from 'lucide-react'
import { Avatar, AvatarFallback, AvatarGroup, AvatarGroupCount, AvatarLazyImage } from '@/components/ui/avatar'
import { Badge } from '@/components/ui/badge'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import type { RecruitingStatus, RecruitingTone } from '@/lib/recruiting/indicators'
import { RECRUITING_STATUS_LABELS } from '@/lib/recruiting/indicators'
import type { RecruitingWarning } from '@/lib/recruiting/knockouts'
import type { RecruitingMemberSummary } from '@/lib/recruiting/types'

export const STATUS_STYLES: Record<RecruitingStatus, string> = {
  needs_review: 'border-sky-500/30 bg-sky-500/10 text-sky-300',
  reviewed: 'border-indigo-500/30 bg-indigo-500/10 text-indigo-300',
  invited: 'border-violet-500/30 bg-violet-500/10 text-violet-300',
  scheduled: 'border-amber-500/30 bg-amber-500/10 text-amber-300',
  interviewed: 'border-orange-500/30 bg-orange-500/10 text-orange-300',
  accepted: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300',
  rejected: 'border-red-500/30 bg-red-500/10 text-red-300',
  withdrawn: 'border-zinc-500/30 bg-zinc-500/10 text-zinc-400',
}

export const STATUS_DOT: Record<RecruitingStatus, string> = {
  needs_review: 'bg-sky-400', reviewed: 'bg-indigo-400', invited: 'bg-violet-400', scheduled: 'bg-amber-400',
  interviewed: 'bg-orange-400', accepted: 'bg-emerald-400', rejected: 'bg-red-400', withdrawn: 'bg-zinc-400',
}

export function StatusBadge({ status, className }: { status: RecruitingStatus; className?: string }) {
  return <Badge variant="outline" className={cn(STATUS_STYLES[status], className)}>{RECRUITING_STATUS_LABELS[status]}</Badge>
}

export function TestApplicationBadge({ className }: { className?: string }) {
  return (
    <Badge
      variant="outline"
      className={cn('shrink-0 border-amber-500/30 bg-amber-500/10 px-1.5 py-0 text-[10px] font-medium text-amber-300', className)}
      data-testid="test-application-badge"
    >
      Test
    </Badge>
  )
}

export const TONE_STYLES: Record<RecruitingTone, string> = {
  green: 'text-emerald-400',
  amber: 'text-amber-400',
  red: 'text-red-400',
}

export function WarningBadges({
  warnings,
  limit,
  compact,
  className,
}: {
  warnings: RecruitingWarning[]
  limit?: number
  compact?: boolean
  className?: string
}) {
  if (!warnings.length) return null

  const knockouts = warnings.filter((w) => w.severity === 'knockout')
  const infos = warnings.filter((w) => w.severity !== 'knockout')
  const hasKnockout = knockouts.length > 0

  // Compact mode (used in Table, Board, and mobile cards): clean keyboard-accessible `N flags` trigger
  // with a popover listing all eligibility warnings and info flags identically across views.
  if (compact || limit !== undefined) {
    const label = `${warnings.length} ${warnings.length === 1 ? 'flag' : 'flags'}`
    const ariaLabel = `${label}: ${warnings.map((w) => w.label).join(', ')}`
    return (
      <Popover>
        <PopoverTrigger asChild>
          <button
            type="button"
            aria-label={ariaLabel}
            data-testid="warning-flags-trigger"
            onClick={(event) => event.stopPropagation()}
            onPointerDown={(event) => event.stopPropagation()}
            onKeyDown={(event) => event.stopPropagation()}
            className={cn(
              'inline-flex h-6 shrink-0 items-center gap-1 rounded-full border px-2 text-xs font-medium transition-colors duration-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
              hasKnockout
                ? 'border-red-500/40 bg-red-500/10 text-red-300 hover:bg-red-500/20'
                : 'border-border bg-muted/50 text-muted-foreground hover:bg-muted hover:text-foreground',
              className,
            )}
          >
            {hasKnockout ? <AlertTriangleIcon className="size-3 shrink-0" aria-hidden /> : <InfoIcon className="size-3 shrink-0" aria-hidden />}
            <span className="tabular-nums">{label}</span>
          </button>
        </PopoverTrigger>
        <PopoverContent
          align="start"
          className="w-72 p-3 text-sm"
          onClick={(event) => event.stopPropagation()}
          onPointerDown={(event) => event.stopPropagation()}
          data-testid="warning-flags-popover"
        >
          <div className="flex flex-col gap-3">
            {knockouts.length > 0 && (
              <div className="flex flex-col gap-1.5">
                <p className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-red-300">
                  <AlertTriangleIcon className="size-3.5 shrink-0" aria-hidden />
                  Eligibility {knockouts.length === 1 ? 'warning' : 'warnings'}
                </p>
                <ul className="flex flex-col gap-1.5">
                  {knockouts.map((warning) => (
                    <li key={warning.key} className="rounded-md border border-red-500/25 bg-red-500/10 px-2.5 py-1.5">
                      <p className="text-xs font-medium text-red-200">{warning.label}</p>
                      <p className="text-xs text-muted-foreground">{warning.detail}</p>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {infos.length > 0 && (
              <div className="flex flex-col gap-1.5">
                <p className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  <InfoIcon className="size-3.5 shrink-0" aria-hidden />
                  Info {infos.length === 1 ? 'flag' : 'flags'}
                </p>
                <ul className="flex flex-col gap-1.5">
                  {infos.map((warning) => (
                    <li key={warning.key} className="rounded-md border border-border bg-muted/40 px-2.5 py-1.5">
                      <p className="text-xs font-medium text-foreground">{warning.label}</p>
                      <p className="text-xs text-muted-foreground">{warning.detail}</p>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        </PopoverContent>
      </Popover>
    )
  }

  return (
    <span className={cn('flex flex-wrap gap-1', className)}>
      {warnings.map((warning) => (
        <Tooltip key={warning.key}>
          <TooltipTrigger asChild>
            <Badge
              variant="outline"
              className={warning.severity === 'knockout' ? 'border-red-500/40 bg-red-500/10 text-red-300' : 'border-border bg-muted/40 text-muted-foreground'}
            >
              {warning.label}
            </Badge>
          </TooltipTrigger>
          <TooltipContent>{warning.detail}</TooltipContent>
        </Tooltip>
      ))}
    </span>
  )
}

export function initials(name: string) {
  return name.trim().split(/\s+/).slice(0, 2).map((part) => part[0]).join('').toUpperCase() || '?'
}

export function MemberAvatar({ member, size = 'sm', className }: { member: RecruitingMemberSummary | undefined; size?: 'sm' | 'default'; className?: string }) {
  const name = member?.name ?? 'Unknown member'
  return (
    <Avatar size={size} className={className}>
      <AvatarLazyImage src={member?.picture_url} displaySize={size === 'sm' ? 24 : 32} alt="" />
      <AvatarFallback className="text-[10px]">{initials(name)}</AvatarFallback>
    </Avatar>
  )
}

export function MemberChip({ member }: { member: RecruitingMemberSummary | undefined }) {
  if (!member) return null
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      <MemberAvatar member={member} />
      <span className="truncate">{member.name}</span>
    </span>
  )
}

export function MemberStack({ ids, members, max = 3, label }: { ids: number[]; members: Record<number, RecruitingMemberSummary>; max?: number; label?: string }) {
  if (!ids.length) return null
  const names = ids.map((id) => members[id]?.name ?? `Member #${id}`).join(', ')
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="flex items-center gap-1.5" aria-label={`${label ?? ''}${names}`}>
          <AvatarGroup className="-space-x-1">
            {ids.slice(0, max).map((id) => <MemberAvatar key={id} member={members[id]} />)}
            {ids.length > max && <AvatarGroupCount className="size-6 text-[10px]">+{ids.length - max}</AvatarGroupCount>}
          </AvatarGroup>
        </span>
      </TooltipTrigger>
      <TooltipContent>{names}</TooltipContent>
    </Tooltip>
  )
}
