import { NextResponse } from 'next/server'
import { isCheckedPlatform } from '@/lib/accessOverview'
import { AccessOverviewError, loadPlatformAccess, requireAccessOverviewManager } from '@/lib/server/accessOverview'

export const maxDuration = 60

// `?refresh=1` skips the short server cache (the Refresh button).
export async function GET(request: Request, { params }: { params: Promise<{ platform: string }> }) {
  const headers = { 'Cache-Control': 'private, no-store' }
  try {
    const { platform } = await params
    if (!isCheckedPlatform(platform)) {
      return NextResponse.json({ error: 'Unknown platform.' }, { status: 404, headers })
    }
    // Permission first: nothing below may touch the vault for anyone else.
    await requireAccessOverviewManager()
    const refresh = new URL(request.url).searchParams.has('refresh')
    return NextResponse.json(await loadPlatformAccess(platform, { refresh }), { headers })
  } catch (error) {
    const known = error instanceof AccessOverviewError
    return NextResponse.json(
      { error: known ? error.message : 'Could not load platform access.' },
      { status: known ? error.status : 500, headers },
    )
  }
}
