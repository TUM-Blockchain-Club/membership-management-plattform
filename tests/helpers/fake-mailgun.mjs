// Fake Mailgun API (the subset lib/server/recruiting/mail uses) for tests and local runs, plus a
// helper that builds signed route notifications like the ones Mailgun posts to
// /api/recruiting/mail/inbound. Never talks to Mailgun. Messages live in memory.
//
// In tests:   const mailgun = await startFakeMailgun({ apiKey }); ... mailgun.close()
// Local runs: node tests/helpers/fake-mailgun.mjs [port]   (prints the env lines to use;
//             GET /__fake/messages lists what was sent)
import { createServer } from 'node:http'
import { createHmac, randomBytes } from 'node:crypto'
import { pathToFileURL } from 'node:url'

const json = (response, status, body) => {
  response.writeHead(status, { 'Content-Type': 'application/json' })
  response.end(JSON.stringify(body))
}
const readBody = (request) => new Promise((resolve, reject) => {
  const chunks = []
  request.on('data', (chunk) => chunks.push(chunk))
  request.on('end', () => resolve(Buffer.concat(chunks)))
  request.on('error', reject)
})

/** Parses the header block of an RFC 5322 message (unfolds continuation lines). */
export function parseHeaders(message) {
  const head = message.split(/\r\n\r\n/)[0]
  const headers = []
  for (const line of head.split(/\r\n/)) {
    if (/^[ \t]/.test(line) && headers.length) headers[headers.length - 1].value += line.replace(/^[ \t]+/, ' ')
    else {
      const index = line.indexOf(':')
      if (index > 0) headers.push({ name: line.slice(0, index), value: line.slice(index + 1).trim() })
    }
  }
  return headers
}

/** The form fields Mailgun's store(notify=…) posts, signed with `signingKey`. */
export function signedNotification(signingKey, headers, { timestamp = Math.floor(Date.now() / 1000), token = randomBytes(25).toString('hex') } = {}) {
  const signature = createHmac('sha256', signingKey).update(`${timestamp}${token}`).digest('hex')
  const form = new FormData()
  form.set('timestamp', String(timestamp))
  form.set('token', token)
  form.set('signature', signature)
  form.set('message-headers', JSON.stringify(headers))
  // Bodies are part of real notifications; the platform must ignore them.
  form.set('body-plain', 'synthetic body that must never be stored')
  return form
}

export async function startFakeMailgun({ apiKey = 'key-test', port = 0, domain = 'mg.tum-blockchain.com' } = {}) {
  const state = { sends: [], sendFailures: [], requests: 0, counter: 0 }
  const authorized = (request) => request.headers.authorization === `Basic ${Buffer.from(`api:${apiKey}`).toString('base64')}`

  const server = createServer(async (request, response) => {
    try {
      const url = new URL(request.url, 'http://fake')
      if (url.pathname === '/__fake/messages' && request.method === 'GET') return json(response, 200, { messages: state.sends })
      state.requests += 1
      if (!authorized(request)) return json(response, 401, { message: 'Invalid private key' })
      if (request.method === 'POST' && url.pathname === `/v3/${domain}/messages.mime`) {
        const body = await readBody(request)
        const form = await new Request('http://fake', { method: 'POST', headers: { 'content-type': request.headers['content-type'] }, body }).formData()
        const failure = state.sendFailures.shift()
        if (failure) return json(response, failure, { message: failure === 400 ? "'to' parameter is not a valid address" : 'internal error' })
        const message = form.get('message')
        const mime = typeof message === 'string' ? message : await message.text()
        const to = form.getAll('to').map(String)
        if (!to.length) return json(response, 400, { message: "'to' parameter is missing" })
        const header = parseHeaders(mime).find((h) => h.name.toLowerCase() === 'message-id')?.value
        const id = header ?? `<fake.${(++state.counter).toString(16)}@${domain}>`
        state.sends.push({ id, to, mime, at: Date.now() })
        return json(response, 200, { id, message: 'Queued. Thank you.' })
      }
      if (request.method === 'GET' && url.pathname === `/v3/${domain}/events`) {
        const wanted = url.searchParams.get('message-id')
        const items = state.sends.filter((send) => send.id.replace(/^<|>$/g, '') === wanted)
          .map((send) => ({ event: 'accepted', message: { headers: { 'message-id': send.id.replace(/^<|>$/g, '') } } }))
        return json(response, 200, { items: items.slice(0, Number(url.searchParams.get('limit') ?? 100)) })
      }
      return json(response, 404, { message: 'not found' })
    } catch (error) {
      return json(response, 500, { message: String(error) })
    }
  })
  await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${server.address().port}`
  return { state, base, close: () => new Promise((resolve) => server.close(resolve)) }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const mailgun = await startFakeMailgun({ port: Number(process.argv[2] ?? 0) })
  console.log(`# fake Mailgun on ${mailgun.base} (Ctrl+C to stop)`)
  console.log(`RECRUITING_MAILGUN_API_BASE=${mailgun.base}`)
  console.log('MAILGUN_API_KEY=key-test')
  console.log('MAILGUN_DOMAIN=mg.tum-blockchain.com')
  console.log('MAILGUN_WEBHOOK_SIGNING_KEY=signing-test')
}
