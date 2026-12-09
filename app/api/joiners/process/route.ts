import { NextResponse } from 'next/server'
import { JoinerFunnelError, requireJoinerManager } from '@/lib/server/joiners/auth'
import { JoinerInputError } from '@/lib/server/joiners/preview'
import { processOneJoiner } from '@/lib/server/joiners/processOne'
import { resolveJoinerServices } from '@/lib/server/joiners/services'
import type { JoinerRowOverride } from '@/lib/joiners/types'

export const maxDuration = 60

const NO_STORE_HEADERS = { 'Cache-Control': 'private, no-store' }

export async function POST(request: Request) {
  try {
    // Check permission BEFORE reading the CSV or opening the vault.
    const { client, actorMember } = await requireJoinerManager()

    let body: unknown
    try {
      body = await request.json()
    } catch {
      return NextResponse.json(
        { error: 'Request body must be valid JSON.' },
        { status: 400, headers: NO_STORE_HEADERS },
      )
    }

    if (!body || typeof body !== 'object') {
      return NextResponse.json(
        { error: 'Invalid request body.' },
        { status: 400, headers: NO_STORE_HEADERS },
      )
    }

    const { csv, submissionId, semesterJoined, override } = body as {
      csv?: unknown
      submissionId?: unknown
      semesterJoined?: unknown
      override?: unknown
    }

    if (typeof csv !== 'string' || typeof submissionId !== 'string' || !submissionId.trim()) {
      return NextResponse.json(
        { error: 'CSV content and submissionId are required.' },
        { status: 400, headers: NO_STORE_HEADERS },
      )
    }

    const services = await resolveJoinerServices(client)
    const result = await processOneJoiner(
      {
        csv,
        submissionId,
        semesterJoined: typeof semesterJoined === 'string' ? semesterJoined : undefined,
        override:
          override && typeof override === 'object' && !Array.isArray(override)
            ? (override as JoinerRowOverride)
            : undefined,
        actorEmail: actorMember?.['TBC Email'] ?? actorMember?.email ?? null,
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
      { error: 'Could not process joiner.' },
      { status: 500, headers: NO_STORE_HEADERS },
    )
  }
}
