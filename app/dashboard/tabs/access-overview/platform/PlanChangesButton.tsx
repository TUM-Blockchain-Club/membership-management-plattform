'use client'

import { useEffect, useState } from 'react'
import { ArrowRightIcon, ListChecksIcon } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { sendRunRequest, type PlanResponse } from '@/lib/accessProvisioningRuns'
import { subscribeClosedRuns } from '../runEvents'
import { showTab } from '../showTab'

/**
 * Plans changes for one platform: the server reads the platform again and records
 * what it needs. Nothing changes on the platform until a manager approves the
 * changes and runs them in the Changes tab. Once something is planned, the button
 * leads there instead.
 */
export function PlanChangesButton({ platformId, name }: { platformId: string; name: string }) {
  // Changes waiting in the Changes tab for this platform after the last plan.
  const [waiting, setWaiting] = useState<{ runId: string | null; count: number } | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => subscribeClosedRuns((closedRunIds) => {
    setWaiting((prev) => (prev?.runId && closedRunIds.has(prev.runId) ? null : prev))
  }), [])

  const planChanges = async () => {
    setBusy(true)
    try {
      const plan = await sendRunRequest<PlanResponse>('/api/access-provisioning/runs', { method: 'POST', body: { platformIds: [platformId] } })
      const [platform] = plan.platforms
      if (platform?.status === 'not_connected') {
        toast.error(`${name} is not connected.`)
      } else if (platform?.status === 'failed') {
        toast.error(`${name} could not be planned.`, {
          description: platform.reason === 'timeout' ? 'The platform took too long to answer.' : 'The platform could not be read.',
        })
      } else {
        const count = plan.actions.length + (platform?.alreadyQueued ?? 0)
        if (count === 0) toast.success(`Nothing to change on ${name}.`)
        else setWaiting({ runId: plan.run?.id ?? null, count })
      }
    } catch (error) {
      toast.error(`Could not plan changes on ${name}.`, { description: error instanceof Error ? error.message : undefined })
    } finally {
      setBusy(false)
    }
  }

  if (waiting) {
    return (
      <Button size="lg" className="px-4" onClick={() => showTab('changes')}>
        Go to changes ({waiting.count})
        <ArrowRightIcon data-icon="inline-end" aria-hidden />
      </Button>
    )
  }
  return (
    <Button size="lg" className="px-4" disabled={busy} onClick={planChanges}>
      {busy ? <Spinner data-icon="inline-start" /> : <ListChecksIcon data-icon="inline-start" aria-hidden />}
      Plan changes
      <span className="sr-only"> on {name}</span>
    </Button>
  )
}
