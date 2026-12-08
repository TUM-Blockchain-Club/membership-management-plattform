import { NextResponse } from 'next/server'
import { AccessOverviewError, loadAccessConnections } from '@/lib/server/accessOverview'

export const maxDuration = 60

export async function GET() {
  const headers = { 'Cache-Control': 'private, no-store' }
  try {
    // Checks the caller's permission before anything else.
    return NextResponse.json(await loadAccessConnections(), { headers })
  } catch (error) {
    const known = error instanceof AccessOverviewError
    return NextResponse.json(
      { error: known ? error.message : 'Could not check the connections.' },
      { status: known ? error.status : 500, headers },
    )
  }
}
