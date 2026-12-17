import { NextResponse } from 'next/server'
import { requireAccessOverviewSession } from '@/lib/server/accessOverview'
import { describeAccessRulesError, previewAccessRuleChange } from '@/lib/server/accessRules'

const headers = { 'Cache-Control': 'private, no-store' }

// Computes the effect of one rule change in memory. Nothing is saved and no platform is called.
export async function POST(request: Request) {
  try {
    await requireAccessOverviewSession()
    const body: unknown = await request.json().catch(() => undefined)
    return NextResponse.json(await previewAccessRuleChange(body), { headers })
  } catch (error) {
    const { status, message } = describeAccessRulesError(error, 'preview', 'Could not preview the change.')
    return NextResponse.json({ error: message }, { status, headers })
  }
}
