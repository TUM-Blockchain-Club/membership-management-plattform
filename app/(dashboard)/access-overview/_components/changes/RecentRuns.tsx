'use client'

import { PlayIcon } from 'lucide-react'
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
import { Spinner } from '@/components/ui/spinner'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { RUN_STATUS_LABELS, RUN_TRIGGER_LABELS, type ProvisioningRun } from '@/lib/accessProvisioningRuns'
import { formatCheckTime } from '../loadAccessData'
import { platformName } from './ChangeDisplay'
import { NothingHere } from './ChangeLists'

function CancelRunButton({
  run,
  disabled,
  cancel,
}: {
  run: ProvisioningRun
  disabled: boolean
  cancel: (run: ProvisioningRun) => void
}) {
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button variant="outline" size="xs" disabled={disabled}>
          Cancel<span className="sr-only"> run</span>
        </Button>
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
          <AlertDialogAction variant="destructive" onClick={() => cancel(run)}>
            Cancel run
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

export function RecentRuns({
  runs,
  pendingRuns,
  runsWithPendingActions,
  cancel,
  execute,
}: {
  runs: ProvisioningRun[]
  pendingRuns: ReadonlySet<string>
  runsWithPendingActions: ReadonlySet<string>
  cancel: (run: ProvisioningRun) => void
  execute: (run: ProvisioningRun) => void
}) {
  if (runs.length === 0)
    return <NothingHere title="No runs yet" description="Plan changes on a platform card to start one." />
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
          <TableHead scope="col">
            <span className="sr-only">Run or cancel</span>
          </TableHead>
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
                  <Badge variant={run.status === 'planned' ? 'default' : 'secondary'}>
                    {RUN_STATUS_LABELS[run.status]}
                  </Badge>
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
                      disabled={isPending || waitingForApprovalSync}
                      aria-busy={isPending}
                      title="Runs the approved changes in this run."
                      onClick={() => execute(run)}
                    >
                      {isPending ? <Spinner data-icon="inline-start" /> : <PlayIcon aria-hidden />}Run
                      <span className="sr-only"> approved changes</span>
                    </Button>
                  )}
                  {(run.status === 'planned' || run.stuck) && (
                    <CancelRunButton run={run} disabled={isPending} cancel={cancel} />
                  )}
                </div>
              </TableCell>
            </TableRow>
          )
        })}
      </TableBody>
    </Table>
  )
}
