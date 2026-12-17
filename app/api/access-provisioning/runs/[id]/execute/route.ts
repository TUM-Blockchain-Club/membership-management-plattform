import { executeAccessRun, requireManager, respondWithRun } from '@/lib/server/accessProvisioningRuns'

export const maxDuration = 300

// Runs the run's safe and approved changes.
export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  return respondWithRun('execute run', async () => {
    await requireManager({ write: true })
    return executeAccessRun(id)
  })
}
