import { timingSafeEqual } from 'node:crypto'
import { getRecruitingDb } from '@/lib/server/recruiting/db'
import { dispatchMessage } from '@/lib/server/recruiting/mail/dispatch'

export const maxDuration = 60

// The website may wake a single existing confirmation. Recipients, content and
// whether automation queued anything are determined by the database.
export async function POST(request: Request) {
  const secret = process.env.RECRUITING_DISPATCH_SECRET
  const auth = Buffer.from(request.headers.get('authorization') ?? '')
  const expected = Buffer.from('Bearer ' + secret)
  if (!secret || secret.length < 32 || auth.length !== expected.length || !timingSafeEqual(auth, expected)) {
    return new Response(null, { status: 401 })
  }

  const body = await request.json().catch(() => null)
  const { kind, key, cycleId } = body ?? {}
  const submitted = kind === 'application_received'
  if (typeof key !== 'string' || (submitted
    ? typeof cycleId !== 'string' || !cycleId || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(key)
    : kind !== 'withdrawal_confirmed' || !/^[0-9a-f]{64}$/.test(key))) {
    return new Response(null, { status: 400 })
  }

  try {
    const db = getRecruitingDb()
    const applications = db.from('recruiting_applications').select('id').eq('source', 'website')
    const application = await (submitted
      ? applications.eq('cycle_id', cycleId).eq('idempotency_key', key)
      : applications.eq('withdraw_token_hash', key).eq('outcome', 'withdrawn')).maybeSingle()
    if (application.error) throw application.error
    if (!application.data) return Response.json({ status: 'no_pending' })

    const message = await db.from('recruiting_messages').select('id')
      .eq('application_id', application.data.id).eq('template_key', kind)
      .eq('direction', 'out').eq('state', 'queued').maybeSingle()
    if (message.error) throw message.error
    if (!message.data) return Response.json({ status: 'no_pending' })

    const result = await dispatchMessage(message.data.id)
    if (result.ok) return Response.json({ status: 'sent' })
    if (result.error === 'preview_recipient_mismatch') return Response.json({ status: 'skipped' })
  } catch {
    console.error('[recruiting-mail] Confirmation lookup failed')
  }
  return Response.json({ status: 'deferred' }, { status: 503 })
}
