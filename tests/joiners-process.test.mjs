import assert from 'node:assert/strict'
import test from 'node:test'
import { load } from './helpers/load-ts-module.mjs'

const memberOptions = load('lib/memberOptions.ts')
const address = load('lib/joiners/address.ts')
const csv = load('lib/joiners/csv.ts', {
  '@/lib/memberOptions': memberOptions,
})
const policy = load('lib/server/access-provisioning/policy.ts')
const diff = load('lib/server/access-provisioning/diff.ts')
const rulesStore = load('lib/server/access-provisioning/rulesStore.ts', {
  './policy': policy,
})
const gwClient = load('lib/server/access-provisioning/adapters/google-workspace/client.ts', {
  'node:crypto': await import('node:crypto'),
})
const gwAdapter = load('lib/server/access-provisioning/adapters/google-workspace/index.ts', {
  '../../diff': diff,
  './client': gwClient,
})
const googleAccounts = load('lib/server/joiners/googleAccounts.ts', {
  '../access-provisioning/adapters/google-workspace/client': gwClient,
  '../access-provisioning/adapters/google-workspace/index': gwAdapter,
})
const access = load('lib/server/joiners/access.ts', {
  '../access-provisioning/adapters/google-workspace': gwAdapter,
  '../access-provisioning/policy': policy,
  '../access-provisioning/rulesStore': rulesStore,
})
const emailMod = load('lib/server/joiners/email.ts', {
  'node:crypto': await import('node:crypto'),
  '../access-provisioning/policy': policy,
})
const secrets = load('lib/server/access-provisioning/secrets.ts', {
  '@supabase/supabase-js': { createClient: () => ({}) },
})
const tallyAdapter = load('lib/server/access-provisioning/adapters/tally/index.ts', {
  '../../diff': diff,
})
const servicesMod = load('lib/server/joiners/services.ts', {
  '@/lib/memberOptions': memberOptions,
  '@/lib/server/access-provisioning': {
    createInMemorySecretProvider: secrets.createInMemorySecretProvider,
    createSupabaseVaultSecretProvider: secrets.createSupabaseVaultSecretProvider,
    defaultAdapterRegistry: {
      require: (id) =>
        id === 'tally' ? tallyAdapter.tallyAdapter : gwAdapter.googleWorkspaceAdapter,
    },
    getAccessVaultAdminClient: () => null,
    loadAccessProvisioningState: rulesStore.loadAccessProvisioningState,
    GOOGLE_WORKSPACE_DEFAULT_DOMAIN: gwAdapter.GOOGLE_WORKSPACE_DEFAULT_DOMAIN,
  },
  './googleAccounts': googleAccounts,
  './email': emailMod,
})
const previewMod = load('lib/server/joiners/preview.ts', {
  '@/lib/memberOptions': memberOptions,
  '@/lib/joiners/address': address,
  '@/lib/joiners/csv': csv,
  './access': access,
  './googleAccounts': googleAccounts,
})
const processMod = load('lib/server/joiners/processOne.ts', {
  '@/lib/memberOptions': memberOptions,
  '@/lib/joiners/address': address,
  '@/lib/joiners/csv': csv,
  './access': access,
  './email': emailMod,
  './googleAccounts': googleAccounts,
  './preview': previewMod,
})

const HEADER =
  'Submission ID,Submitted at,First name,Last name,Private email,University email,Department,Phone,University,Degree,Merch size,GitHub'

const buildCsv = (lines) => [HEADER, ...lines].join('\n')

test('happy path runs all 4 steps in order, sets leadership Reply-To, and leaks no password', async () => {
  servicesMod.resetFakeJoinerServices()
  const base = servicesMod.createFakeJoinerServices()
  const order = []
  let capturedPassword = null
  let capturedReplyTo = null

  const services = {
    ...base,
    db: {
      ...base.db,
      createJoinerEntry: async (...args) => {
        order.push('db')
        return base.db.createJoinerEntry(...args)
      },
    },
    googleAccounts: {
      ...base.googleAccounts,
      createUser: async (input) => {
        order.push('google')
        capturedPassword = input.password
        return base.googleAccounts.createUser(input)
      },
    },
    sendEmail: async (input) => {
      order.push('email')
      capturedReplyTo = [...input.replyTo]
      assert.equal(input.startingPassword, capturedPassword)
      return base.sendEmail(input)
    },
    googleAdapter: {
      ...base.googleAdapter,
      grantAccess: async (...args) => {
        order.push('google-groups')
        return base.googleAdapter.grantAccess(...args)
      },
    },
    tallyAdapter: {
      ...base.tallyAdapter,
      grantAccess: async (...args) => {
        order.push('tally')
        return base.tallyAdapter.grantAccess(...args)
      },
    },
  }

  const csvText = buildCsv([
    'sub-ada,2027-04-10 10:00:00,Ada,Example,ada.private@example.invalid,ada.uni@tum.de,Research,+49 170 555,TUM,Master,S,adaexample',
  ])

  const result = await processMod.processOneJoiner(
    {
      csv: csvText,
      submissionId: 'sub-ada',
      semesterJoined: 'SS2027',
      actorEmail: 'head.it@tum-blockchain.com',
    },
    services,
  )

  assert.deepEqual(order, ['db', 'google', 'email', 'google-groups', 'tally'])
  assert.equal(result.state, 'done')
  assert.equal(result.clubEmail, 'ada.example@tum-blockchain.com')
  assert.deepEqual({ ...result.steps }, {
    dbEntry: 'done',
    googleAccount: 'done',
    email: 'sent',
    access: 'done',
  })
  assert.deepEqual([...result.googleGroupsAdded], ['members@tum-blockchain.com'])
  assert.equal(result.tallyInvited, true)
  assert.ok(
    result.manualTasks.some(
      (t) => t.platform === 'notion' && t.target === 'ada.uni@tum.de',
    ),
  )
  assert.ok(
    result.manualTasks.some(
      (t) =>
        t.platform === 'google-workspace' &&
        t.reason.includes('research@tum-blockchain.com'),
    ),
  )
  assert.deepEqual(capturedReplyTo, [
    'head.it@tum-blockchain.com',
    'president.example@tum-blockchain.com',
    'vp.example@tum-blockchain.com',
  ])
  assert.ok(capturedPassword && capturedPassword.length >= 16)
  // Result must never contain the starting password or raw phone/form answers
  const serialized = JSON.stringify(result)
  assert.equal(serialized.includes(capturedPassword), false)
  assert.equal(serialized.includes('+49 170 555'), false)
})

test('server re-validates already_member, cannot_be_used, unresolved collisions, and restricted departments', async () => {
  servicesMod.resetFakeJoinerServices()
  const services = servicesMod.createFakeJoinerServices()

  const csvText = buildCsv([
    'sub-existing,2027-04-10 10:00:00,Eva,Test,eva.test@example.invalid,eva.test@tum.de,Research,+49 1,TUM,Master,M,evatest',
    'sub-bad,2027-04-10 10:01:00,No,Social,no@example.invalid,no@tum.de,Research,+49 1,TUM,Master,M,',
    'sub-name,2027-04-10 10:02:00,Eva,Test,eva2@example.invalid,eva2@tum.de,Research,+49 1,TUM,Master,M,eva2',
    'sub-taken,2027-04-10 10:03:00,Max,Sample,max@example.invalid,max@tum.de,Industry,+49 1,TUM,Master,L,maxs',
    'sub-ready,2027-04-10 10:04:00,Ada,Valid,ada.v@example.invalid,ada.v@tum.de,Industry,+49 1,TUM,Master,S,adav',
  ])

  const existing = await processMod.processOneJoiner(
    { csv: csvText, submissionId: 'sub-existing', semesterJoined: 'SS2027' },
    services,
  )
  assert.equal(existing.state, 'already_member')

  const bad = await processMod.processOneJoiner(
    { csv: csvText, submissionId: 'sub-bad', semesterJoined: 'SS2027' },
    services,
  )
  assert.equal(bad.state, 'cannot_be_used')

  const nameCol = await processMod.processOneJoiner(
    { csv: csvText, submissionId: 'sub-name', semesterJoined: 'SS2027' },
    services,
  )
  assert.equal(nameCol.state, 'needs_decision')

  const addrCol = await processMod.processOneJoiner(
    { csv: csvText, submissionId: 'sub-taken', semesterJoined: 'SS2027' },
    services,
  )
  assert.equal(addrCol.state, 'needs_decision')

  await assert.rejects(
    processMod.processOneJoiner(
      {
        csv: csvText,
        submissionId: 'sub-ready',
        semesterJoined: 'SS2027',
        override: { department: 'President' },
      },
      services,
    ),
    /department/i,
  )
})

test('stop after step 1 (Google create fails) resumes cleanly without duplicate DB entry', async () => {
  servicesMod.resetFakeJoinerServices()
  const base = servicesMod.createFakeJoinerServices()
  let failGoogle = true
  let dbCreates = 0

  const services = {
    ...base,
    db: {
      ...base.db,
      createJoinerEntry: async (...args) => {
        dbCreates += 1
        return base.db.createJoinerEntry(...args)
      },
    },
    googleAccounts: {
      ...base.googleAccounts,
      createUser: async (input) => {
        if (failGoogle) throw new Error('Transient Google outage')
        return base.googleAccounts.createUser(input)
      },
    },
  }

  const csvText = buildCsv([
    'sub-s1,2027-04-10 10:00:00,Step,One,s1@example.invalid,s1@tum.de,Marketing,+49 1,TUM,Master,M,s1gh',
  ])

  const first = await processMod.processOneJoiner(
    { csv: csvText, submissionId: 'sub-s1', semesterJoined: 'SS2027' },
    services,
  )
  assert.equal(first.state, 'unfinished')
  assert.equal(first.steps.dbEntry, 'done')
  assert.equal(first.steps.googleAccount, 'pending')
  assert.equal(dbCreates, 1)

  failGoogle = false
  const second = await processMod.processOneJoiner(
    { csv: csvText, submissionId: 'sub-s1', semesterJoined: 'SS2027' },
    services,
  )
  assert.equal(second.state, 'done')
  assert.equal(dbCreates, 1)
  assert.equal(servicesMod.getFakeJoinerState().sentEmails.length, 1)
})

test('stop after step 2 (Mailgun fails) keeps account, resets password on retry, and sends email', async () => {
  servicesMod.resetFakeJoinerServices()
  const base = servicesMod.createFakeJoinerServices()
  let failMail = true
  let resetCalls = 0
  let createCalls = 0

  const services = {
    ...base,
    googleAccounts: {
      ...base.googleAccounts,
      createUser: async (input) => {
        createCalls += 1
        return base.googleAccounts.createUser(input)
      },
      resetPasswordIfNeverSignedIn: async (input) => {
        resetCalls += 1
        return base.googleAccounts.resetPasswordIfNeverSignedIn(input)
      },
    },
    sendEmail: async (input) => {
      if (failMail) throw new Error('Mailgun rejected the message with status 502')
      return base.sendEmail(input)
    },
  }

  const csvText = buildCsv([
    'sub-s2,2027-04-10 10:00:00,Step,Two,s2@example.invalid,s2@tum.de,Marketing,+49 1,TUM,Master,M,s2gh',
  ])

  const first = await processMod.processOneJoiner(
    { csv: csvText, submissionId: 'sub-s2', semesterJoined: 'SS2027' },
    services,
  )
  assert.equal(first.state, 'unfinished')
  assert.equal(first.steps.googleAccount, 'done')
  assert.equal(first.steps.email, 'failed')
  assert.equal(createCalls, 1)
  assert.equal(resetCalls, 0)

  failMail = false
  const second = await processMod.processOneJoiner(
    { csv: csvText, submissionId: 'sub-s2', semesterJoined: 'SS2027' },
    services,
  )
  assert.equal(second.state, 'done')
  assert.equal(createCalls, 1)
  assert.equal(resetCalls, 1)
  assert.equal(second.steps.email, 'sent')
  assert.equal(servicesMod.getFakeJoinerState().sentEmails.length, 1)
})

test('stop after step 3 (group grant fails) finishes access on retry without emailing twice', async () => {
  servicesMod.resetFakeJoinerServices()
  const base = servicesMod.createFakeJoinerServices()
  let failGroups = true

  const services = {
    ...base,
    googleAdapter: {
      ...base.googleAdapter,
      grantAccess: async (items, ctx) => {
        if (failGroups) {
          return items.map((item) => ({
            adapterId: 'google-workspace',
            action: item.action,
            identifier: item.identifier,
            outcome: 'failed',
            details: 'Temporary 503',
          }))
        }
        return base.googleAdapter.grantAccess(items, ctx)
      },
    },
  }

  const csvText = buildCsv([
    'sub-s3,2027-04-10 10:00:00,Step,Three,s3@example.invalid,s3@tum.de,Marketing,+49 1,TUM,Master,M,s3gh',
  ])

  const first = await processMod.processOneJoiner(
    { csv: csvText, submissionId: 'sub-s3', semesterJoined: 'SS2027' },
    services,
  )
  assert.equal(first.state, 'unfinished')
  assert.equal(first.steps.email, 'sent')
  assert.equal(first.steps.access, 'partial')
  assert.equal(servicesMod.getFakeJoinerState().sentEmails.length, 1)

  failGroups = false
  const second = await processMod.processOneJoiner(
    { csv: csvText, submissionId: 'sub-s3', semesterJoined: 'SS2027' },
    services,
  )
  assert.equal(second.state, 'done')
  assert.equal(second.steps.access, 'done')
  assert.equal(servicesMod.getFakeJoinerState().sentEmails.length, 1)
})

test('re-running after step 4 (done) is a complete no-op', async () => {
  servicesMod.resetFakeJoinerServices()
  const base = servicesMod.createFakeJoinerServices()
  const csvText = buildCsv([
    'sub-s4,2027-04-10 10:00:00,Step,Four,s4@example.invalid,s4@tum.de,Marketing,+49 1,TUM,Master,M,s4gh',
  ])

  const first = await processMod.processOneJoiner(
    { csv: csvText, submissionId: 'sub-s4', semesterJoined: 'SS2027' },
    base,
  )
  assert.equal(first.state, 'done')

  let mutations = 0
  const spy = {
    ...base,
    googleAccounts: {
      ...base.googleAccounts,
      createUser: async () => { mutations += 1; throw new Error('no-op') },
      resetPasswordIfNeverSignedIn: async () => { mutations += 1; throw new Error('no-op') },
    },
    sendEmail: async () => { mutations += 1; throw new Error('no-op') },
    googleAdapter: {
      ...base.googleAdapter,
      grantAccess: async () => { mutations += 1; throw new Error('no-op') },
    },
    tallyAdapter: {
      ...base.tallyAdapter,
      grantAccess: async () => { mutations += 1; throw new Error('no-op') },
    },
  }

  const second = await processMod.processOneJoiner(
    { csv: csvText, submissionId: 'sub-s4', semesterJoined: 'SS2027' },
    spy,
  )
  assert.equal(second.state, 'done')
  assert.equal(mutations, 0)
})

test('race collision on step 2 without matching mark clears TBC Email and never touches pre-existing Google account', async () => {
  servicesMod.resetFakeJoinerServices()
  const base = servicesMod.createFakeJoinerServices()
  let resetCalls = 0

  const services = {
    ...base,
    db: {
      ...base.db,
      createJoinerEntry: async (subId, member) => {
        const res = await base.db.createJoinerEntry(subId, member)
        // Simulate someone else creating the Google account right after step 1 (no joiner mark!)
        servicesMod.getFakeJoinerState().googleUsers.set('race.person@tum-blockchain.com', {
          id: 'g-external',
          primaryEmail: 'race.person@tum-blockchain.com',
          lastLoginTime: '2027-04-01T10:00:00.000Z',
        })
        return res
      },
    },
    googleAccounts: {
      ...base.googleAccounts,
      resetPasswordIfNeverSignedIn: async () => {
        resetCalls += 1
        throw new Error('must never touch unmarked account')
      },
    },
  }

  const csvText = buildCsv([
    'sub-race,2027-04-10 10:00:00,Race,Person,race@example.invalid,race@tum.de,Marketing,+49 1,TUM,Master,M,racegh',
  ])

  const result = await processMod.processOneJoiner(
    { csv: csvText, submissionId: 'sub-race', semesterJoined: 'SS2027' },
    services,
  )
  assert.equal(result.state, 'needs_decision')
  assert.equal(result.steps.googleAccount, 'collision')
  assert.equal(resetCalls, 0)
  assert.equal(servicesMod.getFakeJoinerState().sentEmails.length, 0)
  // Verify TBC Email was cleared on the newly inserted member row!
  const inserted = servicesMod
    .getFakeJoinerState()
    .members.find((m) => m.id === result.memberId)
  assert.equal(inserted['TBC Email'], null)
})

test('corrections and resendJoinerPassword enforce step locks and never-signed-in guard', async () => {
  servicesMod.resetFakeJoinerServices()
  const base = servicesMod.createFakeJoinerServices()
  const csvText = buildCsv([
    'sub-fix,2027-04-10 10:00:00,Clara,Fix,clara.old@example.invalid,clara@tum.de,Marketing,+49 1,TUM,Master,S,claragh',
  ])

  const first = await processMod.processOneJoiner(
    { csv: csvText, submissionId: 'sub-fix', semesterJoined: 'SS2027' },
    base,
  )
  assert.equal(first.state, 'done')

  // Reject changing clubEmail after Google account exists
  await assert.rejects(
    processMod.processOneJoiner(
      {
        csv: csvText,
        submissionId: 'sub-fix',
        semesterJoined: 'SS2027',
        override: { clubEmail: 'clara.other@tum-blockchain.com' },
      },
      base,
    ),
    /club email/i,
  )

  // Reject changing department after access granted
  await assert.rejects(
    processMod.processOneJoiner(
      {
        csv: csvText,
        submissionId: 'sub-fix',
        semesterJoined: 'SS2027',
        override: { department: 'Industry' },
      },
      base,
    ),
    /department/i,
  )

  // Correcting privateEmail before sign-in updates DB, resets password, and emails new address
  const resent = await processMod.resendJoinerPassword(
    {
      submissionId: 'sub-fix',
      privateEmail: 'clara.new@example.invalid',
      actorEmail: 'head.it@tum-blockchain.com',
    },
    base,
  )
  assert.equal(resent.emailSent, true)
  assert.equal(resent.privateEmail, 'clara.new@example.invalid')
  assert.equal(servicesMod.getFakeJoinerState().sentEmails.length, 2)
  assert.equal(
    servicesMod.getFakeJoinerState().sentEmails[1].toEmail,
    'clara.new@example.invalid',
  )

  // Once the user signs in, resendJoinerPassword fails cleanly
  servicesMod.getFakeJoinerState().googleUsers.get('clara.fix@tum-blockchain.com').lastLoginTime =
    '2027-04-12T11:00:00.000Z'
  await assert.rejects(
    processMod.resendJoinerPassword({ submissionId: 'sub-fix' }, base),
    /signed in/i,
  )
})

test('processOneJoiner selects the non-replaced newest row when a CSV repeats the same Submission ID', async () => {
  servicesMod.resetFakeJoinerServices()
  const base = servicesMod.createFakeJoinerServices()

  const csvText = buildCsv([
    // Older row appears FIRST with the same Submission ID
    'sub-dup-id,2027-04-09 09:00:00,Ada,Duplicate,ada.old@example.invalid,ada.dup@tum.de,Marketing,+49 170 701,TUM,Master,S,adaold',
    // Newer row appears SECOND with the same Submission ID
    'sub-dup-id,2027-04-10 12:00:00,Ada,Duplicate,ada.new@example.invalid,ada.dup@tum.de,Industry,+49 170 701,TUM,Master,M,adanew',
  ])

  const result = await processMod.processOneJoiner(
    {
      csv: csvText,
      submissionId: 'sub-dup-id',
      semesterJoined: 'SS2027',
      actorEmail: 'head.it@tum-blockchain.com',
    },
    base,
  )

  assert.equal(result.state, 'done')
  assert.equal(result.logSubmissionId, 'sub-dup-id')
  assert.equal(servicesMod.getFakeJoinerState().sentEmails.length, 1)
  assert.equal(servicesMod.getFakeJoinerState().sentEmails[0].toEmail, 'ada.new@example.invalid')
})

test('manualTasks include memberName and club email for missing Google groups', async () => {
  servicesMod.resetFakeJoinerServices()
  const base = servicesMod.createFakeJoinerServices()

  const csvText = buildCsv([
    'sub-named,2027-04-10 10:00:00,Ada,Named,ada.n@example.invalid,ada.n@tum.de,Research,+49 170 702,TUM,Master,S,adanamed',
  ])

  const result = await processMod.processOneJoiner(
    {
      csv: csvText,
      submissionId: 'sub-named',
      semesterJoined: 'SS2027',
    },
    base,
  )

  assert.ok(result.manualTasks.length >= 2)
  for (const task of result.manualTasks) {
    assert.equal(task.memberName, 'Ada Named')
  }
  const missingGroupTask = result.manualTasks.find((t) => t.platform === 'google-workspace')
  assert.ok(missingGroupTask)
  assert.match(missingGroupTask.reason, /ada\.named@tum-blockchain\.com/)
})
