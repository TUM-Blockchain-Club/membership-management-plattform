'use client'

import { use, useCallback, useEffect, useMemo, useState } from 'react'
import { CheckIcon, PlayIcon, RefreshCwIcon, UserMinusIcon, WorkflowIcon, XIcon } from 'lucide-react'
import { toast } from 'sonner'
import { DashboardContext } from '@/app/dashboard/DashboardContext'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import {
  INTERRUPTED_MESSAGE,
  MANUAL_INSTRUCTIONS,
  describeBatchDecisionResult,
  describeExecuteResult,
  describeProcessResult,
  sendRunRequest,
  type ApproveMemberResponse,
  type BatchDecideResponse,
  type ExecuteResponse,
  type LifecycleSummary,
  type PlannedAction,
  type ProcessResponse,
  type ProvisioningRun,
} from '@/lib/accessProvisioningRuns'
import { formatCheckTime } from '../loadAccessData'
import { notifyChangesRan, notifyRunsLoaded } from '../runEvents'
import { ChangePerson, NothingHere, describeChange, describeReasons, platformName, type MemberNames } from './changeDisplay'
import { RecentRuns } from './RecentRuns'

type Loaded = {
  /** Every change that is not finished: waiting for approval, approved, or manual. */
  actions: PlannedAction[]
  interrupted: PlannedAction[]
  queue: LifecycleSummary
  runs: ProvisioningRun[]
}

const PENDING_STATUSES = 'pending_approval,approved,open'

/** Members with removals waiting, usually because they left. One click approves them all. */
function LeavingMembers({ actions, members, busy, approveAll }: {
  actions: PlannedAction[]
  members: MemberNames
  busy: ReadonlySet<string>
  approveAll: (memberId: number, removals: PlannedAction[]) => void
}) {
  const byMember = useMemo(() => {
    const groups = new Map<number, PlannedAction[]>()
    for (const action of actions) {
      if (action.status !== 'pending_approval' || action.action !== 'revoke' || action.member_id === null) continue
      groups.set(action.member_id, [...(groups.get(action.member_id) ?? []), action])
    }
    // Only members losing access on more than one platform need the shortcut.
    return [...groups].filter(([, removals]) => removals.length > 1)
  }, [actions])
  if (byMember.length === 0) return null
  return (
    <ul aria-label="Members whose access is being removed" className="flex flex-col divide-y rounded-md border">
      {byMember.map(([memberId, removals]) => {
        const name = members.get(memberId)?.Name?.trim() || removals[0].identifier.split('|')[0]
        const platforms = [...new Set(removals.map((removal) => platformName(removal.platform_id)))].join(', ')
        const isBusy = removals.some((removal) => busy.has(removal.id))
        return (
          <li key={memberId} className="flex flex-col gap-2 px-3 py-2 sm:flex-row sm:items-center sm:justify-between">
            <span className="min-w-0 text-sm">
              <span className="font-medium">{name}</span>
              <span className="text-muted-foreground"> loses access on {platforms}</span>
            </span>
            <Button variant="outline" size="xs" disabled={isBusy} onClick={() => approveAll(memberId, removals)} className="self-start sm:self-auto">
              {isBusy ? <Spinner data-icon="inline-start" /> : <UserMinusIcon aria-hidden />}Approve all {removals.length}
            </Button>
          </li>
        )
      })}
    </ul>
  )
}

function StatusCell({ action }: { action: PlannedAction }) {
  if (action.status === 'approved') return <Badge variant="secondary" className="text-success">Approved</Badge>
  if (action.status === 'open') return <Badge variant="outline">By hand</Badge>
  return <Badge variant="outline" className="text-muted-foreground">Needs approval</Badge>
}

function PendingChanges({ actions, members, busy, selectedIds, setSelectedIds, decide, complete }: {
  actions: PlannedAction[]
  members: MemberNames
  busy: ReadonlySet<string>
  selectedIds: ReadonlySet<string>
  setSelectedIds: (ids: ReadonlySet<string>) => void
  decide: (actions: PlannedAction[], decision: 'approve' | 'reject') => void
  complete: (action: PlannedAction) => void
}) {
  const selectable = actions.filter((action) => action.status === 'pending_approval' && action.approvalBlocked !== 'self_approval' && !busy.has(action.id))
  const selected = selectable.filter((action) => selectedIds.has(action.id))
  const allSelected = selectable.length > 0 && selected.length === selectable.length
  const toggle = (id: string, checked: boolean) => {
    const next = new Set(selectedIds)
    if (checked) next.add(id)
    else next.delete(id)
    setSelectedIds(next)
  }

  if (actions.length === 0) return <NothingHere title="Nothing to review" description="Plan changes on a platform to see them here." />
  return (
    <div className="flex flex-col gap-2">
      {selectable.length > 0 && (
        <div className="flex min-h-6 flex-wrap items-center justify-between gap-2">
          <span className="text-xs text-muted-foreground tabular-nums">
            {selected.length > 0 && `${selected.length} of ${selectable.length} selected`}
          </span>
          <div className="flex items-center gap-1.5">
            {selected.length > 0 && (
              <Button variant="ghost" size="xs" onClick={() => decide(selected, 'reject')}>
                <XIcon aria-hidden />Reject {selected.length}
              </Button>
            )}
            <Button
              size="xs"
              onClick={() => decide(selected.length > 0 ? selected : selectable, 'approve')}
            >
              <CheckIcon aria-hidden />{selected.length > 0 ? `Approve ${selected.length}` : 'Approve all'}
            </Button>
          </div>
        </div>
      )}
      <Table className="min-w-[44rem]" containerClassName="max-h-[32rem] rounded-md border">
        <TableHeader className="sticky top-0 z-10 bg-card">
          <TableRow>
            <TableHead scope="col" className="w-10">
              <Checkbox
                checked={allSelected}
                disabled={selectable.length === 0}
                onCheckedChange={(checked) => setSelectedIds(checked === true ? new Set(selectable.map((action) => action.id)) : new Set())}
                aria-label="Select every change waiting for approval"
              />
            </TableHead>
            <TableHead scope="col">Person</TableHead>
            <TableHead scope="col">Platform</TableHead>
            <TableHead scope="col">Change</TableHead>
            <TableHead scope="col">Status</TableHead>
            <TableHead scope="col"><span className="sr-only">Decision</span></TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {actions.map((action) => {
            const isBusy = busy.has(action.id)
            const selfBlocked = action.approvalBlocked === 'self_approval'
            const canSelect = action.status === 'pending_approval' && !selfBlocked && !isBusy
            const reasons = describeReasons(action)
            return (
              <TableRow key={action.id} data-state={canSelect && selectedIds.has(action.id) ? 'selected' : undefined} className={isBusy ? 'opacity-60' : undefined}>
                <TableCell className="w-10">
                  {action.status === 'pending_approval' && (
                    <Checkbox
                      checked={canSelect && selectedIds.has(action.id)}
                      disabled={!canSelect}
                      onCheckedChange={(checked) => toggle(action.id, checked === true)}
                      aria-label={`Select ${platformName(action.platform_id)} change for ${action.identifier.split('|')[0]}`}
                    />
                  )}
                </TableCell>
                <TableCell className="whitespace-normal"><ChangePerson action={action} members={members} /></TableCell>
                <TableCell>{platformName(action.platform_id)}</TableCell>
                <TableCell className="whitespace-normal">
                  <div className="flex flex-col gap-0.5">
                    <span className="text-muted-foreground">{describeChange(action)}</span>
                    {action.status === 'open' && MANUAL_INSTRUCTIONS[action.platform_id]
                      ? <span className="text-xs text-muted-foreground/70">{MANUAL_INSTRUCTIONS[action.platform_id]}</span>
                      : reasons && <span className="text-xs text-warning/80">{reasons}</span>}
                  </div>
                </TableCell>
                <TableCell><StatusCell action={action} /></TableCell>
                <TableCell className="text-right">
                  {action.status === 'pending_approval' && (
                    selfBlocked
                      ? <span className="text-xs text-muted-foreground">Another manager approves this</span>
                      : (
                        <div className="flex justify-end gap-1">
                          <Button size="xs" disabled={isBusy} onClick={() => decide([action], 'approve')}>
                            <CheckIcon aria-hidden />Approve
                          </Button>
                          <Button variant="ghost" size="icon-xs" disabled={isBusy} onClick={() => decide([action], 'reject')} aria-label="Reject" title="Reject">
                            <XIcon aria-hidden />
                          </Button>
                        </div>
                      )
                  )}
                  {action.status === 'open' && (
                    <Button variant="outline" size="xs" disabled={isBusy} onClick={() => complete(action)}>
                      {isBusy ? <Spinner data-icon="inline-start" /> : <CheckIcon aria-hidden />}Mark done
                    </Button>
                  )}
                </TableCell>
              </TableRow>
            )
          })}
        </TableBody>
      </Table>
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

/** Shows what running changes did; failures stay on screen until dismissed. */
function reportExecution(results: readonly ExecuteResponse[]) {
  const outcome = describeExecuteResult(results, platformName)
  if (outcome.ok) toast.success(outcome.message)
  else toast.error(outcome.message, { description: outcome.detail, duration: Infinity, closeButton: true })
}

/**
 * Every change waits for approval, and approved changes run only when a manager
 * presses Run. Opening the tab reloads everything.
 */
export function ChangesSection() {
  const dashboard = use(DashboardContext)
  const directory = dashboard?.membersDirectory
  const loadDirectory = directory?.load
  useEffect(() => { loadDirectory?.() }, [loadDirectory])
  const members = useMemo(() => new Map((directory?.members ?? []).map((member) => [member.id, member])), [directory?.members])

  const [data, setData] = useState<Loaded | null>(null)
  const [failure, setFailure] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState<ReadonlySet<string>>(() => new Set())
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(() => new Set())
  const [running, setRunning] = useState(false)
  const [processingQueue, setProcessingQueue] = useState(false)
  // Bumped after every write, so an expanded run log reads its changes again.
  const [revision, setRevision] = useState(0)

  const reload = useCallback(async ({ silent = false }: { silent?: boolean } = {}) => {
    if (!silent) setLoading(true)
    try {
      const [actions, interrupted, runs, queue] = await Promise.all([
        sendRunRequest<{ actions: PlannedAction[] }>(`/api/access-provisioning/actions?status=${PENDING_STATUSES}`),
        sendRunRequest<{ actions: PlannedAction[] }>('/api/access-provisioning/actions?status=failed&errorCode=interrupted'),
        sendRunRequest<{ runs: ProvisioningRun[] }>('/api/access-provisioning/runs'),
        sendRunRequest<LifecycleSummary>('/api/access-provisioning/lifecycle'),
      ])
      setData({ actions: actions.actions, interrupted: interrupted.actions, runs: runs.runs, queue })
      notifyRunsLoaded(runs.runs)
      setRevision((value) => value + 1)
      const waiting = new Set(actions.actions.filter((action) => action.status === 'pending_approval').map((action) => action.id))
      setSelectedIds((prev) => {
        const next = new Set([...prev].filter((id) => waiting.has(id)))
        return next.size === prev.size ? prev : next
      })
      setFailure(null)
    } catch (error) {
      if (!silent) setFailure(error instanceof Error ? error.message : 'Could not load changes.')
      else toast.error('Could not reload changes.')
    } finally {
      if (!silent) setLoading(false)
    }
  }, [])

  useEffect(() => {
    const reloadWhenOpened = () => { if (window.location.hash === '#changes') void reload() }
    reloadWhenOpened()
    window.addEventListener('hashchange', reloadWhenOpened)
    return () => window.removeEventListener('hashchange', reloadWhenOpened)
  }, [reload])

  /** Marks the changes busy while `work` runs, then reloads quietly. */
  const withBusy = async (ids: readonly string[], work: () => Promise<void>) => {
    if (ids.some((id) => busy.has(id))) return
    setBusy((prev) => new Set([...prev, ...ids]))
    try {
      await work()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'The request failed.')
    } finally {
      setBusy((prev) => new Set([...prev].filter((id) => !ids.includes(id))))
      await reload({ silent: true })
    }
  }

  const decide = (actions: PlannedAction[], decision: 'approve' | 'reject') => {
    const ids = actions.map((action) => action.id)
    void withBusy(ids, async () => {
      if (ids.length === 1) {
        await sendRunRequest(`/api/access-provisioning/actions/${ids[0]}/decision`, { method: 'POST', body: { decision } })
        toast.success(decision === 'approve' ? 'Approved. Press Run to make the change.' : 'Change rejected.')
        return
      }
      const result = await sendRunRequest<BatchDecideResponse>('/api/access-provisioning/actions/batch-decision', {
        method: 'POST',
        body: { actionIds: ids, decision },
      })
      const outcome = describeBatchDecisionResult(decision, ids.length, result)
      if (outcome.ok) toast.success(outcome.message)
      else toast.error(outcome.message)
    })
  }

  const approveMemberAll = (memberId: number, removals: PlannedAction[]) => {
    void withBusy(removals.map((removal) => removal.id), async () => {
      const result = await sendRunRequest<ApproveMemberResponse>(`/api/access-provisioning/members/${memberId}/approve-revokes`, { method: 'POST', body: {} })
      if (result.approved === 0) toast.error('None of the removals could be approved.')
      else toast.success(`${result.approved} ${result.approved === 1 ? 'removal' : 'removals'} approved.`)
    })
  }

  const completeManual = (action: PlannedAction) => {
    void withBusy([action.id], async () => {
      await sendRunRequest(`/api/access-provisioning/actions/${action.id}/done`, { method: 'POST', body: {} })
      toast.success('Marked done.')
    })
  }

  /** Runs the given runs one after another; each runs only its approved changes. */
  const executeRuns = async (runIds: readonly string[]) => {
    if (running || runIds.length === 0) return
    setRunning(true)
    const results: ExecuteResponse[] = []
    try {
      for (const runId of runIds) {
        const result = await sendRunRequest<ExecuteResponse>(`/api/access-provisioning/runs/${runId}/execute`, { method: 'POST' })
        if (result.run) notifyRunsLoaded([result.run])
        results.push(result)
      }
    } catch (error) {
      toast.error('A run could not start.', { description: error instanceof Error ? error.message : undefined, duration: Infinity, closeButton: true })
    } finally {
      if (results.length > 0) {
        reportExecution(results)
        notifyChangesRan()
      }
      setRunning(false)
      await reload({ silent: true })
    }
  }

  const cancelRun = async (run: ProvisioningRun) => {
    try {
      const result = await sendRunRequest<{ run: ProvisioningRun; interruptedActions: number }>(`/api/access-provisioning/runs/${run.id}/cancel`, { method: 'POST', body: {} })
      if (result.run) notifyRunsLoaded([result.run])
      toast.success(result.interruptedActions > 0
        ? `Run cancelled. Check ${result.interruptedActions} interrupted ${result.interruptedActions === 1 ? 'change' : 'changes'} on the platform.`
        : 'Run cancelled.')
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'The request failed.')
    } finally {
      await reload({ silent: true })
    }
  }

  const processQueueNow = async () => {
    if (processingQueue) return
    setProcessingQueue(true)
    try {
      const result = await sendRunRequest<ProcessResponse>('/api/access-provisioning/lifecycle/process', { method: 'POST', body: {} })
      toast.success(describeProcessResult(result))
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'The request failed.')
    } finally {
      setProcessingQueue(false)
      await reload({ silent: true })
    }
  }

  const approved = data?.actions.filter((action) => action.status === 'approved') ?? []
  const waitingCount = data?.actions.filter((action) => action.status === 'pending_approval').length ?? 0
  const manualCount = data?.actions.filter((action) => action.status === 'open').length ?? 0
  // Runs that are still open and hold approved changes; executing runs them all.
  const runnable = [...new Set(approved.map((action) => action.run_id))]
    .filter((runId) => data?.runs.some((run) => run.id === runId && run.status === 'planned') ?? false)
  const approvedRunnable = approved.filter((action) => runnable.includes(action.run_id)).length

  return (
    <section aria-labelledby="changes-heading" className="flex flex-col gap-6">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h3 id="changes-heading" className="text-xl font-semibold tracking-tight">Changes</h3>
        <div className="flex items-center gap-2">
          {data && data.queue.pending > 0 && (
            <Button
              variant="outline"
              size="sm"
              disabled={data.queue.ready === 0 || processingQueue}
              onClick={() => void processQueueNow()}
              title={data.queue.ready === 0 ? 'Member changes settle for a few minutes first; they are also processed every 15 minutes.' : 'Plan the queued member changes now.'}
            >
              {processingQueue ? <Spinner data-icon="inline-start" /> : <WorkflowIcon aria-hidden />}
              {data.queue.pending} member {data.queue.pending === 1 ? 'change' : 'changes'} queued
            </Button>
          )}
          <Button variant="outline" size="icon-sm" disabled={loading} onClick={() => void reload()} aria-label="Refresh changes" title="Refresh">
            <RefreshCwIcon aria-hidden className={loading ? 'animate-spin' : undefined} />
          </Button>
        </div>
      </header>
      {failure && <Alert variant="destructive"><AlertDescription>{failure}</AlertDescription></Alert>}
      {!data && loading && <Skeleton className="h-40 w-full" />}
      {data && (
        <>
          <Card>
            <CardHeader>
              <CardTitle><h4>To review</h4></CardTitle>
              <CardDescription>
                {[
                  `${waitingCount} waiting for approval`,
                  `${approvedRunnable} approved`,
                  ...(manualCount > 0 ? [`${manualCount} by hand`] : []),
                ].join(' · ')}
              </CardDescription>
              <CardAction>
                <Button size="lg" className="px-4" disabled={approvedRunnable === 0 || running} onClick={() => void executeRuns(runnable)}>
                  {running ? <Spinner data-icon="inline-start" /> : <PlayIcon data-icon="inline-start" aria-hidden />}
                  Run approved{approvedRunnable > 0 ? ` (${approvedRunnable})` : ''}
                </Button>
              </CardAction>
            </CardHeader>
            <CardContent className="flex flex-col gap-3">
              <LeavingMembers actions={data.actions} members={members} busy={busy} approveAll={approveMemberAll} />
              <PendingChanges
                actions={data.actions}
                members={members}
                busy={busy}
                selectedIds={selectedIds}
                setSelectedIds={setSelectedIds}
                decide={decide}
                complete={completeManual}
              />
            </CardContent>
          </Card>
          {data.interrupted.length > 0 && (
            <Card>
              <CardHeader>
                <CardTitle><h4>Interrupted changes</h4></CardTitle>
                <CardDescription>{INTERRUPTED_MESSAGE}</CardDescription>
              </CardHeader>
              <CardContent>
                <InterruptedChanges actions={data.interrupted} members={members} />
              </CardContent>
            </Card>
          )}
          <Card>
            <CardHeader>
              <CardTitle><h4>Recent runs</h4></CardTitle>
            </CardHeader>
            <CardContent>
              <RecentRuns
                runs={data.runs}
                members={members}
                revision={revision}
                running={running}
                execute={(run) => void executeRuns([run.id])}
                cancel={(run) => void cancelRun(run)}
              />
            </CardContent>
          </Card>
        </>
      )}
    </section>
  )
}
