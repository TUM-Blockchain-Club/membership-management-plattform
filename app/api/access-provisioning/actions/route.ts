import { listAccessActions, respondWithRun } from '@/lib/server/accessProvisioningRuns'

// `?status=pending_approval,open` (the default). Platform Access permission only.
export async function GET(request: Request) {
  const status = new URL(request.url).searchParams.get('status')
  return respondWithRun('list actions', () => listAccessActions(status))
}
