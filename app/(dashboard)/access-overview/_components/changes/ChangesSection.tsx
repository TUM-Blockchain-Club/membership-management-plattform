'use client'

import { use, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { RefreshCwIcon, WorkflowIcon } from 'lucide-react'
import { toast } from 'sonner'
import { DashboardContext } from '@/app/(dashboard)/_shell/DashboardContext'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import {
  INTERRUPTED_MESSAGE,
  LIFECYCLE_SETTLE_MINUTES,
  describeBatchDecisionResult,
  describeProcessResult,
  sendRunRequest,
  type ApproveMemberResponse,
  type BatchDecideResponse,
  type CancelResponse,
  type ExecuteResponse,
  type LifecycleSummary,
  type PlannedAction,
  type ProcessResponse,
  type ProvisioningRun,
} from '@/lib/accessProvisioningRuns'
import { notifyRunsLoaded } from '../runEvents'
import { PendingActionKind, WaitingForApproval, LeavingMembers, ManualTasks, InterruptedChanges } from './ChangeLists'
import { RecentRuns } from './RecentRuns'

type Loaded = {
  actions: PlannedAction[]
  interrupted: PlannedAction[]
  queue: LifecycleSummary
  runs: ProvisioningRun[]
}

/** Approvals, manual tasks and recent runs. Opening the tab reloads them. */
export function ChangesSection() {
  const dashboard = use(DashboardContext)
  const directory = dashboard?.membersDirectory
  const loadDirectory = directory?.load
  useEffect(() => {
    loadDirectory?.()
  }, [loadDirectory])
  const members = useMemo(
    () => new Map((directory?.members ?? []).map((member) => [member.id, member])),
    [directory?.members],
  )

  const [data, setData] = useState<Loaded | null>(null)
  const [failure, setFailure] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [processingQueue, setProcessingQueue] = useState(false)
  const [pendingActions, setPendingActions] = useState<ReadonlyMap<string, PendingActionKind>>(() => new Map())
  const [pendingMembers, setPendingMembers] = useState<ReadonlySet<number>>(() => new Set())
  const [pendingRuns, setPendingRuns] = useState<ReadonlySet<string>>(() => new Set())
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(() => new Set())

  const actionTokensRef = useRef<Map<string, Map<symbol, PendingActionKind>>>(new Map())
  const memberTokensRef = useRef<Map<number, Set<symbol>>>(new Map())
  const runTokensRef = useRef<Map<string, Set<symbol>>>(new Map())
  const inFlightCountRef = useRef(0)
  const mutationEpochRef = useRef(0)
  const reloadSeqRef = useRef(0)

  const syncPendingActions = useCallback(() => {
    const next = new Map<string, PendingActionKind>()
    for (const [id, tokens] of actionTokensRef.current) {
      let kind: PendingActionKind | undefined
      for (const value of tokens.values()) kind = value
      if (kind) next.set(id, kind)
    }
    setPendingActions(next)
  }, [])

  const addActionTokens = useCallback(
    (ids: readonly string[], token: symbol, kind: PendingActionKind) => {
      for (const id of ids) {
        let tokens = actionTokensRef.current.get(id)
        if (!tokens) {
          tokens = new Map()
          actionTokensRef.current.set(id, tokens)
        }
        tokens.set(token, kind)
      }
      syncPendingActions()
    },
    [syncPendingActions],
  )

  const removeActionTokens = useCallback(
    (ids: readonly string[], token: symbol) => {
      for (const id of ids) {
        const tokens = actionTokensRef.current.get(id)
        if (!tokens) continue
        tokens.delete(token)
        if (tokens.size === 0) actionTokensRef.current.delete(id)
      }
      syncPendingActions()
    },
    [syncPendingActions],
  )

  const addMemberToken = useCallback((memberId: number, token: symbol) => {
    let tokens = memberTokensRef.current.get(memberId)
    if (!tokens) {
      tokens = new Set()
      memberTokensRef.current.set(memberId, tokens)
    }
    tokens.add(token)
    setPendingMembers(new Set(memberTokensRef.current.keys()))
  }, [])

  const removeMemberToken = useCallback((memberId: number, token: symbol) => {
    const tokens = memberTokensRef.current.get(memberId)
    if (!tokens) return
    tokens.delete(token)
    if (tokens.size === 0) memberTokensRef.current.delete(memberId)
    setPendingMembers(new Set(memberTokensRef.current.keys()))
  }, [])

  const addRunToken = useCallback((runId: string, token: symbol) => {
    let tokens = runTokensRef.current.get(runId)
    if (!tokens) {
      tokens = new Set()
      runTokensRef.current.set(runId, tokens)
    }
    tokens.add(token)
    setPendingRuns(new Set(runTokensRef.current.keys()))
  }, [])

  const removeRunToken = useCallback((runId: string, token: symbol) => {
    const tokens = runTokensRef.current.get(runId)
    if (!tokens) return
    tokens.delete(token)
    if (tokens.size === 0) runTokensRef.current.delete(runId)
    setPendingRuns(new Set(runTokensRef.current.keys()))
  }, [])

  const unselectIds = useCallback((ids: Iterable<string>) => {
    const toRemove = new Set(ids)
    if (toRemove.size === 0) return
    setSelectedIds((prev) => {
      let changed = false
      for (const id of toRemove) {
        if (prev.has(id)) {
          changed = true
          break
        }
      }
      if (!changed) return prev
      const next = new Set(prev)
      for (const id of toRemove) next.delete(id)
      return next
    })
  }, [])

  const removeActionsLocally = useCallback(
    (ids: ReadonlySet<string>) => {
      if (ids.size === 0) return
      setData((prev) => (prev ? { ...prev, actions: prev.actions.filter((action) => !ids.has(action.id)) } : prev))
      unselectIds(ids)
    },
    [unselectIds],
  )

  const reload = useCallback(async ({ silent = false }: { silent?: boolean } = {}) => {
    const seq = ++reloadSeqRef.current
    const epoch = mutationEpochRef.current
    if (!silent) setLoading(true)
    try {
      const [actions, interrupted, runs, queue] = await Promise.all([
        sendRunRequest<{ actions: PlannedAction[] }>('/api/access-provisioning/actions?status=pending_approval,open'),
        sendRunRequest<{ actions: PlannedAction[] }>(
          '/api/access-provisioning/actions?status=failed&errorCode=interrupted',
        ),
        sendRunRequest<{ runs: ProvisioningRun[] }>('/api/access-provisioning/runs'),
        sendRunRequest<LifecycleSummary>('/api/access-provisioning/lifecycle'),
      ])
      if (seq !== reloadSeqRef.current) return
      if (silent && epoch !== mutationEpochRef.current) return
      const validWaitingIds = new Set(
        actions.actions
          .filter((action) => action.status === 'pending_approval' && action.approvalBlocked !== 'self_approval')
          .map((action) => action.id),
      )
      setData({ actions: actions.actions, interrupted: interrupted.actions, runs: runs.runs, queue })
      notifyRunsLoaded(runs.runs)
      setSelectedIds((prev) => {
        if (prev.size === 0) return prev
        const next = new Set([...prev].filter((id) => validWaitingIds.has(id)))
        return next.size === prev.size ? prev : next
      })
      setFailure(null)
    } catch (error) {
      if (!silent && seq === reloadSeqRef.current) {
        setFailure(error instanceof Error ? error.message : 'Could not load changes.')
      }
    } finally {
      if (!silent && seq === reloadSeqRef.current) setLoading(false)
    }
  }, [])

  useEffect(() => {
    const reloadWhenOpened = () => {
      if (window.location.hash === '#changes') void reload()
    }
    reloadWhenOpened()
    window.addEventListener('hashchange', reloadWhenOpened)
    return () => window.removeEventListener('hashchange', reloadWhenOpened)
  }, [reload])

  const beginConcurrentMutation = () => {
    inFlightCountRef.current += 1
    mutationEpochRef.current += 1
  }

  const endConcurrentMutation = () => {
    inFlightCountRef.current = Math.max(0, inFlightCountRef.current - 1)
    if (inFlightCountRef.current === 0) void reload({ silent: true })
  }

  const decideOne = async (action: PlannedAction, decision: 'approve' | 'reject') => {
    if (actionTokensRef.current.has(action.id)) return
    const token = Symbol()
    addActionTokens([action.id], token, decision)
    unselectIds([action.id])
    beginConcurrentMutation()
    try {
      await sendRunRequest(`/api/access-provisioning/actions/${action.id}/decision`, {
        method: 'POST',
        body: { decision },
      })
      removeActionsLocally(new Set([action.id]))
      mutationEpochRef.current += 1
      toast.success(decision === 'approve' ? 'Change approved.' : 'Change rejected.')
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'The request failed.')
    } finally {
      removeActionTokens([action.id], token)
      endConcurrentMutation()
    }
  }

  const approveMemberAll = async (memberId: number, removals: PlannedAction[]) => {
    if (memberTokensRef.current.has(memberId)) return
    const targetIds = removals.map((removal) => removal.id)
    const token = Symbol()
    addMemberToken(memberId, token)
    addActionTokens(targetIds, token, 'approve')
    unselectIds(targetIds)
    beginConcurrentMutation()
    try {
      const result = await sendRunRequest<ApproveMemberResponse>(
        `/api/access-provisioning/members/${memberId}/approve-revokes`,
        {
          method: 'POST',
          body: {},
        },
      )
      const refusedIds = new Set(result.refused.map((item) => item.id))
      if (result.approved > 0) {
        removeActionsLocally(new Set(targetIds.filter((id) => !refusedIds.has(id))))
      }
      mutationEpochRef.current += 1
      if (result.approved === 0 && result.refused.length > 0) {
        toast.error('None of the removals could be approved.')
      } else if (result.approved === removals.length) {
        toast.success(`${result.approved} ${result.approved === 1 ? 'removal' : 'removals'} approved.`)
      } else {
        toast.success(`${result.approved} of ${removals.length} removals approved; the others changed meanwhile.`)
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'The request failed.')
    } finally {
      removeMemberToken(memberId, token)
      removeActionTokens(targetIds, token)
      endConcurrentMutation()
    }
  }

  const approveSelected = async (selected: PlannedAction[]) => {
    const ids = selected.map((action) => action.id).filter((id) => !actionTokensRef.current.has(id))
    if (ids.length === 0) return
    const token = Symbol()
    addActionTokens(ids, token, 'approve')
    unselectIds(ids)
    beginConcurrentMutation()
    try {
      const result = await sendRunRequest<BatchDecideResponse>('/api/access-provisioning/actions/batch-decision', {
        method: 'POST',
        body: { actionIds: ids, decision: 'approve' },
      })
      removeActionsLocally(new Set(result.decidedIds))
      mutationEpochRef.current += 1
      const outcome = describeBatchDecisionResult('approve', ids.length, result)
      if (outcome.ok) toast.success(outcome.message)
      else toast.error(outcome.message)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'The request failed.')
    } finally {
      removeActionTokens(ids, token)
      endConcurrentMutation()
    }
  }

  const completeManual = async (action: PlannedAction) => {
    if (actionTokensRef.current.has(action.id)) return
    const token = Symbol()
    addActionTokens([action.id], token, 'done')
    beginConcurrentMutation()
    try {
      await sendRunRequest(`/api/access-provisioning/actions/${action.id}/done`, { method: 'POST', body: {} })
      removeActionsLocally(new Set([action.id]))
      mutationEpochRef.current += 1
      toast.success('Task marked done.')
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'The request failed.')
    } finally {
      removeActionTokens([action.id], token)
      endConcurrentMutation()
    }
  }

  const processQueueNow = async () => {
    if (processingQueue) return
    setProcessingQueue(true)
    try {
      const result = await sendRunRequest<ProcessResponse>('/api/access-provisioning/lifecycle/process', {
        method: 'POST',
        body: {},
      })
      toast.success(describeProcessResult(result))
      await reload()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'The request failed.')
    } finally {
      setProcessingQueue(false)
    }
  }

  const mutateRun = async <T extends { run?: ProvisioningRun | null }>(
    run: ProvisioningRun,
    url: string,
    success: (result: T) => string,
  ) => {
    if (runTokensRef.current.has(run.id)) return
    const token = Symbol()
    addRunToken(run.id, token)
    try {
      const result = await sendRunRequest<T>(url, { method: 'POST', body: {} })
      if (result.run) notifyRunsLoaded([result.run])
      toast.success(success(result))
      await reload()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'The request failed.')
    } finally {
      removeRunToken(run.id, token)
    }
  }

  const toggleSelect = useCallback((actionId: string, checked: boolean) => {
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (checked) next.add(actionId)
      else next.delete(actionId)
      return next
    })
  }, [])

  const toggleSelectAll = useCallback((ids: string[], checked: boolean) => {
    setSelectedIds((prev) => {
      const next = new Set(prev)
      for (const id of ids) {
        if (checked) next.add(id)
        else next.delete(id)
      }
      return next
    })
  }, [])

  const clearSelection = useCallback(() => setSelectedIds(new Set()), [])

  const waiting = useMemo(() => data?.actions.filter((action) => action.status === 'pending_approval') ?? [], [data])
  const manual = useMemo(() => data?.actions.filter((action) => action.status === 'open') ?? [], [data])
  const runsWithPendingActions = useMemo(() => {
    const runIds = new Set<string>()
    for (const action of data?.actions ?? []) {
      if (pendingActions.has(action.id)) runIds.add(action.run_id)
    }
    return runIds
  }, [data, pendingActions])

  return (
    <section aria-labelledby="changes-heading" className="flex flex-col gap-6">
      <header className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex flex-col gap-2">
          <h3 id="changes-heading" className="text-xl font-semibold tracking-tight">
            Changes
          </h3>
          <p className="text-sm text-muted-foreground">
            Planned platform changes. Member changes (joining, leaving, a new role) are planned here automatically. Safe
            changes run automatically; removals and privileged access wait for a manager.
          </p>
        </div>
        <div className="flex flex-col items-start gap-2 sm:items-end">
          <div className="flex gap-2">
            <Button
              size="sm"
              disabled={!data || data.queue.ready === 0 || processingQueue}
              aria-busy={processingQueue}
              onClick={() => void processQueueNow()}
            >
              {processingQueue ? <Spinner data-icon="inline-start" /> : <WorkflowIcon aria-hidden />}
              Process now{data && data.queue.ready > 0 ? ` (${data.queue.ready})` : ''}
            </Button>
            <Button variant="outline" size="sm" disabled={loading} onClick={() => void reload()}>
              <RefreshCwIcon aria-hidden className={loading ? 'animate-spin' : undefined} />
              Refresh
            </Button>
          </div>
          {data && (
            <p className="text-xs text-muted-foreground sm:text-right">
              {data.queue.pending === 0
                ? 'No member changes waiting. They are also processed every 15 minutes.'
                : `${data.queue.pending} member ${data.queue.pending === 1 ? 'change' : 'changes'} queued${data.queue.waiting > 0 ? `, ${data.queue.waiting} settling for up to ${LIFECYCLE_SETTLE_MINUTES} minutes` : ''}. Processed every 15 minutes.`}
            </p>
          )}
        </div>
      </header>
      {failure && (
        <Alert variant="destructive">
          <AlertDescription>{failure}</AlertDescription>
        </Alert>
      )}
      {!data && loading && <Skeleton className="h-40 w-full" />}
      {data && (
        <>
          <Card>
            <CardHeader>
              <CardTitle>
                <h4>Waiting for approval</h4>
              </CardTitle>
              <CardDescription>
                {waiting.length} {waiting.length === 1 ? 'change' : 'changes'}. Approved changes run the next time their
                run is started.
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-4">
              <LeavingMembers
                actions={waiting}
                members={members}
                pendingMembers={pendingMembers}
                approveAll={(memberId, removals) => void approveMemberAll(memberId, removals)}
              />
              <WaitingForApproval
                actions={waiting}
                members={members}
                pendingActions={pendingActions}
                selectedIds={selectedIds}
                onToggleSelect={toggleSelect}
                onToggleSelectAll={toggleSelectAll}
                onClearSelection={clearSelection}
                decide={(action, decision) => void decideOne(action, decision)}
                approveSelected={(selected) => void approveSelected(selected)}
              />
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>
                <h4>Manual tasks</h4>
              </CardTitle>
              <CardDescription>Make these changes on the platform yourself, then mark them done.</CardDescription>
            </CardHeader>
            <CardContent>
              <ManualTasks
                actions={manual}
                members={members}
                pendingActions={pendingActions}
                complete={(action) => void completeManual(action)}
              />
            </CardContent>
          </Card>
          {data.interrupted.length > 0 && (
            <Card>
              <CardHeader>
                <CardTitle>
                  <h4>Interrupted changes</h4>
                </CardTitle>
                <CardDescription>
                  {INTERRUPTED_MESSAGE} Then plan the platform again: a plan shows whether the change is still needed.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <InterruptedChanges actions={data.interrupted} members={members} />
              </CardContent>
            </Card>
          )}
          <Card>
            <CardHeader>
              <CardTitle>
                <h4>Recent runs</h4>
              </CardTitle>
              <CardDescription>
                The last 20 plans. Run starts a run&apos;s approved changes; cancelling a run cancels its changes that
                have not run.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <RecentRuns
                runs={data.runs}
                pendingRuns={pendingRuns}
                runsWithPendingActions={runsWithPendingActions}
                execute={(run) =>
                  void mutateRun<ExecuteResponse>(
                    run,
                    `/api/access-provisioning/runs/${run.id}/execute`,
                    (result) => `${result.succeeded} done, ${result.failed} failed, ${result.skipped} skipped.`,
                  )
                }
                cancel={(run) =>
                  void mutateRun<CancelResponse>(run, `/api/access-provisioning/runs/${run.id}/cancel`, (result) =>
                    result.interruptedActions > 0
                      ? `Run cancelled. ${result.interruptedActions} interrupted ${result.interruptedActions === 1 ? 'change' : 'changes'}: check on the platform by hand.`
                      : 'Run cancelled.',
                  )
                }
              />
            </CardContent>
          </Card>
        </>
      )}
    </section>
  )
}
