import {
  listAccessRuns,
  planAccessRun,
  readJsonBody,
  requireManager,
  respondWithRun,
} from '@/lib/server/accessProvisioningRuns'

// Planning reads every chosen platform once.
export const maxDuration = 60

// Recent runs and whether each platform may be written. Platform Access permission only.
export async function GET() {
  return respondWithRun('list runs', async () => {
    await requireManager({ write: false })
    return listAccessRuns()
  })
}

// Plans changes: reads the platforms and records what they need. Writes nothing to a platform.
export async function POST(request: Request) {
  const body = await readJsonBody(request)
  return respondWithRun(
    'plan run',
    async () => {
      await requireManager({ write: true })
      return planAccessRun(body)
    },
    201,
  )
}
