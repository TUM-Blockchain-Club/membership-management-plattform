import { NextResponse } from 'next/server'
import { runCvCheck } from '@/lib/server/recruiting/mail/cvCheck'
import { processOutbox } from '@/lib/server/recruiting/mail/dispatch'
import { runFollowUps } from '@/lib/server/recruiting/mail/followUps'
import { syncGmail } from '@/lib/server/recruiting/mail/sync'

// Recruiting background jobs (plan 11), scheduled in vercel.json. Same CRON_SECRET check as
// /api/cron/nft-reconcile. Response: { ok, processed, ... } (no personal data).
export const dynamic = 'force-dynamic'
export const maxDuration = 60

const JOBS = {
  outbox: () => processOutbox(20),
  'cv-check': () => runCvCheck(20),
  'gmail-sync': () => syncGmail(),
  'follow-ups': () => runFollowUps(new Date()),
} as const

type Context = { params: Promise<{ job: string }> }

async function handle(request: Request, context: Context) {
  const cronSecret = process.env.CRON_SECRET?.trim()
  if (!cronSecret || request.headers.get('authorization') !== `Bearer ${cronSecret}`) {
    return NextResponse.json({ error: 'Unauthorized.' }, { status: 401 })
  }
  const { job } = await context.params
  if (!Object.hasOwn(JOBS, job)) return NextResponse.json({ ok: false, error: 'unknown_job' }, { status: 404 })
  const result = await JOBS[job as keyof typeof JOBS]()
  // not_configured is a setup state, not a failure worth alerting on every minute.
  const status = result.ok || result.error === 'not_configured' ? 200 : 500
  return NextResponse.json(result, { status })
}

export const GET = handle
export const POST = handle
