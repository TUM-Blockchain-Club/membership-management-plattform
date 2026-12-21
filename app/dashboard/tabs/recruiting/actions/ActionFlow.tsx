'use client'

// One flow for every way an action starts (action bar button, board drag, `?intent=`): one-click
// actions run directly, schedule opens the date dialog, accept/reject open the approval pop-up,
// withdraw/reopen (and invite/interviewed when started from a drag) ask for a small confirm.
import { useCallback, useState, type ReactNode } from 'react'
import dynamic from 'next/dynamic'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { toast } from 'sonner'
import { getActionForBoardMove, isTransitionAllowed, type RecruitingAction } from '@/lib/recruiting/pipeline'
import type { RecruitingOutcome, RecruitingStage } from '@/lib/recruiting/constants'
import type { RecruitingApplicationListItem } from '@/lib/recruiting/types'
import { RECRUITING_STATUS_LABELS, getRecruitingStatus } from '@/lib/recruiting/indicators'
import type { RecruitingActionPayload } from './actionModel'
import { ApprovalDialog } from './ApprovalDialog'
import { reportActionResult, runRecruitingAction } from './useRecruitingAction'

// The schedule dialog brings the date picker and the member combobox (about 40 KB gzipped); load
// it on first use so the applications page stays within the JS budget (bench:pages:browser).
const ScheduleDialog = dynamic(() => import('./ScheduleDialog').then((module) => module.ScheduleDialog), { ssr: false })
const EarlyInterviewDialog = dynamic(() => import('./ScheduleDialog').then((module) => module.EarlyInterviewDialog), { ssr: false })

export type FlowApplication = RecruitingApplicationListItem

type Pending =
  | { kind: 'schedule'; application: FlowApplication }
  | { kind: 'early_interview'; application: FlowApplication }
  | { kind: 'approval'; action: 'invite' | 'accept' | 'reject'; application: FlowApplication }
  | { kind: 'confirm'; action: RecruitingAction; application: FlowApplication }
  | null

const CONFIRM_TEXT: Partial<Record<RecruitingAction, { title: (name: string) => string; body: string; button: string }>> = {
  invite: {
    title: (name) => `Invite ${name} to an interview?`,
    body: 'Sends the interview invite with your booking link right away. You become the owner.',
    button: 'Send invite',
  },
  mark_interviewed: { title: (name) => `Mark ${name} as interviewed?`, body: 'No email is sent.', button: 'Mark interviewed' },
  withdraw: {
    title: (name) => `Mark ${name} as withdrawn?`,
    body: 'Use this when the applicant told you they are out. No email is sent; follow-ups stop.',
    button: 'Mark withdrawn',
  },
  reopen: {
    title: (name) => `Reopen ${name}'s decision?`,
    body: 'Clears the outcome so the application is active again. Emails already sent are not taken back.',
    button: 'Reopen',
  },
}

export type StartOptions = {
  /** Ask before one-click actions (invite, mark interviewed): a drag is less deliberate than a click. */
  confirmOneClick?: boolean
}

/**
 * `start(application, action)` runs the right flow for an action; render `element` once.
 * `onChanged` is called after every success and after a conflict (to refetch).
 */
export function useRecruitingActionFlow(onChanged: () => void) {
  const [pending, setPending] = useState<Pending>(null)
  const [running, setRunning] = useState<RecruitingAction | null>(null)

  const execute = useCallback(async (application: FlowApplication, action: RecruitingAction, payload?: RecruitingActionPayload) => {
    setRunning(action)
    try {
      const result = await runRecruitingAction(application.id, action, payload, application.updated_at)
      return reportActionResult(action, application.full_name, result, onChanged)
    } finally {
      setRunning(null)
    }
  }, [onChanged])

  const start = useCallback((application: FlowApplication, action: RecruitingAction, options: StartOptions = {}) => {
    switch (action) {
      case 'schedule':
        setPending({ kind: 'schedule', application })
        return
      case 'invite':
      case 'accept':
      case 'reject':
        setPending({ kind: 'approval', action, application })
        return
      case 'mark_interviewed': {
        const interviewMs = application.interview_at ? Date.parse(application.interview_at) : NaN
        if (Number.isFinite(interviewMs) && interviewMs > Date.now()) {
          setPending({ kind: 'early_interview', application })
          return
        }
        if (options.confirmOneClick) setPending({ kind: 'confirm', action, application })
        else void execute(application, action)
        return
      }
      case 'withdraw':
      case 'reopen':
        setPending({ kind: 'confirm', action, application })
        return
      default:
        if (options.confirmOneClick) setPending({ kind: 'confirm', action, application })
        else void execute(application, action)
    }
  }, [execute])

  const close = () => setPending(null)
  const confirmText = pending?.kind === 'confirm' ? CONFIRM_TEXT[pending.action] : undefined

  const element: ReactNode = (
    <>
      {pending?.kind === 'schedule' && (
        <ScheduleDialog
          open
          onOpenChange={(open) => { if (!open) close() }}
          application={pending.application}
          onConfirm={(payload) => execute(pending.application, 'schedule', payload)}
        />
      )}
      {pending?.kind === 'early_interview' && (
        <EarlyInterviewDialog
          open
          onOpenChange={(open) => { if (!open) close() }}
          application={pending.application}
          onReschedule={() => setPending({ kind: 'schedule', application: pending.application })}
          onConfirm={(interviewedAt) =>
            execute(pending.application, 'mark_interviewed', { interviewed_at: interviewedAt } as RecruitingActionPayload)
          }
        />
      )}
      {pending?.kind === 'approval' && (
        <ApprovalDialog
          open
          onOpenChange={(open) => { if (!open) close() }}
          action={pending.action}
          applications={[pending.application]}
          onConfirm={async (payload) => {
            const ok = await execute(pending.application, pending.action, payload)
            // Close after conflicts too: the data is refetched and the dialog would show stale state.
            return ok || undefined
          }}
        />
      )}
      {pending?.kind === 'confirm' && confirmText && (
        <AlertDialog open onOpenChange={(open) => { if (!open && !running) close() }}>
          <AlertDialogContent data-testid="action-confirm">
            <AlertDialogHeader>
              <AlertDialogTitle>{confirmText.title(pending.application.full_name)}</AlertDialogTitle>
              <AlertDialogDescription>{confirmText.body}</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel disabled={Boolean(running)}>Cancel</AlertDialogCancel>
              <AlertDialogAction
                disabled={Boolean(running)}
                variant={pending.action === 'withdraw' ? 'destructive' : 'default'}
                onClick={(event) => {
                  event.preventDefault()
                  void execute(pending.application, pending.action).then(close)
                }}
              >
                {confirmText.button}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </>
  )

  return { start, running, element }
}

export type BoardMoveTarget = { stage?: RecruitingStage; outcome?: RecruitingOutcome | null }

/**
 * For the board: `handleMove(application, target)` maps a column move to an action with
 * `getActionForBoardMove` and runs the same flow as the action bar (approval pop-up for
 * accept/reject, date dialog for schedule, confirm for everything else). Render `element` once.
 */
export function useBoardMoveHandler(onChanged: () => void) {
  const flow = useRecruitingActionFlow(onChanged)
  const handleMove = useCallback((application: FlowApplication, target: BoardMoveTarget): RecruitingAction | null => {
    const action = getActionForBoardMove(application, target)
    if (!action || !isTransitionAllowed(application, action)) {
      const from = RECRUITING_STATUS_LABELS[getRecruitingStatus(application)]
      const to = target.outcome ? RECRUITING_STATUS_LABELS[target.outcome] : target.stage && target.stage !== 'applied' ? RECRUITING_STATUS_LABELS[target.stage] : 'there'
      toast.error(`${application.full_name} can’t move from ${from} to ${to}.`)
      return null
    }
    flow.start(application, action, { confirmOneClick: true })
    return action
  }, [flow])
  return { handleMove, running: flow.running, element: flow.element }
}

/** Component form of `useBoardMoveHandler`: render-prop children receive `handleMove`. */
export function BoardMoveHandler({ onChanged, children }: {
  onChanged: () => void
  children: (handleMove: (application: FlowApplication, target: BoardMoveTarget) => RecruitingAction | null) => ReactNode
}) {
  const { handleMove, element } = useBoardMoveHandler(onChanged)
  return <>{children(handleMove)}{element}</>
}
