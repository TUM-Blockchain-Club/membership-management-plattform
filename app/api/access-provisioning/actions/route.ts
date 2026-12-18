import { listAccessActions, respondWithRun } from '@/lib/server/accessProvisioningRuns'

// `?status=pending_approval,open` (the default), optionally `&errorCode=interrupted`,
// or `?runId=<id>` for every change of one run. Platform Access permission only.
export async function GET(request: Request) {
  const params = new URL(request.url).searchParams
  return respondWithRun('list actions', () =>
    listAccessActions(params.get('status'), params.get('errorCode'), params.get('runId')))
}
