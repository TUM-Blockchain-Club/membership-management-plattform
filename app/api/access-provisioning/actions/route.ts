import { listAccessActions, requireManager, respondWithRun } from '@/lib/server/accessProvisioningRuns'

// `?status=pending_approval,open` (the default), optionally `&errorCode=interrupted`.
// Platform Access permission only.
export async function GET(request: Request) {
  const params = new URL(request.url).searchParams
  return respondWithRun('list actions', async () => {
    await requireManager({ write: false })
    return listAccessActions(params.get('status'), params.get('errorCode'))
  })
}
