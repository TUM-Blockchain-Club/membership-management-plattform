'use client'

import { useMemo } from 'react'
import { CheckIcon, CircleCheckIcon, UserMinusIcon, XIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import { Spinner } from '@/components/ui/spinner'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { MANUAL_INSTRUCTIONS, type PlannedAction } from '@/lib/accessProvisioningRuns'
import { formatCheckTime } from '../loadAccessData'
import { ChangePerson, describeChange, describeReasons, platformName, type MemberNames } from './ChangeDisplay'

export type PendingActionKind = 'approve' | 'reject' | 'done'

export function NothingHere({ title, description }: { title: string; description: string }) {
  return (
    <Empty className="border">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <CircleCheckIcon className="text-success" />
        </EmptyMedia>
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

export function WaitingForApproval({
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

  if (actions.length === 0)
    return (
      <NothingHere title="Nothing is waiting" description="Revokes and privileged changes appear here after a plan." />
    )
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
          <Button size="xs" disabled={selectedActions.length === 0} onClick={() => approveSelected(selectedActions)}>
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
                onCheckedChange={(checked) =>
                  onToggleSelectAll(
                    selectableActions.map((action) => action.id),
                    checked === true,
                  )
                }
                aria-label="Select all approvable changes"
              />
            </TableHead>
            <TableHead scope="col">Person</TableHead>
            <TableHead scope="col">Platform</TableHead>
            <TableHead scope="col">Change</TableHead>
            <TableHead scope="col">Why approval</TableHead>
            <TableHead scope="col">
              <span className="sr-only">Decision</span>
            </TableHead>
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
                <TableCell className="whitespace-normal">
                  <ChangePerson action={action} members={members} />
                </TableCell>
                <TableCell>{platformName(action.platform_id)}</TableCell>
                <TableCell className="whitespace-normal text-muted-foreground">{describeChange(action)}</TableCell>
                <TableCell className="whitespace-normal text-xs text-muted-foreground">
                  {describeReasons(action)}
                </TableCell>
                <TableCell className="text-right">
                  <div className="flex flex-col items-end gap-1">
                    <div className="flex gap-1">
                      <Button
                        size="xs"
                        disabled={Boolean(rowPending) || isSelfBlocked}
                        aria-busy={rowPending === 'approve'}
                        onClick={() => decide(action, 'approve')}
                      >
                        {rowPending === 'approve' ? <Spinner data-icon="inline-start" /> : <CheckIcon aria-hidden />}
                        Approve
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
                      <span className="text-xs text-muted-foreground">
                        Another manager must approve your own access.
                      </span>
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
export function LeavingMembers({
  actions,
  members,
  pendingMembers,
  approveAll,
}: {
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
                <span className="text-xs text-muted-foreground">
                  {removals.length} {removals.length === 1 ? 'removal' : 'removals'}: {platforms}
                </span>
              </div>
              <Button
                variant="outline"
                size="xs"
                disabled={isPending}
                aria-busy={isPending}
                onClick={() => approveAll(memberId, removals)}
                className="self-start sm:self-auto"
              >
                {isPending ? <Spinner data-icon="inline-start" /> : <UserMinusIcon aria-hidden />}Approve all for this
                member
              </Button>
            </li>
          )
        })}
      </ul>
    </section>
  )
}

export function ManualTasks({
  actions,
  members,
  pendingActions,
  complete,
}: {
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
  if (actions.length === 0)
    return <NothingHere title="No manual tasks" description="Changes a person must make by hand appear here." />
  return (
    <div className="flex flex-col gap-4">
      {byPlatform.map(([platformId, tasks]) => (
        <section
          key={platformId}
          aria-label={`${platformName(platformId)} manual tasks`}
          className="flex flex-col gap-2"
        >
          <h5 className="font-medium">{platformName(platformId)}</h5>
          {MANUAL_INSTRUCTIONS[platformId] && (
            <p className="text-sm text-muted-foreground">{MANUAL_INSTRUCTIONS[platformId]}</p>
          )}
          <Table className="min-w-[32rem]" containerClassName="rounded-md border">
            <TableHeader>
              <TableRow>
                <TableHead scope="col">Person</TableHead>
                <TableHead scope="col">Change</TableHead>
                <TableHead scope="col">
                  <span className="sr-only">Done</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {tasks.map((task) => {
                const isPending = pendingActions.has(task.id)
                return (
                  <TableRow key={task.id} className={isPending ? 'opacity-60' : undefined}>
                    <TableCell className="whitespace-normal">
                      <ChangePerson action={task} members={members} />
                    </TableCell>
                    <TableCell className="whitespace-normal text-muted-foreground">{describeChange(task)}</TableCell>
                    <TableCell className="text-right">
                      <Button
                        variant="outline"
                        size="xs"
                        disabled={isPending}
                        aria-busy={isPending}
                        onClick={() => complete(task)}
                      >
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

export function InterruptedChanges({ actions, members }: { actions: PlannedAction[]; members: MemberNames }) {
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
            <TableCell className="whitespace-normal">
              <ChangePerson action={action} members={members} />
            </TableCell>
            <TableCell>{platformName(action.platform_id)}</TableCell>
            <TableCell className="whitespace-normal text-muted-foreground">{describeChange(action)}</TableCell>
            <TableCell className="text-muted-foreground">
              {action.executed_at ? formatCheckTime(action.executed_at) : '—'}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  )
}
