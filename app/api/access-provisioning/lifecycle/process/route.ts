import { requireManager, respondWithRun } from '@/lib/server/accessProvisioningRuns'
import {
  processLifecycleQueueAsManager,
  processLifecycleQueueFromCron,
  requireLifecycleCron,
} from '@/lib/server/accessProvisioningLifecycle'

// Plans every settled member change as one lifecycle run. Planning reads every
// platform, and allowed safe changes run one at a time.
export const maxDuration = 300

// Vercel Cron calls with GET and `Authorization: Bearer ${CRON_SECRET}`. GET accepts
// nothing else, so a link in a browser can never start a run.
export async function GET(request: Request) {
  return respondWithRun('process lifecycle (cron)', async () => {
    requireLifecycleCron(request)
    return processLifecycleQueueFromCron(request)
  })
}

// A request with an Authorization header is the cron; otherwise a manager's session
// with the Platform Access permission ("Process now").
export async function POST(request: Request) {
  if (request.headers.has('authorization')) {
    return respondWithRun('process lifecycle (cron)', async () => {
      requireLifecycleCron(request)
      return processLifecycleQueueFromCron(request)
    })
  }
  return respondWithRun('process lifecycle', async () => {
    await requireManager({ write: true })
    return processLifecycleQueueAsManager()
  })
}
