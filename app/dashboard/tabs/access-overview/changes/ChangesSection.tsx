'use client'

import { use, useCallback, useEffect, useMemo, useState } from 'react'
import { CheckIcon, CircleCheckIcon, RefreshCwIcon, XIcon } from 'lucide-react'
import { toast } from 'sonner'
import { DashboardContext } from '@/app/dashboard/DashboardContext'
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
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import { Skeleton } from '@/components/ui/skeleton'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import {
  INTERRUPTED_MESSAGE,
  MANUAL_INSTRUCTIONS,
  RUN_STATUS_LABELS,
  WRITE_BLOCK_MESSAGES,
  sendRunRequest,
  type CancelResponse,
  type PlannedAction,
  type ProvisioningRun,
  type WriteBlock,
} from '@/lib/accessProvisioningRuns'
import { formatCheckTime } from '../loadAccessData'
import { ChangePerson, describeChange, describeReasons, platformName, type MemberNames } from './changeDisplay'

type Loaded = {
  actions: PlannedAction[]
  interrupted: PlannedAction[]
  runs: ProvisioningRun[]
  writeStatus: Record<string, WriteBlock | null>
}

function NothingHere({ title, description }: { title: string; description: string }) {
  return (
    <Empty className="border">
      <EmptyHeader>
        <EmptyMedia variant="icon"><CircleCheckIcon className="text-success" /></EmptyMedia>
        <EmptyTitle>{title}</EmptyTitle>
        <EmptyDescription>{description}</EmptyDescription>
      </EmptyHeader>
    </Empty>
  )
}

function WaitingForApproval({ actions, members, busy, decide }: {
  actions: PlannedAction[]
  members: MemberNames
  busy: string | null
  decide: (action: PlannedAction, decision: 'approve' | 'reject') => void
}) {
  if (actions.length === 0) return <NothingHere title="Nothing is waiting" description="Revokes and privileged changes appear here after a plan." />
  return (
    <Table className="min-w-[40rem]" containerClassName="max-h-[28rem] rounded-md border">
      <TableHeader className="sticky top-0 z-10 bg-card">
        <TableRow>
          <TableHead scope="col">Person</TableHead>
          <TableHead scope="col">Platform</TableHead>
          <TableHead scope="col">Change</TableHead>
          <TableHead scope="col">Why approval</TableHead>
          <TableHead scope="col"><span className="sr-only">Decision</span></TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {actions.map((action) => (
          <TableRow key={action.id}>
            <TableCell className="whitespace-normal"><ChangePerson action={action} members={members} /></TableCell>
            <TableCell>{platformName(action.platform_id)}</TableCell>
            <TableCell className="whitespace-normal text-muted-foreground">{describeChange(action)}</TableCell>
            <TableCell className="whitespace-normal text-xs text-muted-foreground">{describeReasons(action)}</TableCell>
            <TableCell className="text-right">
              <div className="flex flex-col items-end gap-1">
                <div className="flex gap-1">
                  <Button
                    size="xs"
                    disabled={busy !== null || action.approvalBlocked === 'self_approval'}
                    onClick={() => decide(action, 'approve')}
                  >
                    <CheckIcon aria-hidden />Approve
                  </Button>
                  <Button variant="outline" size="xs" disabled={busy !== null} onClick={() => decide(action, 'reject')}>
                    <XIcon aria-hidden />Reject
                  </Button>
                </div>
                {action.approvalBlocked === 'self_approval' && (
                  <span className="text-xs text-muted-foreground">Another manager must approve your own access.</span>
                )}
              </div>
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  )
}

function ManualTasks({ actions, members, busy, complete }: {
  actions: PlannedAction[]
  members: MemberNames
  busy: string | null
  complete: (action: PlannedAction) => void
}) {
  const byPlatform = useMemo(() => {
    const groups = new Map<string, PlannedAction[]>()
    for (const action of actions) groups.set(action.platform_id, [...(groups.get(action.platform_id) ?? []), action])
    return [...groups]
  }, [actions])
  if (actions.length === 0) return <NothingHere title="No manual tasks" description="Changes a person must make by hand appear here." />
  return (
    <div className="flex flex-col gap-4">
      {byPlatform.map(([platformId, tasks]) => (
        <section key={platformId} aria-label={`${platformName(platformId)} manual tasks`} className="flex flex-col gap-2">
          <h5 className="font-medium">{platformName(platformId)}</h5>
          {MANUAL_INSTRUCTIONS[platformId] && <p className="text-sm text-muted-foreground">{MANUAL_INSTRUCTIONS[platformId]}</p>}
          <Table className="min-w-[32rem]" containerClassName="rounded-md border">
            <TableHeader>
              <TableRow>
                <TableHead scope="col">Person</TableHead>
                <TableHead scope="col">Change</TableHead>
                <TableHead scope="col"><span className="sr-only">Done</span></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {tasks.map((task) => (
                <TableRow key={task.id}>
                  <TableCell className="whitespace-normal"><ChangePerson action={task} members={members} /></TableCell>
                  <TableCell className="whitespace-normal text-muted-foreground">{describeChange(task)}</TableCell>
                  <TableCell className="text-right">
                    <Button variant="outline" size="xs" disabled={busy !== null} onClick={() => complete(task)}>
                      <CheckIcon aria-hidden />Mark done
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </section>
      ))}
    </div>
  )
}

function InterruptedChanges({ actions, members }: { actions: PlannedAction[]; members: MemberNames }) {
  return (
    <Table className="min-w-[36rem]" containerClassName="rounded-md border">
      <TableHeader>
        <TableRow>
          <TableHead scope="col">Person</TableHead>
          <TableHead scope="col">Platform</TableHead>
          <TableHead scope="col">Change</TableHead>
          <TableHead scope="col">Stopped</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {actions.map((action) => (
          <TableRow key={action.id}>
            <TableCell className="whitespace-normal"><ChangePerson action={action} members={members} /></TableCell>
            <TableCell>{platformName(action.platform_id)}</TableCell>
            <TableCell className="whitespace-normal text-muted-foreground">{describeChange(action)}</TableCell>
            <TableCell className="text-muted-foreground">{action.executed_at ? formatCheckTime(action.executed_at) : '—'}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  )
}

function CancelRunButton({ run, busy, cancel }: { run: ProvisioningRun; busy: string | null; cancel: (run: ProvisioningRun) => void }) {
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button variant="outline" size="xs" disabled={busy !== null}>Cancel<span className="sr-only"> run</span></Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{run.stuck ? 'Cancel this stopped run?' : 'Cancel this run?'}</AlertDialogTitle>
          <AlertDialogDescription>
            {run.stuck
              ? 'This run has been running for more than 15 minutes, so it has stopped. Changes it had not made are cancelled. A change it was making when it stopped is marked failed: check that change on the platform by hand.'
              : 'Every change in it that has not run yet is cancelled. Nothing changes on any platform, and the run stays in the log.'}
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

function RecentRuns({ runs, busy, cancel }: { runs: ProvisioningRun[]; busy: string | null; cancel: (run: ProvisioningRun) => void }) {
  if (runs.length === 0) return <NothingHere title="No runs yet" description="Plan changes on a platform card to start one." />
  return (
    <Table className="min-w-[40rem]" containerClassName="rounded-md border">
      <TableHeader>
        <TableRow>
          <TableHead scope="col">Planned</TableHead>
          <TableHead scope="col">Platforms</TableHead>
          <TableHead scope="col">Status</TableHead>
          <TableHead scope="col">Changes</TableHead>
          <TableHead scope="col">Results</TableHead>
          <TableHead scope="col"><span className="sr-only">Cancel</span></TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {runs.map((run) => (
          <TableRow key={run.id}>
            <TableCell>{formatCheckTime(run.created_at)}</TableCell>
            <TableCell className="whitespace-normal">{run.platform_ids.map(platformName).join(', ')}</TableCell>
            <TableCell>
              <div className="flex flex-col items-start gap-1">
                <Badge variant={run.status === 'planned' ? 'default' : 'secondary'}>{RUN_STATUS_LABELS[run.status]}</Badge>
                {run.stuck && <span className="text-xs text-muted-foreground">Stopped responding</span>}
              </div>
            </TableCell>
            <TableCell className="text-muted-foreground tabular-nums">
              {run.action_count} ({run.auto_count} safe, {run.approval_count} approval, {run.manual_count} manual)
            </TableCell>
            <TableCell className="text-muted-foreground tabular-nums">
              {run.succeeded_count} done, {run.failed_count} failed, {run.skipped_count} skipped
            </TableCell>
            <TableCell className="text-right">
              {(run.status === 'planned' || run.stuck) && <CancelRunButton run={run} busy={busy} cancel={cancel} />}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  )
}

/** Approvals, manual tasks and recent runs. Opening the tab reloads them. */
export function ChangesSection() {
  const dashboard = use(DashboardContext)
  const directory = dashboard?.membersDirectory
  const loadDirectory = directory?.load
  useEffect(() => { loadDirectory?.() }, [loadDirectory])
  const members = useMemo(() => new Map((directory?.members ?? []).map((member) => [member.id, member])), [directory?.members])

  const [data, setData] = useState<Loaded | null>(null)
  const [failure, setFailure] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState<string | null>(null)

  const reload = useCallback(async () => {
    setLoading(true)
    try {
      const [actions, interrupted, runs] = await Promise.all([
        sendRunRequest<{ actions: PlannedAction[]; writeStatus: Loaded['writeStatus'] }>('/api/access-provisioning/actions?status=pending_approval,open'),
        sendRunRequest<{ actions: PlannedAction[] }>('/api/access-provisioning/actions?status=failed&errorCode=interrupted'),
        sendRunRequest<{ runs: ProvisioningRun[] }>('/api/access-provisioning/runs'),
      ])
      setData({ actions: actions.actions, interrupted: interrupted.actions, runs: runs.runs, writeStatus: actions.writeStatus })
      setFailure(null)
    } catch (error) {
      setFailure(error instanceof Error ? error.message : 'Could not load changes.')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    const reloadWhenOpened = () => { if (window.location.hash === '#changes') void reload() }
    reloadWhenOpened()
    window.addEventListener('hashchange', reloadWhenOpened)
    return () => window.removeEventListener('hashchange', reloadWhenOpened)
  }, [reload])

  const act = async <T,>(key: string, url: string, body: unknown, success: string | ((result: T) => string)) => {
    setBusy(key)
    try {
      const result = await sendRunRequest<T>(url, { method: 'POST', body })
      toast.success(typeof success === 'function' ? success(result) : success)
      await reload()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'The request failed.')
    } finally {
      setBusy(null)
    }
  }

  const waiting = data?.actions.filter((action) => action.status === 'pending_approval') ?? []
  const manual = data?.actions.filter((action) => action.status === 'open') ?? []
  const writesOff = data ? Object.values(data.writeStatus).every((block) => block === 'writes_disabled') : false

  return (
    <section aria-labelledby="changes-heading" className="flex flex-col gap-6">
      <header className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex flex-col gap-2">
          <h3 id="changes-heading" className="text-xl font-semibold tracking-tight">Changes</h3>
          <p className="text-sm text-muted-foreground">
            Planned platform changes. Safe ones run from the platform card; revokes and privileged access wait here for a manager.
          </p>
        </div>
        <Button variant="outline" size="sm" disabled={loading} onClick={() => void reload()} className="self-start">
          <RefreshCwIcon aria-hidden className={loading ? 'animate-spin' : undefined} />
          Refresh
        </Button>
      </header>
      {writesOff && <Alert><AlertDescription>{WRITE_BLOCK_MESSAGES.writes_disabled}</AlertDescription></Alert>}
      {failure && <Alert variant="destructive"><AlertDescription>{failure}</AlertDescription></Alert>}
      {!data && loading && <Skeleton className="h-40 w-full" />}
      {data && (
        <>
          <Card>
            <CardHeader>
              <CardTitle><h4>Waiting for approval</h4></CardTitle>
              <CardDescription>{waiting.length} {waiting.length === 1 ? 'change' : 'changes'}. Approved changes run the next time their run is started.</CardDescription>
            </CardHeader>
            <CardContent>
              <WaitingForApproval
                actions={waiting}
                members={members}
                busy={busy}
                decide={(action, decision) => act(action.id, `/api/access-provisioning/actions/${action.id}/decision`, { decision }, decision === 'approve' ? 'Change approved.' : 'Change rejected.')}
              />
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle><h4>Manual tasks</h4></CardTitle>
              <CardDescription>Make these changes on the platform yourself, then mark them done.</CardDescription>
            </CardHeader>
            <CardContent>
              <ManualTasks
                actions={manual}
                members={members}
                busy={busy}
                complete={(action) => act(action.id, `/api/access-provisioning/actions/${action.id}/done`, {}, 'Task marked done.')}
              />
            </CardContent>
          </Card>
          {data.interrupted.length > 0 && (
            <Card>
              <CardHeader>
                <CardTitle><h4>Interrupted changes</h4></CardTitle>
                <CardDescription>{INTERRUPTED_MESSAGE} Then plan the platform again: a plan shows whether the change is still needed.</CardDescription>
              </CardHeader>
              <CardContent>
                <InterruptedChanges actions={data.interrupted} members={members} />
              </CardContent>
            </Card>
          )}
          <Card>
            <CardHeader>
              <CardTitle><h4>Recent runs</h4></CardTitle>
              <CardDescription>The last 20 plans. Cancelling a run cancels its changes that have not run.</CardDescription>
            </CardHeader>
            <CardContent>
              <RecentRuns
                runs={data.runs}
                busy={busy}
                cancel={(run) => act<CancelResponse>(run.id, `/api/access-provisioning/runs/${run.id}/cancel`, {}, (result) =>
                  result.interruptedActions > 0
                    ? `Run cancelled. ${result.interruptedActions} interrupted ${result.interruptedActions === 1 ? 'change' : 'changes'}: check on the platform by hand.`
                    : 'Run cancelled.')}
              />
            </CardContent>
          </Card>
        </>
      )}
    </section>
  )
}
