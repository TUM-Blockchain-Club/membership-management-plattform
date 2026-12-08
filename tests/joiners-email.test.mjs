import assert from 'node:assert/strict'
import * as crypto from 'node:crypto'
import test from 'node:test'

import { loadProvisioningModule } from './access-provisioning/contract.helper.mjs'
import { load } from './helpers/load-ts-module.mjs'

const emailMod = loadProvisioningModule('lib/server/joiners/email.ts')

const {
  generateStartingPassword,
  resolveLeadershipReplyTo,
  buildJoinerWelcomeEmail,
  sendJoinerWelcomeEmail,
} = emailMod

test('generateStartingPassword enforces min length 16, defaults to 20, excludes [0O1lI], and includes upper/lower/digit', () => {
  const seen = new Set()
  for (let i = 0; i < 200; i += 1) {
    const pw = generateStartingPassword()
    assert.equal(pw.length, 20)
    assert.equal(/[0O1lI]/.test(pw), false, `Must exclude [0O1lI]: ${pw}`)
    assert.equal(/[A-Z]/.test(pw), true, `Must include uppercase: ${pw}`)
    assert.equal(/[a-z]/.test(pw), true, `Must include lowercase: ${pw}`)
    assert.equal(/[0-9]/.test(pw), true, `Must include digit: ${pw}`)
    assert.equal(/^[A-Za-z0-9]+$/.test(pw), true, `Must use alphanumeric charset: ${pw}`)
    seen.add(pw)
  }
  assert.equal(seen.size, 200)

  const minPw = generateStartingPassword(16)
  assert.equal(minPw.length, 16)
  assert.equal(/[0O1lI]/.test(minPw), false)
  assert.equal(/[A-Z]/.test(minPw), true)
  assert.equal(/[a-z]/.test(minPw), true)
  assert.equal(/[0-9]/.test(minPw), true)

  const longPw = generateStartingPassword(28)
  assert.equal(longPw.length, 28)

  for (const invalidLength of [0, -5, 8, 15, 16.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(() => generateStartingPassword(invalidLength))
  }
})

test('resolveLeadershipReplyTo returns active President, Vice President, and Head of IT club emails only', () => {
  const members = [
    {
      id: 1,
      Status: 'Active',
      Role: 'Board Member',
      Department: 'President',
      'TBC Email': 'Pres.One@tum-blockchain.com',
    },
    {
      id: 2,
      Status: 'Active',
      Role: 'Board Member',
      Department: 'Vice President',
      'TBC Email': 'vp.one@tum-blockchain.com',
    },
    {
      id: 3,
      Status: 'Active',
      Role: 'Board Member',
      Department: 'IT & Development',
      'TBC Email': 'Head.IT@tum-blockchain.com',
    },
    // Duplicate active leader (different casing) -> deduped
    {
      id: 4,
      Status: 'Active',
      Role: 'Board Member',
      Department: 'IT',
      'TBC Email': 'head.it@tum-blockchain.com',
    },
    // Inactive leader -> ignored
    {
      id: 5,
      Status: 'Passive',
      Role: 'Board Member',
      Department: 'President',
      'TBC Email': 'former.pres@tum-blockchain.com',
    },
    {
      id: 6,
      Status: 'Left',
      Role: 'Board Member',
      Department: 'IT & Development',
      'TBC Email': 'former.it@tum-blockchain.com',
    },
    // Regular board member -> ignored
    {
      id: 7,
      Status: 'Active',
      Role: 'Board Member',
      Department: 'Marketing',
      'TBC Email': 'head.marketing@tum-blockchain.com',
    },
    // Core member in IT -> ignored
    {
      id: 8,
      Status: 'Active',
      Role: 'Core Member',
      Department: 'IT & Development',
      'TBC Email': 'core.it@tum-blockchain.com',
    },
    // Group addresses -> ignored even if attached to a leadership row
    {
      id: 9,
      Status: 'Active',
      Role: 'Board Member',
      Department: 'IT & Development',
      'TBC Email': 'it@tum-blockchain.com',
    },
    {
      id: 10,
      Status: 'Active',
      Role: 'Board Member',
      Department: 'President',
      'TBC Email': 'board@tum-blockchain.com',
    },
  ]

  assert.deepEqual(resolveLeadershipReplyTo(members, 'fallback@tum-blockchain.com'), [
    'head.it@tum-blockchain.com',
    'pres.one@tum-blockchain.com',
    'vp.one@tum-blockchain.com',
  ])

  // Falls back when no active leaders exist
  assert.deepEqual(
    resolveLeadershipReplyTo(
      members.filter((m) => m.id === 5 || m.id === 7 || m.id === 8),
      '  Fallback.Leader@tum-blockchain.com ',
    ),
    ['fallback.leader@tum-blockchain.com'],
  )

  assert.deepEqual(resolveLeadershipReplyTo([], null), [])
  assert.deepEqual(resolveLeadershipReplyTo([], '   '), [])
})

test('buildJoinerWelcomeEmail produces exact subject and plain text matching the spec template', () => {
  const password = 'TestStartPass2345678'
  const built = buildJoinerWelcomeEmail({
    firstName: 'Ada',
    clubEmail: 'ada.example@tum-blockchain.com',
    startingPassword: password,
  })

  assert.equal(built.subject, 'Your TUM Blockchain Club account')
  assert.equal(
    built.text,
    [
      'Hi Ada,',
      '',
      'welcome to the TUM Blockchain Club! Your club account is ready.',
      '',
      'Address:            ada.example@tum-blockchain.com',
      `Starting password:  ${password}`,
      '',
      '1. Go to https://accounts.google.com and sign in with the details above.',
      '2. Choose your own password when Google asks.',
      '3. Open the membership platform (https://plattform.tum-blockchain.com) and sign in with Google using your club address.',
      '',
      'Further invitations, such as Tally, arrive in your new club inbox.',
      'Notion invitations go to your university email.',
      '',
      'Questions? Just reply to this email.',
    ].join('\n'),
  )

  const customUrl = buildJoinerWelcomeEmail({
    firstName: 'Jörg',
    clubEmail: 'joerg.muster@tum-blockchain.com',
    startingPassword: password,
    platformUrl: 'https://preview.example.invalid',
  })
  assert.equal(
    customUrl.text.includes(
      '3. Open the membership platform (https://preview.example.invalid) and sign in with Google using your club address.',
    ),
    true,
  )
})

test('sendJoinerWelcomeEmail posts to Mailgun EU with tracking disabled, Reply-To leadership, and mg.tum-blockchain.com sender', async () => {
  const requests = []
  const password = 'MockSecretPass234567'
  const replyTo = ['head.it@tum-blockchain.com', 'pres.one@tum-blockchain.com']

  const fetchFn = async (url, init = {}) => {
    requests.push({ url, init })
    return new Response(
      JSON.stringify({
        id: '<20261209010101.1.ABCD@mg.tum-blockchain.com>',
        message: 'Queued. Thank you.',
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    )
  }

  const result = await sendJoinerWelcomeEmail({
    toEmail: 'ada.personal@example.invalid',
    firstName: 'Ada',
    clubEmail: 'ada.example@tum-blockchain.com',
    startingPassword: password,
    replyTo,
    fetchFn,
    env: {
      MAILGUN_API_KEY: 'key-test-secret',
    },
  })

  assert.deepEqual(result, {
    messageId: '<20261209010101.1.ABCD@mg.tum-blockchain.com>',
  })
  assert.equal(requests.length, 1)
  assert.equal(
    requests[0].url,
    'https://api.eu.mailgun.net/v3/mg.tum-blockchain.com/messages',
  )
  assert.equal(requests[0].init.method, 'POST')
  assert.equal(
    requests[0].init.headers.Authorization,
    'Basic ' + Buffer.from('api:key-test-secret').toString('base64'),
  )
  assert.equal(
    requests[0].init.headers['Content-Type'],
    'application/x-www-form-urlencoded',
  )

  const form = new URLSearchParams(String(requests[0].init.body))
  assert.match(form.get('from') ?? '', /@mg\.tum-blockchain\.com>?$/)
  assert.equal(form.get('to'), 'ada.personal@example.invalid')
  assert.equal(form.get('subject'), 'Your TUM Blockchain Club account')
  assert.equal(form.get('html'), null)
  assert.equal(form.get('o:tracking'), 'no')
  assert.equal(form.get('o:tracking-clicks'), 'no')
  assert.equal(form.get('o:tracking-opens'), 'no')
  assert.equal(
    form.get('h:Reply-To'),
    'head.it@tum-blockchain.com, pres.one@tum-blockchain.com',
  )

  const expectedBody = buildJoinerWelcomeEmail({
    firstName: 'Ada',
    clubEmail: 'ada.example@tum-blockchain.com',
    startingPassword: password,
  }).text
  assert.equal(form.get('text'), expectedBody)
})

test('sendJoinerWelcomeEmail throws sanitized error when Mailgun returns 500 echoing password and body', async () => {
  const password = 'SensitivePassword987654'
  const built = buildJoinerWelcomeEmail({
    firstName: 'Ada',
    clubEmail: 'ada.example@tum-blockchain.com',
    startingPassword: password,
  })

  const fetchFn = async () =>
    new Response(
      JSON.stringify({
        message: `Server failed processing text=${built.text} password=${password}`,
      }),
      { status: 500, headers: { 'content-type': 'application/json' } },
    )

  await assert.rejects(
    () =>
      sendJoinerWelcomeEmail({
        toEmail: 'ada.personal@example.invalid',
        firstName: 'Ada',
        clubEmail: 'ada.example@tum-blockchain.com',
        startingPassword: password,
        replyTo: ['head.it@tum-blockchain.com'],
        fetchFn,
        env: {
          MAILGUN_API_KEY: 'key-test-secret',
        },
      }),
    (err) => {
      assert.equal(err.message, 'Mailgun rejected the message with status 500')
      assert.equal(err.message.includes(password), false)
      assert.equal(err.message.includes('welcome to the TUM Blockchain Club'), false)
      assert.equal(err.message.includes(built.text), false)
      return true
    },
  )
})

test('module loads cleanly under tests/helpers/load-ts-module.mjs and rejects missing MAILGUN_API_KEY', async () => {
  const policyMod = load('lib/server/access-provisioning/policy.ts')
  const loadedEmailMod = load('lib/server/joiners/email.ts', {
    'node:crypto': crypto,
    '../access-provisioning/policy': policyMod,
  })

  const pw = loadedEmailMod.generateStartingPassword()
  assert.equal(pw.length, 20)

  const bodies = []
  const res = await loadedEmailMod.sendJoinerWelcomeEmail({
    toEmail: 'ada.personal@example.invalid',
    firstName: 'Ada',
    clubEmail: 'ada.example@tum-blockchain.com',
    startingPassword: pw,
    replyTo: ['head.it@tum-blockchain.com'],
    fetchFn: async (_url, init) => {
      bodies.push(String(init.body))
      return new Response(JSON.stringify({ id: '<msg-1@mg.tum-blockchain.com>' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    },
    env: { MAILGUN_API_KEY: 'key-test-secret' },
  })
  assert.equal(res.messageId, '<msg-1@mg.tum-blockchain.com>')
  const parsed = new URLSearchParams(bodies[0])
  assert.equal(parsed.get('o:tracking'), 'no')

  await assert.rejects(
    () =>
      loadedEmailMod.sendJoinerWelcomeEmail({
        toEmail: 'ada.personal@example.invalid',
        firstName: 'Ada',
        clubEmail: 'ada.example@tum-blockchain.com',
        startingPassword: pw,
        replyTo: [],
        fetchFn: async () => {
          throw new Error('should not fetch')
        },
        env: {},
      }),
    (err) => err.message === 'MAILGUN_API_KEY is not configured',
  )
})
