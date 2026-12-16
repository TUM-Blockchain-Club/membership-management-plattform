'use client'

import { use, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { CheckIcon, CircleCheckIcon, PlayIcon, RefreshCwIcon, UserMinusIcon, WorkflowIcon, XIcon } from 'lucide-react'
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
import { Checkbox } from '@/components/ui/checkbox'
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import {
  INTERRUPTED_MESSAGE,
  LIFECYCLE_SETTLE_MINUTES,
  MANUAL_INSTRUCTIONS,
  RUN_STATUS_LABELS,
  RUN_TRIGGER_LABELS,
  WRITE_BLOCK_MESSAGES,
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
  type WriteBlock,
} from '@/lib/accessProvisioningRuns'
import { formatCheckTime } from '../loadAccessData'
import { notifyRunsLoaded } from '../runEvents'
import { ChangePerson, describeChange, describeReasons, platformName, type MemberNames } from './changeDisplay'

type Loaded = {
  actions: PlannedAction[]
  interrupted: PlannedAction[]
  queue: LifecycleSummary
  runs: ProvisioningRun[]
  writeStatus: Record<string, WriteBlock | null>
}

type PendingActionKind = 'approve' | 'reject' | 'done'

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

function personLabelFor(action: PlannedAction, members: MemberNames) {
  const name = action.member_id === null ? null : members.get(action.member_id)?.Name?.trim() || null
  return name ?? action.identifier.split('|')[0]
}

function WaitingForApproval({
  actions,
  members,
  pendingActions,
  selectedIds,
  onToggleSelect,
  onToggleSelectAll,
  onClearSelection,
  decide,
  approveSelected,
}: {
  actions: PlannedAction[]
  members: MemberNames
  pendingActions: ReadonlyMap<string, PendingActionKind>
  selectedIds: ReadonlySet<string>
  onToggleSelect: (actionId: string, checked: boolean) => void
  onToggleSelectAll: (ids: string[], checked: boolean) => void
  onClearSelection: () => void
  decide: (action: PlannedAction, decision: 'approve' | 'reject') => void
  approveSelected: (selected: PlannedAction[]) => void
}) {
  const selectableActions = useMemo(
    () => actions.filter((action) => action.approvalBlocked !== 'self_approval' && !pendingActions.has(action.id)),
    [actions, pendingActions],
  )
  const selectedActions = useMemo(
    () => selectableActions.filter((action) => selectedIds.has(action.id)),
    [selectableActions, selectedIds],
  )
  const allSelected = selectableActions.length > 0 && selectedActions.length === selectableActions.length

  if (actions.length === 0) return <NothingHere title="Nothing is waiting" description="Revokes and privileged changes appear here after a plan." />
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs text-muted-foreground tabular-nums">
          {selectedActions.length === 0
            ? 'Select changes to approve in a batch.'
            : `${selectedActions.length} of ${selectableActions.length} selected`}
        </span>
        <div className="flex items-center gap-2">
          {selectedActions.length > 0 && (
            <Button variant="ghost" size="xs" onClick={onClearSelection}>
              Clear
            </Button>
          )}
          <Button
            size="xs"
            disabled={selectedActions.length === 0}
            onClick={() => approveSelected(selectedActions)}
          >
            <CheckIcon aria-hidden />
            Approve selected{selectedActions.length > 0 ? ` (${selectedActions.length})` : ''}
          </Button>
        </div>
      </div>
      <Table className="min-w-[42rem]" containerClassName="max-h-[28rem] rounded-md border">
        <TableHeader className="sticky top-0 z-10 bg-card">
          <TableRow>
            <TableHead scope="col" className="w-10">
              <Checkbox
                checked={allSelected}
                disabled={selectableActions.length === 0}
                onCheckedChange={(checked) => onToggleSelectAll(selectableActions.map((action) => action.id), checked === true)}
                aria-label="Select all approvable changes"
              />
            </TableHead>
            <TableHead scope="col">Person</TableHead>
            <TableHead scope="col">Platform</TableHead>
            <TableHead scope="col">Change</TableHead>
            <TableHead scope="col">Why approval</TableHead>
            <TableHead scope="col"><span className="sr-only">Decision</span></TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {actions.map((action) => {
            const rowPending = pendingActions.get(action.id)
            const isSelfBlocked = action.approvalBlocked === 'self_approval'
            const isSelected = !rowPending && !isSelfBlocked && selectedIds.has(action.id)
            return (
              <TableRow
                key={action.id}
                data-state={isSelected ? 'selected' : undefined}
                className={rowPending ? 'opacity-60' : undefined}
              >
                <TableCell className="w-10">
                  <Checkbox
                    checked={isSelected}
                    disabled={Boolean(rowPending) || isSelfBlocked}
                    onCheckedChange={(checked) => onToggleSelect(action.id, checked === true)}
                    aria-label={`Select ${platformName(action.platform_id)} change for ${personLabelFor(action, members)}`}
                  />
                </TableCell>
                <TableCell className="whitespace-normal"><ChangePerson action={action} members={members} /></TableCell>
                <TableCell>{platformName(action.platform_id)}</TableCell>
                <TableCell className="whitespace-normal text-muted-foreground">{describeChange(action)}</TableCell>
                <TableCell className="whitespace-normal text-xs text-muted-foreground">{describeReasons(action)}</TableCell>
                <TableCell className="text-right">
                  <div className="flex flex-col items-end gap-1">
                    <div className="flex gap-1">
                      <Button
                        size="xs"
                        disabled={Boolean(rowPending) || isSelfBlocked}
                        aria-busy={rowPending === 'approve'}
                        onClick={() => decide(action, 'approve')}
                      >
                        {rowPending === 'approve' ? <Spinner data-icon="inline-start" /> : <CheckIcon aria-hidden />}Approve
                      </Button>
                      <Button
                        variant="outline"
                        size="xs"
                        disabled={Boolean(rowPending)}
                        aria-busy={rowPending === 'reject'}
                        onClick={() => decide(action, 'reject')}
                      >
                        {rowPending === 'reject' ? <Spinner data-icon="inline-start" /> : <XIcon aria-hidden />}Reject
                      </Button>
                    </div>
                    {isSelfBlocked && (
                      <span className="text-xs text-muted-foreground">Another manager must approve your own access.</span>
                    )}
                  </div>
                </TableCell>
              </TableRow>
            )
          })}
        </TableBody>
      </Table>
    </div>
  )
}

/** Members with removals waiting, usually because they left. One click approves them all. */
function LeavingMembers({ actions, members, pendingMembers, approveAll }: {
  actions: PlannedAction[]
  members: MemberNames
  pendingMembers: ReadonlySet<number>
  approveAll: (memberId: number, removals: PlannedAction[]) => void
}) {
  const byMember = useMemo(() => {
    const groups = new Map<number, PlannedAction[]>()
    for (const action of actions) {
      if (action.action !== 'revoke' || action.member_id === null) continue
      groups.set(action.member_id, [...(groups.get(action.member_id) ?? []), action])
    }
    return [...groups]
  }, [actions])
  if (byMember.length === 0) return null
  return (
    <section aria-label="Members whose access is being removed" className="flex flex-col gap-2">
      <h5 className="text-sm font-medium">Removals by member</h5>
      <ul className="flex flex-col divide-y rounded-md border">
        {byMember.map(([memberId, removals]) => {
          const name = members.get(memberId)?.Name?.trim() || removals[0].identifier.split('|')[0]
          const platforms = [...new Set(removals.map((removal) => platformName(removal.platform_id)))].join(', ')
          const isPending = pendingMembers.has(memberId)
          return (
            <li key={memberId} className="flex flex-col gap-2 p-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex min-w-0 flex-col">
                <span className="font-medium break-words">{name}</span>
                <span className="text-xs text-muted-foreground">{removals.length} {removals.length === 1 ? 'removal' : 'removals'}: {platforms}</span>
              </div>
              <Button
                variant="outline"
                size="xs"
                disabled={isPending}
                aria-busy={isPending}
                onClick={() => approveAll(memberId, removals)}
                className="self-start sm:self-auto"
              >
                {isPending ? <Spinner data-icon="inline-start" /> : <UserMinusIcon aria-hidden />}Approve all for this member
              </Button>
            </li>
          )
        })}
      </ul>
    </section>
  )
}

function ManualTasks({ actions, members, pendingActions, complete }: {
  actions: PlannedAction[]
  members: MemberNames
  pendingActions: ReadonlyMap<string, PendingActionKind>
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
              {tasks.map((task) => {
                const isPending = pendingActions.has(task.id)
                return (
                  <TableRow key={task.id} className={isPending ? 'opacity-60' : undefined}>
                    <TableCell className="whitespace-normal"><ChangePerson action={task} members={members} /></TableCell>
                    <TableCell className="whitespace-normal text-muted-foreground">{describeChange(task)}</TableCell>
                    <TableCell className="text-right">
                      <Button variant="outline" size="xs" disabled={isPending} aria-busy={isPending} onClick={() => complete(task)}>
                        {isPending ? <Spinner data-icon="inline-start" /> : <CheckIcon aria-hidden />}Mark done
                      </Button>
                    </TableCell>
                  </TableRow>
                )
              })}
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

function CancelRunButton({ run, disabled, cancel }: { run: ProvisioningRun; disabled: boolean; cancel: (run: ProvisioningRun) => void }) {
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button variant="outline" size="xs" disabled={disabled}>Cancel<span className="sr-only"> run</span></Button>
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

function RecentRuns({ runs, pendingRuns, runsWithPendingActions, writesOff, cancel, execute }: {
  runs: ProvisioningRun[]
  pendingRuns: ReadonlySet<string>
  runsWithPendingActions: ReadonlySet<string>
  writesOff: boolean
  cancel: (run: ProvisioningRun) => void
  execute: (run: ProvisioningRun) => void
}) {
  if (runs.length === 0) return <NothingHere title="No runs yet" description="Plan changes on a platform card to start one." />
  return (
    <Table className="min-w-[40rem]" containerClassName="rounded-md border">
      <TableHeader>
        <TableRow>
          <TableHead scope="col">Planned</TableHead>
          <TableHead scope="col">From</TableHead>
          <TableHead scope="col">Platforms</TableHead>
          <TableHead scope="col">Status</TableHead>
          <TableHead scope="col">Changes</TableHead>
          <TableHead scope="col">Results</TableHead>
          <TableHead scope="col"><span className="sr-only">Run or cancel</span></TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {runs.map((run) => {
          const isPending = pendingRuns.has(run.id)
          const waitingForApprovalSync = runsWithPendingActions.has(run.id)
          return (
            <TableRow key={run.id}>
              <TableCell>{formatCheckTime(run.created_at)}</TableCell>
              <TableCell className="text-muted-foreground">{RUN_TRIGGER_LABELS[run.trigger]}</TableCell>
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
                <div className="flex justify-end gap-1">
                  {run.status === 'planned' && (
                    <Button
                      size="xs"
                      disabled={isPending || waitingForApprovalSync || writesOff}
                      aria-busy={isPending}
                      title={writesOff ? 'Changes are switched off on this server.' : 'Runs the approved changes in this run.'}
                      onClick={() => execute(run)}
                    >
                      {isPending ? <Spinner data-icon="inline-start" /> : <PlayIcon aria-hidden />}Run<span className="sr-only"> approved changes</span>
                    </Button>
                  )}
                  {(run.status === 'planned' || run.stuck) && <CancelRunButton run={run} disabled={isPending} cancel={cancel} />}
                </div>
              </TableCell>
            </TableRow>
          )
        })}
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

  const addActionTokens = useCallback((ids: readonly string[], token: symbol, kind: PendingActionKind) => {
    for (const id of ids) {
      let tokens = actionTokensRef.current.get(id)
      if (!tokens) {
        tokens = new Map()
        actionTokensRef.current.set(id, tokens)
      }
      tokens.set(token, kind)
    }
    syncPendingActions()
  }, [syncPendingActions])

  const removeActionTokens = useCallback((ids: readonly string[], token: symbol) => {
    for (const id of ids) {
      const tokens = actionTokensRef.current.get(id)
      if (!tokens) continue
      tokens.delete(token)
      if (tokens.size === 0) actionTokensRef.current.delete(id)
    }
    syncPendingActions()
  }, [syncPendingActions])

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

  const removeActionsLocally = useCallback((ids: ReadonlySet<string>) => {
    if (ids.size === 0) return
    setData((prev) => (prev ? { ...prev, actions: prev.actions.filter((action) => !ids.has(action.id)) } : prev))
    unselectIds(ids)
  }, [unselectIds])

  const reload = useCallback(async ({ silent = false }: { silent?: boolean } = {}) => {
    const seq = ++reloadSeqRef.current
    const epoch = mutationEpochRef.current
    if (!silent) setLoading(true)
    try {
      const [actions, interrupted, runs, queue] = await Promise.all([
        sendRunRequest<{ actions: PlannedAction[]; writeStatus: Loaded['writeStatus'] }>('/api/access-provisioning/actions?status=pending_approval,open'),
        sendRunRequest<{ actions: PlannedAction[] }>('/api/access-provisioning/actions?status=failed&errorCode=interrupted'),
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
      setData({ actions: actions.actions, interrupted: interrupted.actions, runs: runs.runs, queue, writeStatus: actions.writeStatus })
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
    const reloadWhenOpened = () => { if (window.location.hash === '#changes') void reload() }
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
      await sendRunRequest(`/api/access-provisioning/actions/${action.id}/decision`, { method: 'POST', body: { decision } })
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
      const result = await sendRunRequest<ApproveMemberResponse>(`/api/access-provisioning/members/${memberId}/approve-revokes`, {
        method: 'POST',
        body: {},
      })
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
      const result = await sendRunRequest<ProcessResponse>('/api/access-provisioning/lifecycle/process', { method: 'POST', body: {} })
      toast.success(describeProcessResult(result))
      await reload()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'The request failed.')
    } finally {
      setProcessingQueue(false)
    }
  }

  const mutateRun = async <T extends { run?: ProvisioningRun | null }>(run: ProvisioningRun, url: string, success: (result: T) => string) => {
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
  const writesOff = data ? Object.values(data.writeStatus).every((block) => block === 'writes_disabled') : false

  return (
    <section aria-labelledby="changes-heading" className="flex flex-col gap-6">
      <header className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex flex-col gap-2">
          <h3 id="changes-heading" className="text-xl font-semibold tracking-tight">Changes</h3>
          <p className="text-sm text-muted-foreground">
            Planned platform changes. Member changes (joining, leaving, a new role) are planned here automatically. Safe
            changes run when the server allows it; removals and privileged access wait for a manager.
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
              <CardTitle><h4>Manual tasks</h4></CardTitle>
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
              <CardDescription>The last 20 plans. Run starts a run&apos;s approved changes; cancelling a run cancels its changes that have not run.</CardDescription>
            </CardHeader>
            <CardContent>
              <RecentRuns
                runs={data.runs}
                pendingRuns={pendingRuns}
                runsWithPendingActions={runsWithPendingActions}
                writesOff={writesOff}
                execute={(run) => void mutateRun<ExecuteResponse>(run, `/api/access-provisioning/runs/${run.id}/execute`, (result) =>
                  `${result.succeeded} done, ${result.failed} failed, ${result.skipped} skipped.`)}
                cancel={(run) => void mutateRun<CancelResponse>(run, `/api/access-provisioning/runs/${run.id}/cancel`, (result) =>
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
