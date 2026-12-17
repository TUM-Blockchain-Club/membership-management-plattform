import { decideAccessAction, readJsonBody, requireManager, respondWithRun } from '@/lib/server/accessProvisioningRuns'

// { "decision": "approve" | "reject" }. Nobody approves privileged access for themselves.
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const body = await readJsonBody(request)
  return respondWithRun('decide action', async () => {
    await requireManager({ write: true })
    return decideAccessAction(id, body)
  })
}
