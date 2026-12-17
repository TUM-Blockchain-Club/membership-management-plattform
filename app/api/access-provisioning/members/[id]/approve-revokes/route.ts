import { requireManager, respondWithRun } from '@/lib/server/accessProvisioningRuns'
import { approveMemberRevokesAsManager } from '@/lib/server/accessProvisioningLifecycle'

// "Approve all for this member": approves only the member's waiting removals.
// Platform Access permission only; every approval still goes through the usual checks.
export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  return respondWithRun('approve member revokes', async () => {
    await requireManager({ write: true })
    return approveMemberRevokesAsManager(id)
  })
}
