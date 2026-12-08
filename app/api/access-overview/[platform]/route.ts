import { NextResponse } from 'next/server'
import { isCheckedPlatform } from '@/lib/accessOverview'
import { AccessOverviewError, loadPlatformAccess } from '@/lib/server/accessOverview'

export const maxDuration = 60

export async function GET(_request: Request, { params }: { params: Promise<{ platform: string }> }) {
  const headers = { 'Cache-Control': 'private, no-store' }
  try {
    const { platform } = await params
    if (!isCheckedPlatform(platform)) {
      return NextResponse.json({ error: 'Unknown platform.' }, { status: 404, headers })
    }
    // Checks the caller's permission before anything else.
    return NextResponse.json(await loadPlatformAccess(platform), { headers })
  } catch (error) {
    const known = error instanceof AccessOverviewError
    return NextResponse.json(
      { error: known ? error.message : 'Could not load platform access.' },
      { status: known ? error.status : 500, headers },
    )
  }
}
