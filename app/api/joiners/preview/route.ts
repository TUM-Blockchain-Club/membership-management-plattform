import { NextResponse } from 'next/server'
import { JoinerFunnelError, requireJoinerManager } from '@/lib/server/joiners/auth'
import { JoinerInputError, previewJoiners } from '@/lib/server/joiners/preview'
import { resolveJoinerServices } from '@/lib/server/joiners/services'
import type { JoinerRowOverride } from '@/lib/joiners/types'

export const maxDuration = 60

const NO_STORE_HEADERS = { 'Cache-Control': 'private, no-store' }

export async function POST(request: Request) {
  try {
    // Check permission BEFORE reading the CSV or opening the vault.
    const { client } = await requireJoinerManager()

    let body: unknown
    try {
      body = await request.json()
    } catch {
      return NextResponse.json(
        { error: 'Request body must be valid JSON.' },
        { status: 400, headers: NO_STORE_HEADERS },
      )
    }

    if (!body || typeof body !== 'object' || typeof (body as { csv?: unknown }).csv !== 'string') {
      return NextResponse.json(
        { error: 'CSV content is required.' },
        { status: 400, headers: NO_STORE_HEADERS },
      )
    }

    const { csv, semesterJoined, overrides } = body as {
      csv: string
      semesterJoined?: unknown
      overrides?: unknown
    }

    const services = await resolveJoinerServices(client)
    const result = await previewJoiners(
      {
        csv,
        semesterJoined: typeof semesterJoined === 'string' ? semesterJoined : undefined,
        overrides:
          overrides && typeof overrides === 'object' && !Array.isArray(overrides)
            ? (overrides as Record<string, JoinerRowOverride>)
            : undefined,
      },
      services,
    )

    return NextResponse.json(result, { headers: NO_STORE_HEADERS })
  } catch (error) {
    if (error instanceof JoinerFunnelError || error instanceof JoinerInputError) {
      return NextResponse.json(
        { error: error.message },
        { status: error.status, headers: NO_STORE_HEADERS },
      )
    }
    return NextResponse.json(
      { error: 'Could not preview joiners.' },
      { status: 500, headers: NO_STORE_HEADERS },
    )
  }
}
