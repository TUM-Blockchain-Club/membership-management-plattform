import { NextResponse } from 'next/server'
import { JoinerFunnelError, requireJoinerManager } from '@/lib/server/joiners/auth'
import { JoinerInputError } from '@/lib/server/joiners/preview'
import { resendJoinerPassword } from '@/lib/server/joiners/processOne'
import { resolveJoinerServices } from '@/lib/server/joiners/services'

export const maxDuration = 60

const NO_STORE_HEADERS = { 'Cache-Control': 'private, no-store' }

export async function POST(request: Request) {
  try {
    // Check permission BEFORE reading body or opening the vault.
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

    const { submissionId, privateEmail } = body as {
      submissionId?: unknown
      privateEmail?: unknown
    }

    if (typeof submissionId !== 'string' || !submissionId.trim()) {
      return NextResponse.json(
        { error: 'submissionId is required.' },
        { status: 400, headers: NO_STORE_HEADERS },
      )
    }

    const services = await resolveJoinerServices(client)
    const result = await resendJoinerPassword(
      {
        submissionId,
        privateEmail: typeof privateEmail === 'string' ? privateEmail : undefined,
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
      { error: 'Could not resend joiner password.' },
      { status: 500, headers: NO_STORE_HEADERS },
    )
  }
}
