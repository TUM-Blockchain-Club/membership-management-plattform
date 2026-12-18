'use client'

import { CircleCheckIcon } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import { PLATFORMS } from '@/lib/accessOverview'
import {
  ACTION_LABELS,
  REASON_LABELS,
  type PlannedAction,
} from '@/lib/accessProvisioningRuns'

export type MemberNames = ReadonlyMap<number, { Name?: string | null }>

export const platformName = (id: string) => PLATFORMS.find((platform) => platform.id === id)?.name ?? id

/** The member's name when the directory knows them, and always the account the change applies to. */
export function ChangePerson({ action, members }: { action: PlannedAction; members: MemberNames }) {
  const name = action.member_id === null ? null : members.get(action.member_id)?.Name?.trim() || null
  // Google Workspace identifiers are "<member email>|<group email>".
  const [account, group] = action.identifier.split('|')
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <span className="flex flex-wrap items-center gap-2 font-medium break-words">
        {name ?? account}
        {action.member_id === null && <Badge variant="outline" className="text-muted-foreground">No member profile</Badge>}
      </span>
      {name && <span className="max-w-xs truncate text-xs text-muted-foreground" title={account}>{account}</span>}
      {group && <span className="max-w-xs truncate text-xs text-muted-foreground" title={group}>Group {group}</span>}
    </div>
  )
}

export function describeChange(action: PlannedAction) {
  if (action.action === 'update') return `${ACTION_LABELS.update}: ${action.previous_role ?? '?'} → ${action.role ?? '?'}`
  return action.role ? `${ACTION_LABELS[action.action]} (${action.role})` : ACTION_LABELS[action.action]
}

export function describeReasons(action: PlannedAction) {
  return action.classification_reasons.map((reason) => REASON_LABELS[reason] ?? reason).join(', ')
}

export function NothingHere({ title, description }: { title: string; description?: string }) {
  return (
    <Empty className="border">
      <EmptyHeader>
        <EmptyMedia variant="icon"><CircleCheckIcon className="text-success" /></EmptyMedia>
        <EmptyTitle>{title}</EmptyTitle>
        {description && <EmptyDescription>{description}</EmptyDescription>}
      </EmptyHeader>
    </Empty>
  )
}
