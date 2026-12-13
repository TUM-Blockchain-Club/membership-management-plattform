'use client'

// Pipeline buttons for one application (plan 5.2 and 8.4), used in the side panel header. Invite
// sends instantly with a toast; schedule opens the date dialog; accept and reject show the approval
// pop-up with the rendered email; withdraw and reopen ask first. Disabled buttons explain why.
// A board drag lands here as `?intent=<action>` and starts the same flow.
import { useEffect, useRef } from 'react'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import {
  CalendarClockIcon,
  CheckIcon,
  CircleAlertIcon,
  MailIcon,
  MoreHorizontalIcon,
  RotateCcwIcon,
  UserCheckIcon,
  UserMinusIcon,
  XIcon,
} from 'lucide-react'
import type { ComponentType } from 'react'
import { Avatar, AvatarFallback, AvatarLazyImage } from '@/components/ui/avatar'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { isRecruitingAction, type RecruitingAction } from '@/lib/recruiting/pipeline'
import type { RecruitingApplicationListItem, RecruitingMemberSummary } from '@/lib/recruiting/types'
import { cn } from '@/lib/utils'
import { formatBerlin } from '../settings/cycleForm'
import { getActionButtons, type ActionButtonModel } from './actionModel'
import { useRecruitingActionFlow } from './ActionFlow'
import { useActionContext } from './useRecruitingAction'

export type ActionBarProps = {
  application: RecruitingApplicationListItem
  onChanged: () => void
  /** Show owner, interview time and co-interviewers under the buttons (default true). */
  showAssignees?: boolean
}

const ICONS: Record<RecruitingAction, ComponentType<{ className?: string; 'data-icon'?: string }>> = {
  invite: MailIcon,
  schedule: CalendarClockIcon,
  mark_interviewed: UserCheckIcon,
  accept: CheckIcon,
  reject: XIcon,
  withdraw: UserMinusIcon,
  reopen: RotateCcwIcon,
}

function initials(name: string) {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]?.toUpperCase()).join('') || '?'
}

function MemberName({ member }: { member: RecruitingMemberSummary | undefined }) {
  if (!member) return <span className="text-muted-foreground">Unknown member</span>
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5">
      <Avatar size="sm" className="size-5">
        <AvatarLazyImage src={member.picture_url} displaySize={20} alt="" />
        <AvatarFallback className="text-[0.6rem]">{initials(member.name)}</AvatarFallback>
      </Avatar>
      <span className="truncate text-foreground">{member.name}</span>
    </span>
  )
}

function ActionButton({ model, running, onClick }: { model: ActionButtonModel; running: RecruitingAction | null; onClick: () => void }) {
  const Icon = ICONS[model.action]
  const busy = running === model.action
  const variant = model.kind === 'primary' ? 'default' : model.action === 'reject' && model.enabled ? 'destructive' : 'outline'
  const button = (
    <Button
      type="button"
      size="sm"
      variant={variant}
      disabled={!model.enabled || Boolean(running)}
      onClick={onClick}
      data-testid={`action-${model.action}`}
      aria-describedby={model.disabledReason ? `action-${model.action}-reason` : undefined}
    >
      {busy ? <Spinner data-icon="inline-start" /> : <Icon data-icon="inline-start" />}
      {model.label}
    </Button>
  )
  if (model.enabled) return button
  // Disabled buttons do not get pointer events: the wrapper carries the tooltip.
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span tabIndex={0} className="inline-flex rounded-lg" data-testid={`action-${model.action}-disabled`}>{button}</span>
      </TooltipTrigger>
      <TooltipContent id={`action-${model.action}-reason`} side="bottom" className="max-w-64">{model.disabledReason}</TooltipContent>
    </Tooltip>
  )
}

export function ActionBar({ application, onChanged, showAssignees = true }: ActionBarProps) {
  const { data: context, error } = useActionContext(application.id)
  const flow = useRecruitingActionFlow(onChanged)
  const searchParams = useSearchParams()
  const router = useRouter()
  const pathname = usePathname()
  const handledIntent = useRef<string | null>(null)

  const buttons = context
    ? getActionButtons(application, context.viewer.capabilities, { hasBookingLink: Boolean(context.viewer.booking_url?.trim()) })
    : []
  const visible = buttons.filter((button) => button.kind !== 'menu')
  const menu = buttons.filter((button) => button.kind === 'menu')

  // Board drag → `?intent=<action>`: start the same flow once, then drop only the `intent` param.
  // Only the bar of the application named in `?app=` reacts (a page may render several bars).
  const intent = searchParams?.get('app') === application.id ? searchParams.get('intent') : null
  useEffect(() => {
    if (!intent || !context) return
    const key = `${application.id}:${intent}`
    if (handledIntent.current === key) return
    handledIntent.current = key
    const next = new URLSearchParams(searchParams?.toString() ?? '')
    next.delete('intent')
    const query = next.toString()
    router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false })
    if (!isRecruitingAction(intent)) return
    const model = buttons.find((button) => button.action === intent)
    if (model?.enabled) flow.start(application, intent, { confirmOneClick: true })
    // eslint-disable-next-line react-hooks/exhaustive-deps -- run once per application + intent
  }, [intent, context, application.id])

  const owner = application.owner_member_id ? context?.members[application.owner_member_id] : undefined

  return (
    <div className="flex flex-col gap-2" data-testid="action-bar" data-application-id={application.id}>
      <div className="flex flex-wrap items-center gap-2">
        {!context && !error && (
          <>
            <Skeleton className="h-7 w-36" />
            <Skeleton className="h-7 w-20" />
            <Skeleton className="h-7 w-20" />
          </>
        )}
        {error && !context && <span className="text-xs text-destructive">{error.message}</span>}
        {visible.map((model) => (
          <ActionButton key={model.action} model={model} running={flow.running} onClick={() => flow.start(application, model.action)} />
        ))}
        {menu.length > 0 && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button type="button" size="icon-sm" variant="ghost" aria-label="More actions" disabled={Boolean(flow.running)} data-testid="action-more">
                <MoreHorizontalIcon />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {menu.map((model) => {
                const Icon = ICONS[model.action]
                return (
                  <DropdownMenuItem
                    key={model.action}
                    disabled={!model.enabled}
                    onSelect={() => flow.start(application, model.action)}
                    data-testid={`action-${model.action}`}
                  >
                    <Icon />
                    {model.label}
                  </DropdownMenuItem>
                )
              })}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>

      {(showAssignees || application.pending_message_state) && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
          {showAssignees && (
            <span className="inline-flex min-w-0 items-center gap-1.5" data-testid="action-owner">
              Owner {owner ? <MemberName member={owner} /> : <span>none yet</span>}
            </span>
          )}
          {showAssignees && application.interview_at && (application.stage === 'scheduled' || application.stage === 'interviewed') && (
            <span className="inline-flex items-center gap-1.5" data-testid="action-interview">
              <CalendarClockIcon className="size-3.5" aria-hidden />
              {formatBerlin(application.interview_at)}
            </span>
          )}
          {showAssignees && application.co_interviewer_member_ids.length > 0 && (
            <span className="inline-flex min-w-0 flex-wrap items-center gap-1.5" data-testid="action-co-interviewers">
              with {application.co_interviewer_member_ids.map((id) => <MemberName key={id} member={context?.members[id]} />)}
            </span>
          )}
          {application.pending_message_state && (
            <span
              className={cn('inline-flex items-center gap-1', application.pending_message_state === 'failed' ? 'text-red-300' : 'text-amber-300')}
              data-testid="action-pending-email"
            >
              <CircleAlertIcon className="size-3.5" aria-hidden />
              {application.pending_message_state === 'failed' ? 'Email failed to send. Retry from the Email tab.' : 'Email queued; it is sent automatically.'}
            </span>
          )}
        </div>
      )}
      {flow.element}
    </div>
  )
}
