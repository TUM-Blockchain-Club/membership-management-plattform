import { NextResponse } from 'next/server'
import { requireAccessOverviewSession } from '@/lib/server/accessOverview'
import {
  describeAccessResourcesError,
  loadAccessResources,
  refreshAccessResources,
  renameAccessResource,
} from '@/lib/server/accessResources'

export const maxDuration = 60

const headers = { 'Cache-Control': 'private, no-store' }

// The stored list of groups or teams. Never calls the platform.
export async function GET(_request: Request, { params }: { params: Promise<{ platform: string }> }) {
  try {
    await requireAccessOverviewSession()
    const { platform } = await params
    return NextResponse.json(await loadAccessResources(platform), { headers })
  } catch (error) {
    const { status, message } = describeAccessResourcesError(error, 'load')
    return NextResponse.json({ error: message }, { status, headers })
  }
}

// Reads the platform's groups or teams and their members (read-only), and stores them.
// The read stops when the request does (the client gives up after 60 seconds, like maxDuration).
export async function POST(request: Request, { params }: { params: Promise<{ platform: string }> }) {
  try {
    await requireAccessOverviewSession()
    const { platform } = await params
    return NextResponse.json(await refreshAccessResources(platform, request.signal), { headers })
  } catch (error) {
    const { status, message } = describeAccessResourcesError(error, 'refresh')
    return NextResponse.json({ error: message }, { status, headers })
  }
}

// Saves a human-readable label for a stored resource (e.g. an encrypted Vaultwarden collection).
export async function PATCH(request: Request, { params }: { params: Promise<{ platform: string }> }) {
  try {
    await requireAccessOverviewSession()
    const { platform } = await params
    const body = await request.json().catch(() => undefined)
    return NextResponse.json(await renameAccessResource(platform, body), { headers })
  } catch (error) {
    const { status, message } = describeAccessResourcesError(error, 'rename')
    return NextResponse.json({ error: message }, { status, headers })
  }
}
