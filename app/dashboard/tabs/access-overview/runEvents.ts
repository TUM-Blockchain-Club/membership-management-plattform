import type { ProvisioningRun } from '@/lib/accessProvisioningRuns'

type Listener = (closedRunIds: ReadonlySet<string>) => void

const listeners = new Set<Listener>()

/** Notify mounted platform plan panels whenever runs are finished or cancelled. */
export function notifyRunsLoaded(runs: readonly Pick<ProvisioningRun, 'id' | 'status'>[]) {
  const closed = new Set(
    runs
      .filter((run) => run.status === 'finished' || run.status === 'cancelled')
      .map((run) => run.id),
  )
  if (closed.size === 0) return
  for (const listener of listeners) listener(closed)
}

export function subscribeClosedRuns(listener: Listener) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
