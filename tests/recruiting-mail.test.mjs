// Email engine integration test (E4): real lib/server/recruiting/mail code against an isolated
// local Supabase stand-in (Postgres + PostgREST + storage shim, own temp dir and port base) and a
// fake Google token + Gmail API server. No network, no real data.
//
//   pnpm test:recruiting:mail
//   RECRUITING_MAIL_TEST_PORT_BASE=55480 (default) picks the stand-in's ports (base+1..base+3).
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { createClient } from '@supabase/supabase-js'
import { loadConfig, REPO_ROOT } from '../scripts/local-stack/lib.mjs'
import { parseHeaders, startFakeGoogle } from './helpers/fake-google.mjs'

const require = createRequire(import.meta.url)
const ts = require('typescript')

// ---------------------------------------------------------------------------------------------
// Load the TypeScript modules (path alias `@/`, `server-only` stubbed) in this realm.
// ---------------------------------------------------------------------------------------------
const moduleCache = new Map()
function loadTs(file) {
  const path = resolve(file)
  if (moduleCache.has(path)) return moduleCache.get(path).exports
  const loaded = { exports: {} }
  moduleCache.set(path, loaded)
  const code = ts.transpileModule(readFileSync(path, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText
  const localRequire = (id) => {
    if (id === 'server-only') return {}
    if (id.startsWith('@/')) return loadTs(resolveTs(join(REPO_ROOT, id.slice(2))))
    if (id.startsWith('.')) return loadTs(resolveTs(join(dirname(path), id)))
    return require(id)
  }
  new Function('exports', 'require', 'module', '__filename', '__dirname', code)(loaded.exports, localRequire, loaded, path, dirname(path))
  return loaded.exports
}
function resolveTs(base) {
  for (const candidate of [`${base}.ts`, `${base}.tsx`, join(base, 'index.ts')]) {
    try { readFileSync(candidate); return candidate } catch { /* next */ }
  }
  throw new Error(`cannot resolve ${base}`)
}

// ---------------------------------------------------------------------------------------------
// Stand-in, fake Google, helpers
// ---------------------------------------------------------------------------------------------
const MAILBOX = 'recruiting@tum-blockchain.com'
const CYCLE = 'wise-2026-27'
const OFF_CYCLE = 'sose-2026'
const CLOSED_CYCLE = 'sose-2025'
const PRESIDENT = 1
const DAY = 86_400_000
const portBase = process.env.RECRUITING_MAIL_TEST_PORT_BASE || '55480'
const dir = mkdtempSync(join(tmpdir(), 'recruiting-mail-test-'))
chmodSync(dir, 0o755)
const stackEnv = { ...process.env, LOCAL_STACK_DIR: dir, LOCAL_STACK_PORT_BASE: portBase }
const stackConfig = loadConfig(stackEnv)
const stack = (command) => {
  const result = spawnSync(process.execPath, [join(REPO_ROOT, 'scripts/local-stack/stack.mjs'), command], { env: stackEnv, encoding: 'utf8' })
  if (result.status !== 0) throw new Error(`stack ${command} failed:\n${result.stdout}\n${result.stderr}`)
}
const sql = (query) => execFileSync(join(stackConfig.pgBin, 'psql'), ['-X', '-qAt', '-v', 'ON_ERROR_STOP=1', stackConfig.databaseUrl], { input: query, encoding: 'utf8' }).trim()
const q = (value) => (value === null || value === undefined ? 'null' : `'${String(value).replace(/'/g, "''")}'`)
const json = (query) => JSON.parse(sql(query) || 'null')

let google, db, mail
const env = (overrides = {}) => {
  process.env.RECRUITING_FAKE_GMAIL_PORT = new URL(google.base).port
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
}

const ratings = { Marketing: 1, 'Legal & Finance': 2, Industry: 3, 'IT & Development': 4, 'Web3 Talents': 5, 'External Relations': 0, Research: 1 }
let applicantCounter = 0
function addApplication({ cycle = CYCLE, cvPath = null, name } = {}) {
  const n = ++applicantCounter
  const email = `applicant${n}@example.invalid`
  const payload = {
    full_name: name ?? `Applicant Nummer${n}`, email, linkedin_url: 'linkedin.com/in/x', in_munich: true, university: 'TUM',
    subject: 'Informatics', degree: 'Bachelor', semester: '3', blockchain_connection: 'Synthetic', proud_projects: 'Synthetic',
    stand_out: 'Synthetic', hackathon_before: false, department_ratings: ratings, hours_per_week: 10, onboarding_available: true,
    privacy_consent: true,
  }
  const result = json(`select public.recruiting_add_manual_application(${PRESIDENT}, ${q(cycle)}, ${q(JSON.stringify(payload))}::jsonb, ${q(cvPath)})::text`)
  assert.equal(result.ok, true, JSON.stringify(result))
  return { id: result.application_id, email }
}
const transition = (id, action, payload = {}) =>
  json(`select public.recruiting_transition(${PRESIDENT}, ${q(id)}::uuid, ${q(action)}, ${q(JSON.stringify(payload))}::jsonb, null)::text`)
const app = (id) => json(`select to_jsonb(a)::text from public.recruiting_applications a where id = ${q(id)}::uuid`)
const message = (id) => json(`select to_jsonb(m)::text from public.recruiting_messages m where id = ${q(id)}::uuid`)
const messagesOf = (id) => json(`select coalesce(jsonb_agg(to_jsonb(m) order by m.created_at), '[]')::text from public.recruiting_messages m where application_id = ${q(id)}::uuid`)
const sendsFor = (messageId) => google.state.sends.filter((send) => parseHeaders(send.raw).some((h) => h.name === 'X-TBC-Recruiting-Message' && h.value === messageId))
const invite = (id) => {
  const result = transition(id, 'invite')
  assert.equal(result.ok, true, JSON.stringify(result))
  assert.ok(result.message_id)
  return result.message_id
}
const decodePart = (raw, type) => {
  const part = raw.split(/--tbc-[0-9a-f]+/).find((chunk) => chunk.includes(`Content-Type: ${type}`))
  return Buffer.from(part.split('\r\n\r\n')[1].replace(/\r\n/g, ''), 'base64').toString('utf8')
}

before(async () => {
  stack('start')
  google = await startFakeGoogle({ mailbox: MAILBOX })
  process.env.NEXT_PUBLIC_SUPABASE_URL = stackConfig.apiUrl
  process.env.SUPABASE_SERVICE_ROLE_KEY = stackConfig.serviceRoleKey
  env()
  db = createClient(stackConfig.apiUrl, stackConfig.serviceRoleKey, { auth: { persistSession: false, autoRefreshToken: false } })
  sql(`
    update public.members_main set booking_url = 'https://cal.example.invalid/pat' where id = ${PRESIDENT};
    insert into public.recruiting_cycles(id, name, opens_at, closes_at, screening_due_at, automation_enabled)
      values (${q(CYCLE)}, 'Winter semester 2026/27', now() - interval '20 days', now() + interval '5 days', now() + interval '40 days', true),
             (${q(OFF_CYCLE)}, 'Summer semester 2026 (import)', now() - interval '60 days', now() - interval '50 days', now() + interval '30 days', false),
             (${q(CLOSED_CYCLE)}, 'Summer semester 2025', now() - interval '400 days', now() - interval '380 days', now() - interval '370 days', true)
      on conflict (id) do nothing;`)
  mail = {
    templates: loadTs('lib/recruiting/templates.ts'),
    config: loadTs('lib/server/recruiting/mail/config.ts'),
    auth: loadTs('lib/server/recruiting/mail/googleAuth.ts'),
    mime: loadTs('lib/server/recruiting/mail/mime.ts'),
    dispatch: loadTs('lib/server/recruiting/mail/dispatch.ts'),
    sync: loadTs('lib/server/recruiting/mail/sync.ts'),
    store: loadTs('lib/server/recruiting/mail/store.ts'),
    followUps: loadTs('lib/server/recruiting/mail/followUps.ts'),
    cv: loadTs('lib/server/recruiting/mail/cvCheck.ts'),
  }
})

after(async () => {
  await google?.close()
  try { stack('stop') } finally { rmSync(dir, { recursive: true, force: true }) }
})

// ---------------------------------------------------------------------------------------------
// Tests (run in order; later ones build on earlier state)
// ---------------------------------------------------------------------------------------------

test('missing configuration: dispatch reports not_configured and leaves the message queued', async () => {
  const { id } = addApplication()
  const messageId = invite(id)
  env({ RECRUITING_FAKE_GMAIL_PORT: undefined })
  assert.deepEqual(await mail.dispatch.dispatchMessage(messageId), { ok: false, error: 'not_configured' })
  assert.equal((await mail.dispatch.processOutbox(10)).error, 'not_configured')
  assert.equal((await mail.sync.syncGmail()).error, 'not_configured')
  env({ RECRUITING_FAKE_GMAIL_PORT: '{"client_email":"x"}' })
  assert.equal(mail.config.getMailConfig().ok, false)
  env()
  const row = message(messageId)
  assert.equal(row.state, 'queued')
  assert.equal(row.attempts, 0)
  // Now configured: it goes out.
  assert.deepEqual(await mail.dispatch.dispatchMessage(messageId), { ok: true })
  assert.equal(message(messageId).state, 'sent')
})

test('OAuth refresh verifies the account and scopes, caches the token and rejects Preview', async () => {
  const { config } = mail.config.getMailConfig()
  const before = google.state.tokenRequests
  await mail.auth.getGmailAccessToken(config)
  assert.equal(google.state.tokenRequests, before)
  const credentials = JSON.stringify({ client_id: 'id', client_secret: 'secret', refresh_token: 'refresh' })
  const prod = { VERCEL_ENV: 'production', RECRUITING_GMAIL_OAUTH_JSON: credentials }
  assert.equal(mail.config.getMailConfig(prod).ok, true)
  assert.equal(mail.config.getMailConfig({ ...prod, VERCEL_ENV: 'preview' }).ok, false)
  assert.equal(mail.config.getMailConfig({ ...prod, RECRUITING_FAKE_GMAIL_PORT: '5500' }).ok, false)
  assert.equal(mail.config.getMailConfig({ MAILGUN_API_KEY: 'unrelated' }).ok, false)
  mail.auth.invalidateGmailAccessToken(config)
  const { account, scope } = google.state
  google.state.account = 'other@example.invalid'
  await assert.rejects(mail.auth.getGmailAccessToken(config), /authorized recruiting mailbox/)
  google.state.account = account
  google.state.scope = scope.split(' ')[0]
  await assert.rejects(mail.auth.getGmailAccessToken(config), /OAuth grant/)
  google.state.scope = scope
  await mail.auth.getGmailAccessToken(config)
  google.state.tokens.clear() // Exercise the 401 refresh path on the next send.
})

test('MIME: headers, UTF-8 encoding, multipart parts, no header injection', () => {
  const raw = mail.mime.buildMimeMessage({
    from: { email: MAILBOX, name: 'TUM Blockchain Club' },
    to: { email: 'a@example.invalid', name: 'Jürgen "JJ" Groß' },
    replyTo: MAILBOX,
    subject: 'Willkommen, Jürgen! 🎉 '.repeat(4) + '\r\nBcc: evil@example.invalid',
    text: 'Hallo Jürgen\nZeile 2',
    html: '<p>Hallo Jürgen</p>',
    inReplyTo: '<abc@mail.gmail.example>',
    references: ['<root@mail.gmail.example>', 'not-an-id', '<abc@mail.gmail.example>'],
    extraHeaders: { 'X-TBC-Recruiting-Message': 'id-1', 'Bad Header': 'x' },
  })
  const [head] = raw.split('\r\n\r\n')
  assert.ok(!/\n(?!\r)|[^\r]\n/.test(raw.replace(/\r\n/g, '')), 'only CRLF line ends')
  assert.match(head, /^From: "TUM Blockchain Club" <recruiting@tum-blockchain\.com>$/m)
  assert.match(head, /^To: =\?UTF-8\?B\?[A-Za-z0-9+/=]+\?= <a@example\.invalid>$/m)
  assert.match(head, /^Reply-To: recruiting@tum-blockchain\.com$/m)
  assert.match(head, /^In-Reply-To: <abc@mail\.gmail\.example>$/m)
  assert.match(head, /^References: <root@mail\.gmail\.example>\r\n <abc@mail\.gmail\.example>$/m)
  assert.match(head, /^MIME-Version: 1\.0$/m)
  assert.match(head, /^Content-Type: multipart\/alternative; boundary="tbc-[0-9a-f]+"$/m)
  assert.match(head, /^X-TBC-Recruiting-Message: id-1$/m)
  assert.doesNotMatch(head, /^Bcc:/m)
  assert.doesNotMatch(head, /Bad Header/)
  const headers = parseHeaders(raw)
  const subject = headers.find((h) => h.name === 'Subject').value
  for (const word of subject.split(' ')) {
    assert.ok(word.length <= 75, 'encoded word ≤ 75 chars')
    assert.match(word, /^=\?UTF-8\?B\?[A-Za-z0-9+/=]+\?=$/)
  }
  const decoded = subject.split(' ').map((word) => Buffer.from(word.slice(10, -2), 'base64').toString('utf8')).join('')
  assert.equal(decoded, ('Willkommen, Jürgen! 🎉 '.repeat(4) + '\r\nBcc: evil@example.invalid').replace(/[\u0000-\u001f]+/g, ' ').trim())
  const to = headers.find((h) => h.name === 'To').value
  assert.equal(Buffer.from(/\?B\?(.+)\?=/.exec(to)[1], 'base64').toString('utf8'), 'Jürgen "JJ" Groß')
  assert.equal(decodePart(raw, 'text/plain'), 'Hallo Jürgen\r\nZeile 2')
  assert.equal(decodePart(raw, 'text/html'), '<p>Hallo Jürgen</p>')
  assert.match(mail.mime.toGmailRaw(raw), /^[A-Za-z0-9_-]+$/)
  assert.throws(() => mail.mime.buildMimeMessage({ from: { email: MAILBOX }, to: { email: 'a@example.invalid\r\nBcc: x@example.invalid' }, subject: 's', text: 't', html: 'h' }))
  assert.equal(mail.mime.parseEmailAddress('"Doe, Jane" <Jane.Doe@Example.invalid>'), 'jane.doe@example.invalid')
})

test('dispatch: renders the stored template, sends from recruiting@ and stores the result', async () => {
  const { id, email } = addApplication({ name: 'Zoë <b>Test</b>' })
  const messageId = invite(id)
  const result = await mail.dispatch.dispatchMessage(messageId)
  assert.deepEqual(result, { ok: true })
  const [send] = sendsFor(messageId)
  const headers = parseHeaders(send.raw)
  const header = (name) => headers.find((h) => h.name === name)?.value
  assert.equal(header('From'), '"TUM Blockchain Club" <recruiting@tum-blockchain.com>')
  assert.equal(header('Reply-To'), MAILBOX)
  assert.doesNotMatch(send.raw.split('\r\n\r\n')[0], /^(?:bcc|cc):/im)
  assert.equal(headers.filter((h) => h.name.toLowerCase() === 'to').length, 1)
  assert.match(header('To'), new RegExp(`<${email}>$`))
  assert.equal(send.requestedThreadId, null, 'a new conversation')
  const html = decodePart(send.raw, 'text/html')
  assert.match(html, /href="https:\/\/cal\.example\.invalid\/pat"/)
  assert.doesNotMatch(html, /<b>Test/)
  const row = message(messageId)
  assert.equal(row.state, 'sent')
  assert.equal(row.gmail_message_id, send.id)
  assert.equal(row.gmail_thread_id, send.threadId)
  assert.match(row.rfc_message_id, /^<.+@mail\.gmail\.example>$/)
  assert.equal(row.subject, "Let's talk: your interview with TUM Blockchain Club")
  assert.ok(row.body_html.includes('cal.example.invalid/pat'))
  assert.ok(row.body_text.includes('https://cal.example.invalid/pat'))
  const application = app(id)
  assert.ok(application.last_outbound_at)
  assert.equal(application.gmail_thread_id, send.threadId)
  // Dispatching again does not send twice.
  assert.deepEqual(await mail.dispatch.dispatchMessage(messageId), { ok: true })
  assert.equal(sendsFor(messageId).length, 1)
})

test('dispatch failure: transient error backs off, permanent error fails at once, cron retries', async () => {
  const { id } = addApplication()
  const messageId = invite(id)
  google.state.sendFailures.push(500)
  const failed = await mail.dispatch.dispatchMessage(messageId)
  assert.equal(failed.ok, false)
  let row = message(messageId)
  assert.equal(row.state, 'queued')
  assert.equal(row.attempts, 1)
  assert.match(row.last_error, /500/)
  assert.ok(Date.parse(row.next_attempt_at) > Date.now() + 30_000, 'backoff of about a minute')
  // Not due yet: the cron leaves it alone.
  assert.equal((await mail.dispatch.processOutbox(10)).processed, 0)
  sql(`update public.recruiting_messages set next_attempt_at = now() where id = ${q(messageId)}`)
  const run = await mail.dispatch.processOutbox(10)
  assert.equal(run.sent, 1)
  row = message(messageId)
  assert.equal(row.state, 'sent')
  assert.equal(row.attempts, 2)
  assert.equal(sendsFor(messageId).length, 1)

  const other = addApplication()
  const rejected = transition(other.id, 'reject')
  google.state.sendFailures.push(400)
  assert.equal((await mail.dispatch.dispatchMessage(rejected.message_id)).ok, false)
  row = message(rejected.message_id)
  assert.equal(row.state, 'failed')
  assert.match(row.last_error, /400/)
  assert.equal(sql(`select count(*) from public.recruiting_events where type = 'message_failed' and payload->>'message_id' = ${q(rejected.message_id)}`), '1')

  // Manual retry: failed → queued now → sent.
  const retried = json(`select public.recruiting_mail_retry_message(${PRESIDENT}, ${q(other.id)}::uuid, ${q(rejected.message_id)}::uuid)::text`)
  assert.deepEqual(retried, { ok: true, state: 'queued' })
  assert.equal(json(`select public.recruiting_mail_retry_message(10, ${q(other.id)}::uuid, ${q(rejected.message_id)}::uuid)::text`).error, 'forbidden')
  assert.deepEqual(await mail.dispatch.dispatchMessage(rejected.message_id), { ok: true })
  assert.equal(json(`select public.recruiting_mail_retry_message(${PRESIDENT}, ${q(other.id)}::uuid, ${q(rejected.message_id)}::uuid)::text`).error, 'invalid_state')
})

test('never double-sends under concurrent dispatch and cron', async () => {
  const ids = []
  for (let i = 0; i < 4; i++) ids.push(invite(addApplication().id))
  await Promise.all([
    ...ids.map((messageId) => mail.dispatch.dispatchMessage(messageId)),
    mail.dispatch.processOutbox(10),
    mail.dispatch.processOutbox(10),
    ...ids.map((messageId) => mail.dispatch.dispatchMessage(messageId)),
  ])
  for (const messageId of ids) {
    assert.equal(sendsFor(messageId).length, 1, 'exactly one send')
    assert.equal(message(messageId).state, 'sent')
  }
})

test('a message stuck in sending after a crash is not sent again if Gmail already has it', async () => {
  const { id } = addApplication()
  const messageId = invite(id)
  // First attempt: claimed and sent, then the worker "crashed" before marking it sent.
  sql(`select count(*) from public.recruiting_claim_messages(1, ${q(messageId)}::uuid)`)
  const config = mail.config.getMailConfig().config
  const raw = mail.mime.buildMimeMessage({ from: { email: MAILBOX }, to: { email: 'x@example.invalid' }, subject: 's', text: 't', html: 'h', extraHeaders: { 'X-TBC-Recruiting-Message': messageId } })
  const { gmailSend } = loadTs('lib/server/recruiting/mail/gmail.ts')
  const first = await gmailSend(config, mail.mime.toGmailRaw(raw))
  sql(`update public.recruiting_messages set claimed_at = now() - interval '20 minutes' where id = ${q(messageId)}`)
  const run = await mail.dispatch.processOutbox(10)
  assert.equal(run.sent, 1)
  assert.equal(sendsFor(messageId).length, 1)
  assert.equal(message(messageId).gmail_message_id, first.id)
})

test('follow-ups: 4 and 8 days in the same thread, then unresponsive; automation off sends nothing', async () => {
  sql('update public.recruiting_gmail_sync set history_id = null')
  assert.equal((await mail.followUps.runFollowUps()).error, 'gmail_sync_stale')
  assert.equal((await mail.sync.syncGmail()).initialized, true)
  const { id } = addApplication({ name: 'Follow Up' })
  const inviteId = invite(id)
  await mail.dispatch.dispatchMessage(inviteId)
  const inviteRow = message(inviteId)
  const offApp = addApplication({ cycle: OFF_CYCLE })
  const offResult = transition(offApp.id, 'invite')
  assert.equal(offResult.message_id, null)
  sql(`update public.recruiting_applications set next_follow_up_at = now() - interval '1 day', last_outbound_at = now() - interval '5 days' where id = ${q(offApp.id)}`)

  const now = Date.now()
  // Not yet due after 3 days.
  let run = await mail.followUps.runFollowUps(new Date(now + 3 * DAY))
  assert.equal(messagesOf(id).length, 1)
  run = await mail.followUps.runFollowUps(new Date(now + 4 * DAY + 60_000))
  assert.equal(run.ok, true)
  let rows = messagesOf(id)
  assert.equal(rows.length, 2)
  const first = rows[1]
  assert.equal(first.template_key, 'interview_invite_follow_up')
  assert.equal(first.variables.follow_up_number, '1')
  assert.equal(first.variables.booking_link, 'https://cal.example.invalid/pat')
  assert.equal(first.state, 'sent')
  assert.equal(first.gmail_thread_id, inviteRow.gmail_thread_id, 'same thread')
  const [send] = sendsFor(first.id)
  assert.equal(send.requestedThreadId, inviteRow.gmail_thread_id)
  const headers = parseHeaders(send.raw)
  assert.equal(headers.find((h) => h.name === 'In-Reply-To').value, inviteRow.rfc_message_id)
  assert.equal(headers.find((h) => h.name === 'References').value, inviteRow.rfc_message_id)
  assert.equal(headers.find((h) => h.name === 'Subject').value, `Re: ${inviteRow.subject}`)
  assert.equal(app(id).follow_up_count, 1)
  assert.equal(messagesOf(offApp.id).length, 0, 'automation off: nothing queued')

  // Running again at the same time does nothing.
  await mail.followUps.runFollowUps(new Date(now + 4 * DAY + 60_000))
  assert.equal(messagesOf(id).length, 2)

  await mail.followUps.runFollowUps(new Date(now + 8 * DAY + 120_000))
  rows = messagesOf(id)
  assert.equal(rows.length, 3)
  assert.equal(rows[2].variables.follow_up_number, '2')
  const second = parseHeaders(sendsFor(rows[2].id)[0].raw)
  assert.equal(second.find((h) => h.name === 'References').value.replace(/\s+/g, ' '), `${inviteRow.rfc_message_id} ${rows[1].rfc_message_id}`)
  assert.equal(app(id).follow_up_count, 2)
  assert.equal(app(id).unresponsive_at, null)

  await mail.followUps.runFollowUps(new Date(now + 12 * DAY + 180_000))
  const done = app(id)
  assert.ok(done.unresponsive_at)
  assert.equal(done.next_follow_up_at, null)
  assert.equal(messagesOf(id).length, 3)
  assert.equal(sql(`select count(*) from public.recruiting_events where application_id = ${q(id)} and type = 'marked_unresponsive'`), '1')
  assert.equal(messagesOf(offApp.id).length, 0)
})

test('follow-ups stop on a stage change and on a reply; acceptance follow-ups', async () => {
  const now = Date.now()
  const scheduled = addApplication()
  await mail.dispatch.dispatchMessage(invite(scheduled.id))
  assert.equal(transition(scheduled.id, 'schedule', { interview_at: new Date(now + 2 * DAY).toISOString() }).ok, true)
  assert.equal(app(scheduled.id).next_follow_up_at, null)

  const replied = addApplication()
  const inviteId = invite(replied.id)
  await mail.dispatch.dispatchMessage(inviteId)
  // Applicant answers in the thread; the sync records it before the follow-up is due.
  google.receive({ from: `Applicant <${replied.email}>`, threadId: message(inviteId).gmail_thread_id })
  // (Sync initialises on first run, so run it once before and once after.)
  sql(`update public.recruiting_gmail_sync set history_id = ${q(String(google.state.historyId - 1))}`)
  const synced = await mail.sync.syncGmail()
  assert.equal(synced.ok, true)
  assert.equal(app(replied.id).next_follow_up_at, null)

  const accepted = addApplication()
  const acceptance = transition(accepted.id, 'accept', { final_department: 'Research' })
  await mail.dispatch.dispatchMessage(acceptance.message_id)
  await mail.followUps.runFollowUps(new Date(now + 4 * DAY + 60_000))
  for (const stopped of [scheduled.id, replied.id]) assert.equal(messagesOf(stopped).filter((m) => m.template_key?.endsWith('follow_up')).length, 0)
  const followUp = messagesOf(accepted.id).find((m) => m.template_key === 'acceptance_follow_up')
  assert.equal(followUp.state, 'sent')
  assert.equal(followUp.gmail_thread_id, message(acceptance.message_id).gmail_thread_id)

  // A queued follow-up that becomes obsolete before it is sent is cancelled, not sent.
  const obsolete = addApplication()
  await mail.dispatch.dispatchMessage(invite(obsolete.id))
  await mail.store.queueFollowUps(new Date(now + 4 * DAY + 60_000))
  const pending = messagesOf(obsolete.id).find((m) => m.template_key === 'interview_invite_follow_up')
  assert.equal(pending.state, 'queued')
  transition(obsolete.id, 'reject')
  const rejection = messagesOf(obsolete.id).find((m) => m.template_key === 'rejection')
  await mail.dispatch.dispatchMessage(pending.id)
  assert.equal(message(pending.id).state, 'failed')
  assert.equal(message(pending.id).last_error, 'follow_up_obsolete')
  assert.equal(sendsFor(pending.id).length, 0)
  await mail.dispatch.dispatchMessage(rejection.id)
})

test('gmail sync: initialises, matches by thread then sender, board replies, idempotent, history expiry', async () => {
  sql(`update public.recruiting_gmail_sync set history_id = null`)
  const init = await mail.sync.syncGmail()
  assert.equal(init.initialized, true)
  const start = google.state.historyId
  assert.equal(sql(`select history_id from public.recruiting_gmail_sync`), String(start))

  const threaded = addApplication()
  const inviteId = invite(threaded.id)
  await mail.dispatch.dispatchMessage(inviteId)
  const threadId = message(inviteId).gmail_thread_id
  const bySender = addApplication()
  const closedApp = addApplication({ cycle: CLOSED_CYCLE })

  const reply = google.receive({ from: `"Applicant" <${threaded.email.toUpperCase()}>`, threadId })
  const fresh = google.receive({ from: bySender.email, subject: 'Question' })
  const board = google.receive({ from: `TUM Blockchain Club <${MAILBOX}>`, to: threaded.email, threadId, labelIds: ['SENT'] })
  google.receive({ from: 'stranger@example.invalid' })
  google.receive({ from: closedApp.email })
  google.receive({ from: threaded.email, labelIds: ['SPAM'] })

  const before = app(threaded.id)
  const result = await mail.sync.syncGmail()
  assert.equal(result.ok, true)
  assert.equal(result.recorded, 3)

  const inbound = messagesOf(threaded.id).find((m) => m.gmail_message_id === reply.id)
  assert.equal(inbound.direction, 'in')
  assert.equal(inbound.state, 'received')
  assert.equal(inbound.subject, null)
  assert.equal(inbound.body_text, null)
  assert.equal(inbound.rfc_message_id, `<${reply.id}@mail.gmail.example>`)
  const updated = app(threaded.id)
  assert.equal(Date.parse(updated.last_inbound_at), Number(reply.internalDate))
  assert.equal(updated.next_follow_up_at, null)
  assert.ok(Date.parse(updated.last_outbound_at) >= Date.parse(before.last_outbound_at))
  const boardRow = messagesOf(threaded.id).find((m) => m.gmail_message_id === board.id)
  assert.equal(boardRow.direction, 'out')
  assert.equal(boardRow.state, 'sent')
  assert.equal(boardRow.template_key, null)
  assert.equal(Date.parse(updated.last_outbound_at), Number(board.internalDate))
  assert.equal(messagesOf(bySender.id).find((m) => m.gmail_message_id === fresh.id).direction, 'in')
  assert.ok(app(bySender.id).last_inbound_at)
  assert.equal(messagesOf(closedApp.id).length, 0, 'closed cycles are not matched by sender')
  // Our own sent message was not recorded a second time.
  assert.equal(sql(`select count(*) from public.recruiting_messages where gmail_message_id = ${q(message(inviteId).gmail_message_id)}`), '1')

  // Idempotent: the same history again records nothing.
  const count = sql(`select count(*) from public.recruiting_messages`)
  sql(`update public.recruiting_gmail_sync set history_id = ${q(String(start))}`)
  const again = await mail.sync.syncGmail()
  assert.equal(again.recorded, 0)
  assert.equal(sql(`select count(*) from public.recruiting_messages`), count)
  assert.equal(sql(`select count(*) from public.recruiting_events where type = 'reply_received' and application_id = ${q(threaded.id)}`), '1')

  // An expired history cursor must block reminders until missing replies are accounted for.
  google.state.minHistoryId = google.state.historyId + 1
  sql(`update public.recruiting_gmail_sync set history_id = '5'`)
  google.receive({ from: threaded.email, threadId })
  assert.equal((await mail.sync.syncGmail()).error, 'history_expired')
  assert.equal(sql('select history_id from public.recruiting_gmail_sync'), '5')
  assert.equal((await mail.followUps.runFollowUps()).error, 'gmail_sync_stale')
  google.state.minHistoryId = 0
  assert.equal((await mail.sync.syncGmail()).ok, true)
  assert.equal(sql(`select coalesce(last_error, '') from public.recruiting_gmail_sync`), '')
})

test('group forwards, Reply all and historical Bcc copies are classified once without bodies', async () => {
  const applicant = addApplication()
  await mail.dispatch.dispatchMessage(invite(applicant.id))
  const reply = google.receive({ from: MAILBOX })
  reply.headers.push({ name: 'X-Original-Sender', value: applicant.email })
  const board = google.receive({ from: 'board@tum-blockchain.com', to: applicant.email })
  board.headers.push({ name: 'Cc', value: MAILBOX })
  const own = google.receive({ from: MAILBOX, to: applicant.email })
  own.headers.push({ name: 'X-BeenThere', value: MAILBOX }, { name: 'X-TBC-Recruiting-Message', value: 'copy' })
  google.receive({ from: applicant.email, to: 'unrelated@example.invalid' })
  const result = await mail.sync.syncGmail()
  assert.equal(result.recorded, 2)
  const rows = messagesOf(applicant.id)
  assert.equal(rows.find(m => m.gmail_message_id === reply.id).direction, 'in')
  assert.equal(rows.find(m => m.gmail_message_id === board.id).direction, 'out')
  assert.equal(app(applicant.id).next_follow_up_at, null)
})

test('cv check: valid PDF moved, invalid deleted, stale incoming uploads cleaned up', async () => {
  const bucket = db.storage.from('recruiting-cvs')
  const upload = async (name, bytes) => {
    const { error } = await bucket.upload(name, bytes, { contentType: name.endsWith('.docx') ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' : 'application/pdf', upsert: true })
    assert.equal(error, null, error?.message)
  }
  await upload('incoming/good.pdf', Buffer.from('%PDF-1.7\n% synthetic test file\n%%EOF\n'))
  await upload('incoming/bad.pdf', Buffer.from('<html>not a pdf</html>'))
  await upload('incoming/old-unused.pdf', Buffer.from('%PDF-1.4 old'))
  await upload('incoming/new-unused.pdf', Buffer.from('%PDF-1.4 new'))
  sql(`update storage.objects set created_at = now() - interval '2 days' where bucket_id = 'recruiting-cvs' and name = 'incoming/old-unused.pdf'`)
  const good = addApplication({ cvPath: 'incoming/good.pdf' })
  const bad = addApplication({ cvPath: 'incoming/bad.pdf' })
  assert.equal(app(good.id).cv_status, 'pending_check')

  await upload('incoming/test.docx', Buffer.from('synthetic word input'))
  const word = addApplication({ cvPath: 'incoming/test.docx' })
  const converted = Buffer.from('%PDF-1.7 synthetic output')
  const failed = await mail.cv.prepareApplicationCv(word.id, async () => { throw new Error('Worker offline') })
  assert.equal(failed.ok, false)
  assert.equal(app(word.id).cv_status, 'pending_check')
  assert.ok((await bucket.download('incoming/test.docx')).data)
  const prepared = await mail.cv.prepareApplicationCv(word.id, async (path) => {
    assert.equal(path, 'incoming/test.docx')
    return converted
  })
  assert.equal(prepared.ok_count, 1)
  assert.equal(prepared.deleted, 0)
  assert.equal(app(good.id).cv_status, 'pending_check')
  assert.equal(app(bad.id).cv_status, 'pending_check')
  assert.ok((await bucket.download('incoming/old-unused.pdf')).data)
  assert.equal((await mail.cv.prepareApplicationCv(word.id)).processed, 0)
  const result = await mail.cv.runCvCheck(5, async (_path, bytes) => {
    return bytes.toString().startsWith('%PDF-') ? bytes : null
  })
  const wordRow = app(word.id)
  assert.equal(wordRow.cv_path, `${CYCLE}/${word.id}.pdf`)
  assert.deepEqual(Buffer.from(await (await bucket.download(wordRow.cv_path)).data.arrayBuffer()), converted)
  assert.equal((await bucket.download('incoming/test.docx')).data, null)
  assert.equal(result.ok, true, result.error)
  assert.equal(result.ok_count, 1)
  assert.equal(result.invalid, 1)
  assert.equal(result.deleted, 1)

  const goodRow = app(good.id)
  assert.equal(goodRow.cv_status, 'ok')
  assert.equal(goodRow.cv_path, `${CYCLE}/${good.id}.pdf`)
  const moved = await bucket.download(goodRow.cv_path)
  assert.equal(Buffer.from(await moved.data.arrayBuffer()).subarray(0, 5).toString(), '%PDF-')
  assert.equal((await bucket.download('incoming/good.pdf')).data, null)
  const badRow = app(bad.id)
  assert.equal(badRow.cv_status, 'invalid')
  assert.equal(badRow.cv_path, null)
  assert.equal((await bucket.download('incoming/bad.pdf')).data, null)
  assert.equal((await bucket.download('incoming/old-unused.pdf')).data, null)
  assert.ok((await bucket.download('incoming/new-unused.pdf')).data)
  assert.equal(sql(`select count(*) from public.recruiting_events where type = 'cv_checked' and application_id in (${q(good.id)}::uuid, ${q(bad.id)}::uuid)`), '2')
  // Nothing left to do; updated_at (the concurrency token) was not touched by the job.
  assert.equal((await mail.cv.runCvCheck()).processed, 0)
})

test('rendered emails contain no leftover placeholders for the seeded templates', () => {
  const templates = json(`select jsonb_agg(to_jsonb(t))::text from public.recruiting_email_templates t`)
  const { RECRUITING_SAMPLE_VARIABLES } = loadTs('lib/recruiting/templateDefinitions.ts')
  for (const template of templates) {
    const rendered = mail.templates.renderEmail(template, RECRUITING_SAMPLE_VARIABLES)
    assert.deepEqual(rendered.unknownVariables, [], template.key)
    assert.deepEqual(mail.templates.findMissingVariables(template, RECRUITING_SAMPLE_VARIABLES, template.key), [], template.key)
    assert.doesNotMatch(rendered.html, /\{\{|tbcvar/)
  }
})

test('Preview needs a separate branch grant and exactly one test recipient, never a batch sender', () => {
  const credentials = JSON.stringify({ client_id: 'id', client_secret: 'secret', refresh_token: 'refresh' })
  const preview = {
    VERCEL_ENV: 'preview', VERCEL_GIT_COMMIT_REF: 'feat/recruiting', RECRUITING_PREVIEW_RECIPIENT: 'test@example.invalid',
    RECRUITING_GMAIL_OAUTH_JSON: credentials, RECRUITING_PREVIEW_GMAIL_JSON: credentials,
  }
  assert.equal(mail.config.getDispatchConfig(preview).config.previewRecipient, preview.RECRUITING_PREVIEW_RECIPIENT)
  assert.equal(mail.config.getMailConfig(preview).ok, false)
  for (const patch of [
    { VERCEL_GIT_COMMIT_REF: 'main' }, { RECRUITING_PREVIEW_GMAIL_JSON: '' },
    { RECRUITING_PREVIEW_RECIPIENT: '' }, { RECRUITING_PREVIEW_RECIPIENT: MAILBOX },
    { RECRUITING_PREVIEW_RECIPIENT: 'a@example.invalid,b@example.invalid' },
  ]) assert.equal(mail.config.getDispatchConfig({ ...preview, ...patch }).ok, false)
})

test('website confirmation trigger authenticates, targets one applicant and ignores retries', async (t) => {
  const { POST } = loadTs('app/api/recruiting/confirmations/route.ts')
  const { id, email } = addApplication()
  const key = crypto.randomUUID()
  const token = 'a'.repeat(64)
  const tokenHash = sql(`select public.recruiting_hash_token(${q(token)})`)
  const row = sql(`update public.recruiting_applications set source='website', idempotency_key=${q(key)},
      withdraw_token_hash=${q(tokenHash)} where id=${q(id)};
    select public.recruiting_queue_message(a, 'application_received', public.recruiting_applicant_variables(a) ||
      jsonb_build_object('withdraw_link','https://tum-blockchain.com/membership/withdraw?token=${token}'),null)
      from public.recruiting_applications a where a.id=${q(id)}`)
  const secret = 'x'.repeat(64)
  const post = (body, bearer = secret) => POST(new Request('https://example.invalid/api/recruiting/confirmations', {
    method: 'POST', headers: { Authorization: 'Bearer ' + bearer }, body: JSON.stringify(body),
  }))
  const submitted = { kind: 'application_received', key, cycleId: CYCLE }
  env({ RECRUITING_DISPATCH_SECRET: secret })
  t.after(() => env({ RECRUITING_DISPATCH_SECRET: undefined }))
  assert.equal((await post(submitted, 'y'.repeat(64))).status, 401)
  assert.equal((await post({ ...submitted, kind: 'acceptance' })).status, 400)
  assert.equal((await (await post({ ...submitted, cycleId: OFF_CYCLE })).json()).status, 'no_pending')
  const { config } = mail.config.getMailConfig()
  const preview = { ...config, previewRecipient: 'another@example.invalid' }
  t.mock.method(mail.config, 'getDispatchConfig', () => ({ ok: true, config: preview }))
  assert.equal((await (await post(submitted)).json()).status, 'skipped')
  assert.equal(message(row).attempts, 0)
  preview.previewRecipient = email
  assert.equal((await (await post(submitted)).json()).status, 'sent')
  assert.equal((await (await post(submitted)).json()).status, 'no_pending')
  assert.equal(sendsFor(row).length, 1)
  const raw = sendsFor(row)[0].raw
  assert.doesNotMatch(raw, /^(bcc|cc):/im)
  assert.match(decodePart(raw, 'text/plain'), /website-git-feat-recruiting-tumblockchains-projects\.vercel\.app/)
  assert.equal(json(`select public.recruiting_withdraw_application(${q(token)})::text`).status, 'withdrawn')
  const withdrawal = { kind: 'withdrawal_confirmed', key: tokenHash }
  assert.equal((await (await post(withdrawal)).json()).status, 'sent')
  assert.equal((await (await post(withdrawal)).json()).status, 'no_pending')
  const withdrawn = messagesOf(id).find(m => m.template_key === 'withdrawal_confirmed')
  assert.equal(sendsFor(withdrawn.id).length, 1)
  assert.doesNotMatch(sendsFor(withdrawn.id)[0].raw, /^(bcc|cc):/im)
})
