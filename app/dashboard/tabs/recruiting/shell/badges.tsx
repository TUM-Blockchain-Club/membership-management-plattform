'use client'

import { Avatar, AvatarFallback, AvatarGroup, AvatarGroupCount, AvatarLazyImage } from '@/components/ui/avatar'
import { Badge } from '@/components/ui/badge'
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

export const TONE_STYLES: Record<RecruitingTone, string> = {
  green: 'text-emerald-400',
  amber: 'text-amber-400',
  red: 'text-red-400',
}

export function WarningBadges({ warnings, limit, className }: { warnings: RecruitingWarning[]; limit?: number; className?: string }) {
  if (!warnings.length) return null
  const shown = limit ? warnings.slice(0, limit) : warnings
  return (
    <span className={cn('flex flex-wrap gap-1', className)}>
      {shown.map((warning) => (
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
      {shown.length < warnings.length && <Badge variant="ghost" className="text-muted-foreground">+{warnings.length - shown.length}</Badge>}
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
