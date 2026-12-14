import { NextResponse } from 'next/server'
import { describeAccessRulesError, loadAccessRulebook, saveAccessRule } from '@/lib/server/accessRules'

const headers = { 'Cache-Control': 'private, no-store' }

export async function GET() {
  try {
    // Checks the caller's permission before anything else.
    return NextResponse.json(await loadAccessRulebook(), { headers })
  } catch (error) {
    const { status, message } = describeAccessRulesError(error, 'load', 'Could not load the access rules.')
    return NextResponse.json({ error: message }, { status, headers })
  }
}

export async function PUT(request: Request) {
  try {
    const body: unknown = await request.json().catch(() => undefined)
    // Checks the permission first, then validates and saves through the signed-in user's session.
    return NextResponse.json(await saveAccessRule(body), { headers })
  } catch (error) {
    const { status, message } = describeAccessRulesError(error, 'save', 'Could not save the rule.')
    return NextResponse.json({ error: message }, { status, headers })
  }
}
