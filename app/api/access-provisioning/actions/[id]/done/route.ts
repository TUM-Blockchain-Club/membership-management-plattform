import { completeAccessAction, requireManager, respondWithRun } from '@/lib/server/accessProvisioningRuns'

// A person made this manual change on the platform.
export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  return respondWithRun('complete action', async () => {
    await requireManager({ write: true })
    return completeAccessAction(id)
  })
}
