// Local, one-time setup using a Google Desktop OAuth client. No browser automation.
import { createHash, randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { once } from 'node:events'

const account = 'recruiting-user@tum-blockchain.com'
const scopes = ['https://www.googleapis.com/auth/gmail.send', 'https://www.googleapis.com/auth/gmail.metadata']
const state = randomBytes(32).toString('base64url')
const verifier = randomBytes(64).toString('base64url')

async function authorize(credentials) {
  const server = createServer()
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const redirect = 'http://127.0.0.1:' + server.address().port + '/'
  const query = new URLSearchParams({
    client_id: credentials.client_id, redirect_uri: redirect, response_type: 'code',
    scope: scopes.join(' '), access_type: 'offline', prompt: 'consent', login_hint: account,
    state, code_challenge_method: 'S256', code_challenge: createHash('sha256').update(verifier).digest('base64url'),
  })
  let timer
  try {
    return await new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('Consent timed out. Run setup again.')), 600_000)
      server.on('request', (req, res) => {
        const url = new URL(req.url, redirect)
        res.setHeader('Cache-Control', 'no-store')
        res.setHeader('Referrer-Policy', 'no-referrer')
        res.setHeader('Content-Type', 'text/plain')
        if (req.method !== 'GET' || req.headers.host !== new URL(redirect).host || url.pathname !== '/' ||
            url.searchParams.get('state') !== state) {
          res.writeHead(400).end('Invalid callback.')
          return
        }
        const code = url.searchParams.get('code')
        res.end('Return to the setup terminal for the result. You can close this tab.')
        if (code) resolve({ code, redirect_uri: redirect })
        else reject(new Error('Consent denied.'))
      })
      console.log('Open this link on this computer as ' + account + ' within 10 minutes.')
      console.log('https://accounts.google.com/o/oauth2/v2/auth?' + query)
    })
  } finally {
    clearTimeout(timer)
    server.close()
  }
}

async function setup() {
  const file = process.argv[2]
  if (!file) throw new Error('Pass the path of your Google Desktop client JSON.')
  const { installed } = JSON.parse(await readFile(file, 'utf8'))
  if (!installed?.client_id?.endsWith('.apps.googleusercontent.com') || !installed.client_secret) {
    throw new Error('Expected a Google Desktop client JSON.')
  }
  const client = { client_id: installed.client_id, client_secret: installed.client_secret }
  const code = await authorize(client)
  const options = { redirect: 'error', signal: AbortSignal.timeout(30_000) }
  const response = await fetch('https://oauth2.googleapis.com/token', {
    ...options, method: 'POST',
    body: new URLSearchParams({ ...client, ...code, grant_type: 'authorization_code', code_verifier: verifier }),
  })
  if (!response.ok) throw new Error('Google refused the code exchange. Check the client and repeat consent.')
  const token = await response.json()
  if (!token.refresh_token || !token.access_token || token.scope?.split(' ').sort().join(' ') !== scopes.slice().sort().join(' ')) {
    throw new Error('Expected offline consent for gmail.send and gmail.metadata only.')
  }
  const profile = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/profile', {
    ...options, headers: { Authorization: 'Bearer ' + token.access_token },
  })
  if (!profile.ok || (await profile.json()).emailAddress?.toLowerCase() !== account) {
    throw new Error('Could not verify the recruiting account. Check Gmail API access and the selected account.')
  }
  const dir = await mkdtemp(join(tmpdir(), 'tbc-gmail-'))
  const output = join(dir, 'oauth.json')
  await writeFile(output, JSON.stringify({ ...client, refresh_token: token.refresh_token }), { flag: 'wx', mode: 0o600 })
  console.log('Verified the recruiting mailbox. No messages were sent.')
  console.log('Private file for RECRUITING_GMAIL_OAUTH_JSON (Production only). Delete after import.')
  console.log(output)
}

setup().catch(error => {
  // Parser errors may include a fragment of the client configuration.
  console.error(error instanceof SyntaxError ? 'Invalid JSON.' : error.message)
  process.exitCode = 1
})
