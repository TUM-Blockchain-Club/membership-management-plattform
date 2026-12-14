import { NextResponse } from 'next/server'
import { getMailgunSigningKey } from '@/lib/server/recruiting/mail/config'
import { handleInbound, parseHeaderList, verifyMailgunSignature } from '@/lib/server/recruiting/mail/inbound'

// Mailgun route notification for mail that reached the recruiting@ Google Group
// (store(notify=…), docs/maintenance/recruiting-email-setup.md). Public, authenticated by Mailgun's
// signature. Only the `message-headers` field is read; bodies are ignored and nothing is logged
// except error codes. Status codes follow Mailgun's retry rules: 2xx done, 406 never retry, other
// errors are retried for several hours.
export const dynamic = 'force-dynamic'

const text = (form: FormData, name: string) => {
  const value = form.get(name)
  return typeof value === 'string' ? value : ''
}

export async function POST(request: Request) {
  const signingKey = getMailgunSigningKey()
  // Not configured yet: let Mailgun retry, so replies arriving during setup are not lost.
  if (!signingKey) return NextResponse.json({ ok: false, error: 'not_configured' }, { status: 503 })

  let form: FormData
  try {
    form = await request.formData()
  } catch {
    return NextResponse.json({ ok: false, error: 'invalid_payload' }, { status: 406 })
  }
  const signature = { timestamp: text(form, 'timestamp'), token: text(form, 'token'), signature: text(form, 'signature') }
  if (!verifyMailgunSignature(signingKey, signature)) {
    return NextResponse.json({ ok: false, error: 'invalid_signature' }, { status: 406 })
  }
  const headers = parseHeaderList(text(form, 'message-headers'))
  if (!headers) return NextResponse.json({ ok: false, error: 'invalid_payload' }, { status: 406 })

  try {
    return NextResponse.json(await handleInbound(headers, signature.timestamp))
  } catch (error) {
    console.error('[recruiting-mail] inbound failed', { error: (error instanceof Error ? error.message : String(error)).slice(0, 300) })
    return NextResponse.json({ ok: false, error: 'record_failed' }, { status: 500 })
  }
}
