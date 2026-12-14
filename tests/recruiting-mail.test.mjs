// Email engine integration test (E4): real lib/server/recruiting/mail code against an isolated
// local Supabase stand-in (Postgres + PostgREST + storage shim, own temp dir and port base) and a
// fake Mailgun API. Inbound replies are signed route notifications as Mailgun would post them for
// the recruiting@ Google Group. No network, no real data.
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
import { parseHeaders, signedNotification, startFakeMailgun } from './helpers/fake-mailgun.mjs'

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
// Stand-in, fake Mailgun, helpers
// ---------------------------------------------------------------------------------------------
const MAILBOX = 'recruiting@tum-blockchain.com'
const MAILGUN_DOMAIN = 'mg.tum-blockchain.com'
const API_KEY = 'key-test-recruiting'
const SIGNING_KEY = 'signing-test-recruiting'
const BOARD = 'board.member@tum-blockchain.com'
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

let mailgun, db, mail
const env = (overrides = {}) => {
  process.env.MAILGUN_API_KEY = API_KEY
  process.env.MAILGUN_DOMAIN = MAILGUN_DOMAIN
  process.env.RECRUITING_MAILGUN_API_BASE = mailgun.base
  process.env.MAILGUN_WEBHOOK_SIGNING_KEY = SIGNING_KEY
  process.env.RECRUITING_MAILBOX = MAILBOX
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
}

const ratings = { Marketing: 1, 'Legal & Finance': 2, Industry: 3, 'IT & Development': 4, 'Web3 Talents': 5, 'External Affairs': 0, Research: 1 }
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
const sendsFor = (messageId) => mailgun.state.sends.filter((send) => parseHeaders(send.mime).some((h) => h.name === 'X-TBC-Recruiting-Message' && h.value === messageId))
const outboxId = (messageId) => `<recruiting.${messageId}@${MAILGUN_DOMAIN}>`
let inboundCounter = 0
/** Headers of one email as it reaches the group (Mailgun's message-headers list). */
const groupMail = ({ from, to = MAILBOX, cc = null, inReplyTo = null, references = null, extra = [], date = new Date() }) => {
  // Received dates have whole seconds: one second ahead keeps "after our email" in a fast test.
  const received = new Date(Date.now() + 1000).toUTCString().replace('GMT', '+0000')
  const headers = [['Received', `by mxa.eu.mailgun.org with SMTP id x; ${received}`], ['From', from], ['To', to],
    ['Subject', 'Re: hello'], ['Date', date.toUTCString()],
    ['Message-Id', `<inbound.${++inboundCounter}@mail.example.invalid>`]]
  if (cc) headers.push(['Cc', cc])
  if (inReplyTo) headers.push(['In-Reply-To', inReplyTo])
  if (references) headers.push(['References', references])
  return [...headers, ...extra]
}
const deliver = (headers) => mail.inbound.handleInbound(headers)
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
  mailgun = await startFakeMailgun({ apiKey: API_KEY, domain: MAILGUN_DOMAIN })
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
    mime: loadTs('lib/server/recruiting/mail/mime.ts'),
    mailgun: loadTs('lib/server/recruiting/mail/mailgun.ts'),
    dispatch: loadTs('lib/server/recruiting/mail/dispatch.ts'),
    inbound: loadTs('lib/server/recruiting/mail/inbound.ts'),
    route: loadTs('app/api/recruiting/mail/inbound/route.ts'),
    followUps: loadTs('lib/server/recruiting/mail/followUps.ts'),
    cv: loadTs('lib/server/recruiting/mail/cvCheck.ts'),
  }
})

after(async () => {
  await mailgun?.close()
  try { stack('stop') } finally { rmSync(dir, { recursive: true, force: true }) }
})

// ---------------------------------------------------------------------------------------------
// Tests (run in order; later ones build on earlier state)
// ---------------------------------------------------------------------------------------------

test('missing configuration: dispatch reports not_configured and leaves the message queued', async () => {
  const { id } = addApplication()
  const messageId = invite(id)
  env({ MAILGUN_API_KEY: undefined })
  assert.deepEqual(await mail.dispatch.dispatchMessage(messageId), { ok: false, error: 'not_configured' })
  assert.equal((await mail.dispatch.processOutbox(10)).error, 'not_configured')
  env({ MAILGUN_DOMAIN: 'not a domain' })
  assert.equal(mail.config.getMailConfig().ok, false)
  env()
  const row = message(messageId)
  assert.equal(row.state, 'queued')
  assert.equal(row.attempts, 0)
  // Now configured: it goes out.
  assert.deepEqual(await mail.dispatch.dispatchMessage(messageId), { ok: true })
  assert.equal(message(messageId).state, 'sent')
})

test('Mailgun: basic auth with the API key, EU API by default, group address from the environment', () => {
  assert.equal(mailgun.state.sends.length, 1)
  const config = mail.config.getMailConfig({ MAILGUN_API_KEY: 'k' })
  assert.equal(config.ok, true)
  assert.equal(config.config.mailgunApiBase, 'https://api.eu.mailgun.net')
  assert.equal(config.config.mailgunDomain, 'mg.tum-blockchain.com')
  assert.equal(config.config.mailbox, 'recruiting@tum-blockchain.com')
  assert.equal(mail.config.getMailConfig({ MAILGUN_API_KEY: 'k', MAILGUN_REGION: 'us' }).config.mailgunApiBase, 'https://api.mailgun.net')
  assert.equal(mail.config.getRecruitingMailbox({ RECRUITING_MAILBOX: 'Team@Example.org' }), 'team@example.org')
})

test('MIME: headers, UTF-8 encoding, multipart parts, no header injection', () => {
  const raw = mail.mime.buildMimeMessage({
    from: { email: MAILBOX, name: 'TUM Blockchain Club' },
    to: { email: 'a@example.invalid', name: 'Jürgen "JJ" Groß' },
    replyTo: MAILBOX,
    subject: 'Willkommen, Jürgen! 🎉 '.repeat(4) + '\r\nBcc: evil@example.invalid',
    messageId: '<recruiting.1@mg.example.invalid>',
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
  assert.match(head, /^Message-ID: <recruiting\.1@mg\.example\.invalid>$/m)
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
  assert.throws(() => mail.mime.buildMimeMessage({ from: { email: MAILBOX }, to: { email: 'a@example.invalid\r\nBcc: x@example.invalid' }, subject: 's', text: 't', html: 'h' }))
  assert.equal(mail.mime.parseEmailAddress('"Doe, Jane" <Jane.Doe@Example.invalid>'), 'jane.doe@example.invalid')
  assert.deepEqual(mail.mime.parseEmailAddresses('"Doe, Jane" <Jane@Example.invalid>, b@example.invalid; C <c@example.invalid>'),
    ['jane@example.invalid', 'b@example.invalid', 'c@example.invalid'])
  assert.deepEqual(mail.mime.parseMessageIds('<a@x.invalid>\r\n <b@y.invalid> junk'), ['<a@x.invalid>', '<b@y.invalid>'])
})

test('dispatch: renders the stored template, sends from recruiting@ and stores the result', async () => {
  const { id, email } = addApplication({ name: 'Zoë <b>Test</b>' })
  const messageId = invite(id)
  const result = await mail.dispatch.dispatchMessage(messageId)
  assert.deepEqual(result, { ok: true })
  const [send] = sendsFor(messageId)
  const headers = parseHeaders(send.mime)
  const header = (name) => headers.find((h) => h.name === name)?.value
  assert.equal(header('From'), '"TUM Blockchain Club" <recruiting@tum-blockchain.com>')
  assert.equal(header('Reply-To'), MAILBOX)
  assert.match(header('To'), new RegExp(`<${email}>$`))
  assert.equal(header('Cc'), undefined, 'the group copy is an envelope recipient, not a visible Cc')
  assert.equal(header('Message-ID'), outboxId(messageId))
  assert.equal(header('In-Reply-To'), undefined, 'a new conversation')
  assert.deepEqual(send.to, [email, MAILBOX])
  const html = decodePart(send.mime, 'text/html')
  assert.match(html, /href="https:\/\/cal\.example\.invalid\/pat"/)
  assert.doesNotMatch(html, /<b>Test/)
  const row = message(messageId)
  assert.equal(row.state, 'sent')
  assert.equal(row.gmail_message_id, outboxId(messageId))
  assert.equal(row.gmail_thread_id, outboxId(messageId))
  assert.equal(row.rfc_message_id, outboxId(messageId))
  assert.equal(row.subject, "Let's talk: your interview with TUM Blockchain Club")
  assert.ok(row.body_html.includes('cal.example.invalid/pat'))
  assert.ok(row.body_text.includes('https://cal.example.invalid/pat'))
  const application = app(id)
  assert.ok(application.last_outbound_at)
  assert.equal(application.gmail_thread_id, outboxId(messageId))
  // Dispatching again does not send twice.
  assert.deepEqual(await mail.dispatch.dispatchMessage(messageId), { ok: true })
  assert.equal(sendsFor(messageId).length, 1)
})

test('dispatch failure: transient error backs off, permanent error fails at once, cron retries', async () => {
  const { id } = addApplication()
  const messageId = invite(id)
  mailgun.state.sendFailures.push(500)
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
  mailgun.state.sendFailures.push(400)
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

test('a message stuck in sending after a crash is not sent again if Mailgun already accepted it', async () => {
  const { id } = addApplication()
  const messageId = invite(id)
  // First attempt: claimed and sent, then the worker "crashed" before marking it sent.
  sql(`select count(*) from public.recruiting_claim_messages(1, ${q(messageId)}::uuid)`)
  const config = mail.config.getMailConfig().config
  const raw = mail.mime.buildMimeMessage({ from: { email: MAILBOX }, to: { email: 'x@example.invalid' }, subject: 's', text: 't', html: 'h', messageId: outboxId(messageId), extraHeaders: { 'X-TBC-Recruiting-Message': messageId } })
  await mail.mailgun.mailgunSendMime(config, ['x@example.invalid'], raw)
  sql(`update public.recruiting_messages set claimed_at = now() - interval '20 minutes' where id = ${q(messageId)}`)
  const run = await mail.dispatch.processOutbox(10)
  assert.equal(run.sent, 1)
  assert.equal(sendsFor(messageId).length, 1)
  assert.equal(message(messageId).gmail_message_id, outboxId(messageId))
  assert.equal(message(messageId).state, 'sent')
})

test('follow-ups: 4 and 8 days in the same thread, then unresponsive; automation off sends nothing', async () => {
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
  const headers = parseHeaders(send.mime)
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
  const second = parseHeaders(sendsFor(rows[2].id)[0].mime)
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
  // Applicant answers in the thread; the group forwards it before the follow-up is due.
  const synced = await deliver(groupMail({ from: `Applicant <${replied.email}>`, inReplyTo: message(inviteId).rfc_message_id }))
  assert.deepEqual(synced, { ok: true, status: 'recorded' })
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
  env({ MAILGUN_API_KEY: undefined })
  await mail.followUps.runFollowUps(new Date(now + 4 * DAY + 60_000))
  env()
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

test('inbound: matches by thread then sender, board reply-all, Groups rewriting, own copies, idempotent', async () => {
  const threaded = addApplication()
  const inviteId = invite(threaded.id)
  await mail.dispatch.dispatchMessage(inviteId)
  const invite_ = message(inviteId)
  const bySender = addApplication()
  const closedApp = addApplication({ cycle: CLOSED_CYCLE })
  const before = app(threaded.id)

  // Applicant replies in the thread (upper-case address, references our email).
  const replyHeaders = groupMail({ from: `"Applicant" <${threaded.email.toUpperCase()}>`, inReplyTo: invite_.rfc_message_id, references: invite_.rfc_message_id })
  assert.deepEqual(await deliver(replyHeaders), { ok: true, status: 'recorded' })
  const replyId = replyHeaders.find(([name]) => name === 'Message-Id')[1]
  const inbound = messagesOf(threaded.id).find((m) => m.gmail_message_id === replyId)
  assert.equal(inbound.direction, 'in')
  assert.equal(inbound.state, 'received')
  assert.equal(inbound.gmail_thread_id, invite_.gmail_thread_id, 'same thread as our email')
  assert.equal(inbound.subject, null)
  assert.equal(inbound.body_text, null, 'no body is stored')
  assert.equal(inbound.rfc_message_id, replyId)
  const updated = app(threaded.id)
  assert.ok(updated.last_inbound_at)
  assert.equal(updated.next_follow_up_at, null)
  assert.ok(Date.parse(updated.last_outbound_at) >= Date.parse(before.last_outbound_at))

  // Board member answers with "Reply all" from their club address: outbound, matched by thread.
  const boardHeaders = groupMail({ from: `Board Member <${BOARD}>`, to: threaded.email, cc: `Recruiting <${MAILBOX}>`, inReplyTo: replyId, references: `${invite_.rfc_message_id} ${replyId}` })
  assert.equal((await deliver(boardHeaders)).status, 'recorded')
  const boardRow = messagesOf(threaded.id).find((m) => m.gmail_message_id === boardHeaders.find(([name]) => name === 'Message-Id')[1])
  assert.equal(boardRow.direction, 'out')
  assert.equal(boardRow.state, 'sent')
  assert.equal(boardRow.template_key, null)
  assert.equal(boardRow.gmail_thread_id, invite_.gmail_thread_id)
  assert.ok(Date.parse(app(threaded.id).last_outbound_at) >= Date.parse(boardRow.sent_at))

  // A board member replying "as" recruiting@ (Gmail's Send mail as), group in Cc: also the board.
  const asGroup = groupMail({ from: `TUM Blockchain Club <${MAILBOX}>`, to: threaded.email, cc: MAILBOX, inReplyTo: replyId })
  assert.equal((await deliver(asGroup)).status, 'recorded')
  assert.equal(messagesOf(threaded.id).find((m) => m.gmail_message_id === asGroup.find(([name]) => name === 'Message-Id')[1]).direction, 'out')

  // Google Groups rewrote From to the group; the real author is in X-Original-Sender.
  const rewritten = groupMail({ from: `'Applicant' via Recruiting <${MAILBOX}>`, extra: [['X-Original-Sender', bySender.email], ['Reply-To', bySender.email]] })
  assert.equal((await deliver(rewritten)).status, 'recorded')
  assert.equal(messagesOf(bySender.id).at(-1).direction, 'in')
  assert.ok(app(bySender.id).last_inbound_at)

  // Ignored or unmatched.
  assert.deepEqual(await deliver(groupMail({ from: `TUM Blockchain Club <${MAILBOX}>`, to: threaded.email, extra: [['X-TBC-Recruiting-Message', inviteId], ['Message-Id', invite_.rfc_message_id]] })),
    { ok: true, status: 'ignored', reason: 'own_copy' })
  assert.equal((await deliver(groupMail({ from: 'stranger@example.invalid' }))).status, 'unmatched')
  assert.equal((await deliver(groupMail({ from: closedApp.email }))).status, 'unmatched')
  assert.equal(messagesOf(closedApp.id).length, 0, 'closed cycles are not matched by sender')
  assert.equal((await deliver(groupMail({ from: threaded.email, extra: [['X-Mailgun-Sflag', 'Yes']] }))).reason, 'spam')
  assert.equal((await deliver(groupMail({ from: `Board <${BOARD}>`, to: MAILBOX }))).reason, 'no_counterpart', 'internal board mail')
  assert.equal((await deliver([['From', threaded.email]])).reason, 'no_message_id')
  // Time comes from Mailgun's Received header, not the sender's (possibly wrong) Date header.
  const skewed = groupMail({ from: bySender.email, date: new Date(Date.now() - 30 * DAY) })
  await deliver(skewed)
  const skewedRow = messagesOf(bySender.id).find((m) => m.gmail_message_id === skewed.find(([name]) => name === 'Message-Id')[1])
  assert.ok(Date.now() - Date.parse(skewedRow.received_at) < 60_000)
  // Our own sent message was recorded once.
  assert.equal(sql(`select count(*) from public.recruiting_messages where gmail_message_id = ${q(invite_.rfc_message_id)}`), '1')

  // Idempotent: Mailgun retrying the same notification records nothing new.
  const count = sql(`select count(*) from public.recruiting_messages`)
  assert.equal((await deliver(replyHeaders)).status, 'duplicate')
  assert.equal(sql(`select count(*) from public.recruiting_messages`), count)
  assert.equal(sql(`select count(*) from public.recruiting_events where type = 'reply_received' and application_id = ${q(threaded.id)}`), '1')
})

test('inbound route: Mailgun signature, stale or forged notifications, not configured', async () => {
  const { id, email } = addApplication()
  const post = (form) => mail.route.POST(new Request('http://localhost/api/recruiting/mail/inbound', { method: 'POST', body: form }))
  const headers = groupMail({ from: email })

  const ok = await post(signedNotification(SIGNING_KEY, headers))
  assert.equal(ok.status, 200)
  assert.deepEqual(await ok.json(), { ok: true, status: 'recorded' })
  assert.equal(messagesOf(id).length, 1)
  assert.equal(messagesOf(id)[0].body_text, null)

  const forged = await post(signedNotification('wrong-key', groupMail({ from: email })))
  assert.equal(forged.status, 406)
  const stale = await post(signedNotification(SIGNING_KEY, groupMail({ from: email }), { timestamp: Math.floor(Date.now() / 1000) - 3 * 86_400 }))
  assert.equal(stale.status, 406)
  const broken = signedNotification(SIGNING_KEY, headers)
  broken.set('message-headers', 'not json')
  assert.equal((await post(broken)).status, 406)
  assert.equal(messagesOf(id).length, 1)

  env({ MAILGUN_WEBHOOK_SIGNING_KEY: undefined })
  assert.equal((await post(signedNotification(SIGNING_KEY, groupMail({ from: email })))).status, 503, 'Mailgun retries until configured')
  env()
})

test('cv check: valid PDF moved, invalid deleted, stale incoming uploads cleaned up', async () => {
  const bucket = db.storage.from('recruiting-cvs')
  const upload = async (name, bytes) => {
    const { error } = await bucket.upload(name, bytes, { contentType: 'application/pdf', upsert: true })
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

  const result = await mail.cv.runCvCheck()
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
