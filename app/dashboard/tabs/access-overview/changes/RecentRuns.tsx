'use client'

import { useEffect, useState } from 'react'
import {
  BanIcon,
  CircleCheckIcon,
  CircleDashedIcon,
  CircleDotIcon,
  CircleMinusIcon,
  CircleXIcon,
  ClipboardListIcon,
  LoaderIcon,
  PlayIcon,
  type LucideIcon,
} from 'lucide-react'
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '@/components/ui/accordion'
import { Alert, AlertDescription } from '@/components/ui/alert'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import {
  RUN_TRIGGER_LABELS,
  STATUS_LABELS,
  describeErrorCode,
  sendRunRequest,
  type ActionStatus,
  type PlannedAction,
  type ProvisioningRun,
} from '@/lib/accessProvisioningRuns'
import { cn } from '@/lib/utils'
import { formatCheckTime } from '../loadAccessData'
import { ChangePerson, NothingHere, describeChange, platformName, type MemberNames } from './changeDisplay'

const OUTCOMES: Record<ActionStatus, { icon: LucideIcon; className: string }> = {
  succeeded: { icon: CircleCheckIcon, className: 'text-success' },
  done: { icon: CircleCheckIcon, className: 'text-success' },
  failed: { icon: CircleXIcon, className: 'text-destructive' },
  skipped: { icon: CircleMinusIcon, className: 'text-muted-foreground' },
  rejected: { icon: BanIcon, className: 'text-muted-foreground' },
  cancelled: { icon: BanIcon, className: 'text-muted-foreground' },
  pending_approval: { icon: CircleDashedIcon, className: 'text-warning' },
  approved: { icon: CircleDotIcon, className: 'text-primary' },
  executing: { icon: LoaderIcon, className: 'text-primary' },
  open: { icon: ClipboardListIcon, className: 'text-muted-foreground' },
}

const nameOf = (members: MemberNames, id: number | null | undefined) =>
  id == null ? null : members.get(id)?.Name?.trim() || null

/** What happened to one change, and why when it did not happen. */
function Outcome({ action }: { action: PlannedAction }) {
  const { icon: Icon, className } = OUTCOMES[action.status]
  const why = action.status === 'failed' || action.status === 'skipped' || action.status === 'cancelled'
    ? describeErrorCode(action.error_code)
    : null
  return (
    <span className="flex items-start gap-1.5">
      <Icon aria-hidden className={cn('mt-0.5 size-3.5 shrink-0', className)} />
      <span className="flex flex-col">
        <span className={action.status === 'failed' ? 'text-destructive' : undefined}>
          {action.status === 'approved' ? 'Approved, not run yet' : STATUS_LABELS[action.status]}
        </span>
        {why && <span className="text-xs text-muted-foreground">{why}</span>}
      </span>
    </span>
  )
}

/** One run's change log: every change in it and what happened to it. Loads when opened. */
function RunLog({ runId, members, revision }: { runId: string; members: MemberNames; revision: number }) {
  const [state, setState] = useState<{ actions: PlannedAction[] | null; failure: string | null }>({ actions: null, failure: null })

  useEffect(() => {
    let current = true
    sendRunRequest<{ actions: PlannedAction[] }>(`/api/access-provisioning/actions?runId=${runId}`)
      .then(({ actions }) => { if (current) setState({ actions, failure: null }) })
      .catch((error) => { if (current) setState((prev) => ({ ...prev, failure: error instanceof Error ? error.message : 'Could not load this run.' })) })
    return () => { current = false }
  }, [runId, revision])

  if (state.failure) return <Alert variant="destructive"><AlertDescription>{state.failure}</AlertDescription></Alert>
  if (!state.actions) return <Skeleton className="h-16 w-full" />
  if (state.actions.length === 0) return <p className="text-sm text-muted-foreground">This run planned no changes.</p>
  return (
    <Table className="min-w-[40rem]" containerClassName="max-h-[24rem] rounded-md border">
      <TableHeader className="sticky top-0 z-10 bg-card">
        <TableRow>
          <TableHead scope="col">Person</TableHead>
          <TableHead scope="col">Platform</TableHead>
          <TableHead scope="col">Change</TableHead>
          <TableHead scope="col">Result</TableHead>
          <TableHead scope="col">When</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {state.actions.map((action) => {
          const when = action.executed_at ?? action.decided_at
          const by = nameOf(members, action.executed_at ? action.executed_by : action.decided_by)
          return (
            <TableRow key={action.id}>
              <TableCell className="whitespace-normal"><ChangePerson action={action} members={members} /></TableCell>
              <TableCell>{platformName(action.platform_id)}</TableCell>
              <TableCell className="whitespace-normal text-muted-foreground">{describeChange(action)}</TableCell>
              <TableCell className="whitespace-normal"><Outcome action={action} /></TableCell>
              <TableCell className="text-xs text-muted-foreground">
                {when ? formatCheckTime(when) : '—'}
                {by && <span className="block">by {by}</span>}
              </TableCell>
            </TableRow>
          )
        })}
      </TableBody>
    </Table>
  )
}

function CancelRunButton({ run, disabled, cancel }: { run: ProvisioningRun; disabled: boolean; cancel: (run: ProvisioningRun) => void }) {
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button variant="ghost" size="xs" disabled={disabled}>Cancel<span className="sr-only"> run</span></Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{run.stuck ? 'Cancel this stopped run?' : 'Cancel this run?'}</AlertDialogTitle>
          <AlertDialogDescription>
            {run.stuck
              ? 'It stopped responding. Changes it had not made are cancelled; a change it was making is marked failed, so check that one on the platform by hand.'
              : 'Its changes that have not run are cancelled. Nothing changes on any platform.'}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Keep it</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={() => cancel(run)}>Cancel run</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

/** Where the run stands, in words. */
function runState(run: ProvisioningRun): { label: string; tone: string } {
  const ran = run.succeeded_count + run.failed_count + run.skipped_count
  if (run.stuck) return { label: 'Stopped responding', tone: 'text-destructive' }
  switch (run.status) {
    case 'planned':
      return ran > 0 ? { label: 'Partly run', tone: 'text-warning' } : { label: 'Not run yet', tone: 'text-warning' }
    case 'executing':
      return { label: 'Running', tone: 'text-primary' }
    case 'cancelled':
      return { label: 'Cancelled', tone: 'text-muted-foreground' }
    default:
      return run.failed_count > 0 ? { label: 'Finished with failures', tone: 'text-destructive' } : { label: 'Finished', tone: 'text-success' }
  }
}

function RunCounts({ run }: { run: ProvisioningRun }) {
  const parts = [
    { count: run.succeeded_count, label: 'done', className: 'text-success' },
    { count: run.failed_count, label: 'failed', className: 'text-destructive' },
    { count: run.skipped_count, label: 'skipped', className: 'text-muted-foreground' },
  ].filter((part) => part.count > 0)
  return (
    <span className="text-xs text-muted-foreground tabular-nums">
      {run.action_count} {run.action_count === 1 ? 'change' : 'changes'}
      {parts.map((part) => (
        <span key={part.label}> · <span className={part.className}>{part.count} {part.label}</span></span>
      ))}
    </span>
  )
}

/** The last 20 runs. Each opens into a log of what happened to whom. */
export function RecentRuns({ runs, members, revision, running, execute, cancel }: {
  runs: ProvisioningRun[]
  members: MemberNames
  revision: number
  running: boolean
  execute: (run: ProvisioningRun) => void
  cancel: (run: ProvisioningRun) => void
}) {
  if (runs.length === 0) return <NothingHere title="No runs yet" />
  return (
    <Accordion type="multiple" className="rounded-md border">
      {runs.map((run) => {
        const state = runState(run)
        const by = nameOf(members, run.started_by)
        const origin = run.trigger === 'manual' ? (by ? `Planned by ${by}` : 'Planned by hand') : `${RUN_TRIGGER_LABELS[run.trigger]}, planned automatically`
        return (
          <AccordionItem key={run.id} value={run.id} className="px-3">
            {/* The trigger grows; Run and Cancel sit beside it, never inside the button. */}
            <div className="flex items-center gap-2 [&>h3]:min-w-0 [&>h3]:flex-1">
              <AccordionTrigger className="items-center gap-3 hover:no-underline">
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="font-medium">{run.platform_ids.map(platformName).join(', ') || 'No platform'}</span>
                    <Badge variant="outline" className={state.tone}>{state.label}</Badge>
                  </span>
                  <span className="text-xs font-normal text-muted-foreground">
                    {formatCheckTime(run.created_at)} · {origin}
                  </span>
                </span>
                <RunCounts run={run} />
              </AccordionTrigger>
              {(run.status === 'planned' || run.stuck) && (
                <div className="flex shrink-0 gap-1">
                  {run.status === 'planned' && (
                    <Button size="xs" disabled={running} onClick={() => execute(run)} title="Runs this run's approved changes">
                      <PlayIcon aria-hidden />Run
                    </Button>
                  )}
                  <CancelRunButton run={run} disabled={running} cancel={cancel} />
                </div>
              )}
            </div>
            {/* h-auto: the log loads after opening, so its height is not known when Radix measures it. */}
            <AccordionContent className="h-auto pb-3">
              <RunLog runId={run.id} members={members} revision={revision} />
            </AccordionContent>
          </AccordionItem>
        )
      })}
    </Accordion>
  )
}
