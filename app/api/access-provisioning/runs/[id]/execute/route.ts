import { executeAccessRun, respondWithRun } from '@/lib/server/accessProvisioningRuns'

export const maxDuration = 300

// Runs the run's safe and approved changes, if both kill switches allow the platform.
export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  return respondWithRun('execute run', () => executeAccessRun(id))
}
