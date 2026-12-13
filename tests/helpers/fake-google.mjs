// Fake Google OAuth token endpoint + Gmail API (the subset lib/server/recruiting/mail uses) for
// tests and local runs. Never talks to Google. Messages live in memory.
//
// In tests:   const google = await startFakeGoogle({ publicKey }); ... google.close()
// Local runs: node tests/helpers/fake-google.mjs [port]   (prints the env lines to use; it creates
//             a throwaway service-account key so the platform can sign JWTs; GET /__fake/messages
//             lists what was sent, POST /__fake/receive injects an applicant reply)
import { createServer } from 'node:http'
import { createVerify, generateKeyPairSync } from 'node:crypto'
import { pathToFileURL } from 'node:url'

const json = (response, status, body) => {
  response.writeHead(status, { 'Content-Type': 'application/json' })
  response.end(JSON.stringify(body))
}
const readBody = (request) => new Promise((resolve, reject) => {
  const chunks = []
  request.on('data', (chunk) => chunks.push(chunk))
  request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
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

export function createServiceAccount() {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  return {
    key: {
      type: 'service_account',
      client_email: 'recruiting-mailer@tbc-test.iam.gserviceaccount.example',
      private_key_id: 'test-key-1',
      private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }),
    },
    publicKey: publicKey.export({ type: 'spki', format: 'pem' }),
  }
}

export async function startFakeGoogle({ publicKey, port = 0, mailbox = 'recruiting@tum-blockchain.com' } = {}) {
  const state = {
    tokenRequests: 0,
    claims: [],
    headers: [],
    tokens: new Set(),
    messages: new Map(),
    history: [],
    historyId: 1000,
    minHistoryId: 0,
    sendFailures: [],
    sends: [],
    counter: 0,
  }
  const nextId = (prefix) => `${prefix}${(++state.counter).toString(16).padStart(8, '0')}`
  const addMessage = ({ threadId, labelIds, headers, raw = null, internalDate = Date.now() }) => {
    const id = nextId('m')
    const message = { id, threadId: threadId ?? nextId('t'), labelIds, headers, raw, internalDate: String(internalDate) }
    if (!headers.some((header) => header.name.toLowerCase() === 'message-id')) headers.push({ name: 'Message-ID', value: `<${id}@mail.gmail.example>` })
    state.messages.set(id, message)
    state.historyId += 1
    state.history.push({ id: String(state.historyId), messagesAdded: [{ message: { id, threadId: message.threadId, labelIds } }] })
    return message
  }

  /** Simulates an email arriving in (or sent from Gmail by a board member out of) the mailbox. */
  const receive = ({ from, to = mailbox, threadId, labelIds = ['INBOX', 'UNREAD'], subject = 'Re: hello', internalDate }) =>
    addMessage({ threadId, labelIds, internalDate, headers: [{ name: 'From', value: from }, { name: 'To', value: to }, { name: 'Subject', value: subject }, { name: 'Date', value: new Date().toUTCString() }] })

  const server = createServer(async (request, response) => {
    try {
      const url = new URL(request.url, 'http://fake')
      if (request.method === 'POST' && url.pathname === '/token') {
        state.tokenRequests += 1
        const form = new URLSearchParams(await readBody(request))
        const [header, payload, signature] = (form.get('assertion') ?? '').split('.')
        const verified = publicKey && signature && createVerify('RSA-SHA256').update(`${header}.${payload}`).verify(publicKey, Buffer.from(signature, 'base64url'))
        if (form.get('grant_type') !== 'urn:ietf:params:oauth:grant-type:jwt-bearer' || !verified) return json(response, 400, { error: 'invalid_grant' })
        state.headers.push(JSON.parse(Buffer.from(header, 'base64url').toString('utf8')))
        state.claims.push(JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')))
        const token = `fake-token-${state.tokenRequests}`
        state.tokens.add(token)
        return json(response, 200, { access_token: token, token_type: 'Bearer', expires_in: 3600 })
      }
      // Test-only inspection endpoints (no token; the server listens on 127.0.0.1 only):
      //   GET  /__fake/messages            every message, oldest first, with the decoded raw email
      //   POST /__fake/receive {from, threadId?, subject?}   an applicant reply arrives in the inbox
      if (url.pathname === '/__fake/messages' && request.method === 'GET') {
        return json(response, 200, { messages: [...state.messages.values()] })
      }
      if (url.pathname === '/__fake/receive' && request.method === 'POST') {
        const { from, threadId, subject } = JSON.parse((await readBody(request)) || '{}')
        if (!from) return json(response, 400, { error: 'from is required' })
        return json(response, 200, receive({ from, threadId, subject }))
      }
      const auth = (request.headers.authorization ?? '').replace(/^Bearer /, '')
      if (!state.tokens.has(auth)) return json(response, 401, { error: { code: 401, status: 'UNAUTHENTICATED' } })
      const path = url.pathname.replace(/^\/gmail\/v1\/users\/me\//, '')

      if (request.method === 'POST' && path === 'messages/send') {
        const body = JSON.parse(await readBody(request))
        const failure = state.sendFailures.shift()
        if (failure) return json(response, failure, { error: { code: failure, errors: [{ reason: failure === 400 ? 'invalidArgument' : 'backendError' }] } })
        const raw = Buffer.from(body.raw, 'base64url').toString('utf8')
        const known = body.threadId && [...state.messages.values()].some((message) => message.threadId === body.threadId)
        const message = addMessage({ threadId: known ? body.threadId : undefined, labelIds: ['SENT'], headers: parseHeaders(raw), raw })
        state.sends.push({ id: message.id, threadId: message.threadId, requestedThreadId: body.threadId ?? null, raw })
        return json(response, 200, { id: message.id, threadId: message.threadId, labelIds: ['SENT'] })
      }
      if (request.method === 'GET' && path === 'profile') return json(response, 200, { emailAddress: mailbox, historyId: String(state.historyId) })
      if (request.method === 'GET' && path === 'history') {
        const start = Number(url.searchParams.get('startHistoryId'))
        if (!Number.isFinite(start) || start < state.minHistoryId) return json(response, 404, { error: { code: 404, status: 'NOT_FOUND' } })
        const records = state.history.filter((record) => Number(record.id) > start)
        return json(response, 200, { history: records, historyId: String(state.historyId) })
      }
      if (request.method === 'GET' && path === 'messages') {
        const label = url.searchParams.get('labelIds')
        const max = Number(url.searchParams.get('maxResults') ?? 100)
        const list = [...state.messages.values()].filter((message) => !label || message.labelIds.includes(label)).reverse().slice(0, max)
        return json(response, 200, { messages: list.map(({ id, threadId }) => ({ id, threadId })) })
      }
      const match = /^messages\/([^/]+)$/.exec(path)
      if (request.method === 'GET' && match) {
        const message = state.messages.get(decodeURIComponent(match[1]))
        if (!message) return json(response, 404, { error: { code: 404 } })
        const wanted = url.searchParams.getAll('metadataHeaders').map((name) => name.toLowerCase())
        const headers = message.headers.filter((header) => !wanted.length || wanted.includes(header.name.toLowerCase()))
        return json(response, 200, { id: message.id, threadId: message.threadId, labelIds: message.labelIds, internalDate: message.internalDate, payload: { headers } })
      }
      return json(response, 404, { error: { code: 404 } })
    } catch (error) {
      return json(response, 500, { error: { message: String(error) } })
    }
  })
  await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${server.address().port}`
  return {
    state,
    base,
    tokenUrl: `${base}/token`,
    receive,
    close: () => new Promise((resolve) => server.close(resolve)),
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const account = createServiceAccount()
  const google = await startFakeGoogle({ publicKey: account.publicKey, port: Number(process.argv[2] ?? 0) })
  console.log(`# fake Google/Gmail on ${google.base} (Ctrl+C to stop)`)
  console.log(`RECRUITING_GOOGLE_TOKEN_URL=${google.tokenUrl}`)
  console.log(`RECRUITING_GMAIL_API_BASE=${google.base}`)
  console.log(`RECRUITING_GOOGLE_SERVICE_ACCOUNT=${Buffer.from(JSON.stringify(account.key)).toString('base64')}`)
}
