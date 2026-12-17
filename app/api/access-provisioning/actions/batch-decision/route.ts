import { decideAccessActions, readJsonBody, requireManager, respondWithRun } from '@/lib/server/accessProvisioningRuns'

// { "actionIds": ["uuid", ...], "decision": "approve" | "reject" }.
// Every action still goes through the same checks, including self-approval refusal.
export async function POST(request: Request) {
  const body = await readJsonBody(request)
  return respondWithRun('batch decide actions', async () => {
    await requireManager({ write: true })
    return decideAccessActions(body)
  })
}
