import { completeAccessAction, respondWithRun } from '@/lib/server/accessProvisioningRuns'

// A person made this manual change on the platform.
export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  return respondWithRun('complete action', () => completeAccessAction(id))
}
