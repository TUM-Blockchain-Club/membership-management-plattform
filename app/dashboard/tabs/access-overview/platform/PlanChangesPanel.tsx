'use client'

import { useEffect, useId, useState } from 'react'
import { ListChecksIcon, PlayIcon } from 'lucide-react'
import { toast } from 'sonner'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import {
  WRITE_BLOCK_MESSAGES,
  sendRunRequest,
  type ExecuteResponse,
  type PlanResponse,
} from '@/lib/accessProvisioningRuns'
import {
  ChangePerson,
  ClassificationBadge,
  describeChange,
  describeReasons,
  type MemberNames,
} from '../changes/changeDisplay'
import { notifyRunsLoaded, subscribeClosedRuns } from '../runEvents'
import { showTab } from '../showTab'

function PlanOutcome({ plan, name }: { plan: PlanResponse; name: string }) {
  const [platform] = plan.platforms
  if (platform?.status === 'not_connected') return <p className="text-sm text-muted-foreground">{name} is not connected, so nothing was planned.</p>
  if (platform?.status === 'failed') {
    return (
      <Alert variant="destructive">
        <AlertDescription>{platform.reason === 'timeout' ? `${name} took too long to answer.` : `${name} could not be read.`} Nothing was planned.</AlertDescription>
      </Alert>
    )
  }
  const queued = platform?.alreadyQueued ?? 0
  return (
    <p className="text-sm text-muted-foreground">
      Nothing new to change on {name}.
      {queued > 0 && ` ${queued} ${queued === 1 ? 'change is' : 'changes are'} already waiting in the Changes tab.`}
    </p>
  )
}

/**
 * Plans changes for one platform: the server reads the platform again and records
 * what it needs. Nothing changes on the platform until someone runs the plan and the
 * server's kill switches allow it.
 */
export function PlanChangesPanel({ platformId, name, members }: { platformId: string; name: string; members: MemberNames }) {
  const [plan, setPlan] = useState<PlanResponse | null>(null)
  const [busy, setBusy] = useState<'plan' | 'run' | null>(null)
  const blockedId = useId()

  useEffect(() => subscribeClosedRuns((closedRunIds) => {
    setPlan((prev) => (prev?.run && closedRunIds.has(prev.run.id) ? null : prev))
  }), [])

  const planChanges = async () => {
    setBusy('plan')
    try {
      setPlan(await sendRunRequest<PlanResponse>('/api/access-provisioning/runs', { method: 'POST', body: { platformIds: [platformId] } }))
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not plan changes.')
    } finally {
      setBusy(null)
    }
  }

  const run = plan?.run ?? null
  const block = plan?.writeStatus[platformId] ?? null
  const runSafeChanges = async () => {
    if (!run) return
    setBusy('run')
    try {
      const result = await sendRunRequest<ExecuteResponse>(`/api/access-provisioning/runs/${run.id}/execute`, { method: 'POST' })
      if (result.run) notifyRunsLoaded([result.run])
      toast.success(`${name}: ${result.succeeded} done, ${result.failed} failed, ${result.skipped} skipped.`)
      setPlan(null)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not run the changes.')
    } finally {
      setBusy(null)
    }
  }

  return (
    <section aria-label={`Plan changes on ${name}`} className="flex flex-col gap-3 border-t pt-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <p className="text-sm text-muted-foreground">
          Reads {name} again and records the changes it needs. Nothing changes on {name} yet.
        </p>
        <Button variant="outline" size="sm" disabled={busy !== null} onClick={planChanges} className="self-start sm:self-auto">
          {busy === 'plan' ? <Spinner data-icon="inline-start" /> : <ListChecksIcon aria-hidden />}
          Plan changes
          <span className="sr-only"> on {name}</span>
        </Button>
      </div>

      {plan && !run && <PlanOutcome plan={plan} name={name} />}

      {run && (
        <div className="flex flex-col gap-3">
          <p className="text-sm">
            Planned {plan?.actions.length} {plan?.actions.length === 1 ? 'change' : 'changes'}: {run.auto_count} safe, {run.approval_count} need approval, {run.manual_count} manual.
          </p>
          <Table className="min-w-[36rem]" containerClassName="max-h-[24rem] rounded-md border">
            <TableHeader className="sticky top-0 z-10 bg-card">
              <TableRow>
                <TableHead scope="col">Person</TableHead>
                <TableHead scope="col">Change</TableHead>
                <TableHead scope="col">Type</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {plan?.actions.map((action) => (
                <TableRow key={action.id}>
                  <TableCell className="whitespace-normal"><ChangePerson action={action} members={members} /></TableCell>
                  <TableCell className="whitespace-normal text-muted-foreground">{describeChange(action)}</TableCell>
                  <TableCell className="whitespace-normal">
                    <div className="flex flex-col items-start gap-1">
                      <ClassificationBadge action={action} />
                      {action.classification !== 'auto' && <span className="text-xs text-muted-foreground">{describeReasons(action)}</span>}
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            <Button
              size="sm"
              disabled={block !== null || busy !== null}
              aria-describedby={block ? blockedId : undefined}
              onClick={runSafeChanges}
            >
              {busy === 'run' ? <Spinner data-icon="inline-start" /> : <PlayIcon aria-hidden />}
              Run safe changes
            </Button>
            <Button variant="outline" size="sm" onClick={() => showTab('changes')}>Open Changes</Button>
          </div>
          {block && <p id={blockedId} className="text-sm text-muted-foreground">{WRITE_BLOCK_MESSAGES[block]}</p>}
          {!block && (
            <p className="text-sm text-muted-foreground">
              Runs the safe changes and any already approved, one at a time. Changes that need approval wait in the Changes tab.
            </p>
          )}
        </div>
      )}
    </section>
  )
}
