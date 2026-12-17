import { requireManager, respondWithRun } from '@/lib/server/accessProvisioningRuns'
import { lifecycleQueueSummary } from '@/lib/server/accessProvisioningLifecycle'

// Pending member changes for the "Process now" button. Platform Access permission only.
export async function GET() {
  return respondWithRun('lifecycle summary', async () => {
    await requireManager({ write: false })
    return lifecycleQueueSummary()
  })
}
