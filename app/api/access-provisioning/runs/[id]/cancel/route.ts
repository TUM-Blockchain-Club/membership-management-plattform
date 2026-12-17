import { cancelAccessRun, requireManager, respondWithRun } from '@/lib/server/accessProvisioningRuns'

// Cancels the run and every change in it that has not run yet.
export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  return respondWithRun('cancel run', async () => {
    await requireManager({ write: true })
    return cancelAccessRun(id)
  })
}
