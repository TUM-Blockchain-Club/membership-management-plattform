import { NextResponse } from 'next/server'
import { AccessOverviewError, loadAccessConnections, requireAccessOverviewManager } from '@/lib/server/accessOverview'

export const maxDuration = 60

// `?refresh=1` skips the short server cache (the Refresh button).
export async function GET(request: Request) {
  const headers = { 'Cache-Control': 'private, no-store' }
  try {
    // Permission first: nothing below may touch the vault for anyone else.
    await requireAccessOverviewManager()
    const refresh = new URL(request.url).searchParams.has('refresh')
    return NextResponse.json(await loadAccessConnections({ refresh }), { headers })
  } catch (error) {
    const known = error instanceof AccessOverviewError
    return NextResponse.json(
      { error: known ? error.message : 'Could not check the connections.' },
      { status: known ? error.status : 500, headers },
    )
  }
}
