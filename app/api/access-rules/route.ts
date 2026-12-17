import { NextResponse } from 'next/server'
import { requireAccessOverviewSession } from '@/lib/server/accessOverview'
import { describeAccessRulesError, loadAccessRulebook, saveAccessRule } from '@/lib/server/accessRules'

const headers = { 'Cache-Control': 'private, no-store' }

export async function GET() {
  try {
    await requireAccessOverviewSession()
    return NextResponse.json(await loadAccessRulebook(), { headers })
  } catch (error) {
    const { status, message } = describeAccessRulesError(error, 'load', 'Could not load the access rules.')
    return NextResponse.json({ error: message }, { status, headers })
  }
}

export async function PUT(request: Request) {
  try {
    await requireAccessOverviewSession()
    const body: unknown = await request.json().catch(() => undefined)
    // saveAccessRule checks the permission again, then validates and saves through the signed-in user's session.
    return NextResponse.json(await saveAccessRule(body), { headers })
  } catch (error) {
    const { status, message } = describeAccessRulesError(error, 'save', 'Could not save the rule.')
    return NextResponse.json({ error: message }, { status, headers })
  }
}
