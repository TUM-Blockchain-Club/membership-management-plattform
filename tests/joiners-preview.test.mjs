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
    defaultAdapterRegistry: { require: (id) => (id === 'tally' ? tallyAdapter.tallyAdapter : gwAdapter.googleWorkspaceAdapter) },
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

const HEADER =
  'Submission ID,Submitted at,First name,Last name,Private email,University email,Department,Phone,University,Degree,Merch size,GitHub'

function buildCsv(lines) {
  return [HEADER, ...lines].join('\n')
}

test('isJoinerFakeModeEnabled is impossible to enable in production', () => {
  assert.equal(
    servicesMod.isJoinerFakeModeEnabled({
      NODE_ENV: 'production',
      JOINER_FUNNEL_FAKE_SERVICES: 'true',
    }),
    false,
  )
  assert.equal(
    servicesMod.isJoinerFakeModeEnabled({
      NODE_ENV: 'development',
      VERCEL_ENV: 'production',
      JOINER_FUNNEL_FAKE_SERVICES: 'true',
    }),
    false,
  )
  assert.equal(
    servicesMod.isJoinerFakeModeEnabled({
      NODE_ENV: 'development',
      JOINER_FUNNEL_FAKE_SERVICES: 'false',
    }),
    false,
  )
  assert.equal(
    servicesMod.isJoinerFakeModeEnabled({
      NODE_ENV: 'development',
      JOINER_FUNNEL_FAKE_SERVICES: 'true',
    }),
    true,
  )
})

test('previewJoiners recognizes existing log entries, existing members, and name collisions in order', async () => {
  servicesMod.resetFakeJoinerServices()
  const services = servicesMod.createFakeJoinerServices()

  // Seed one unfinished funnel joiner and one finished funnel joiner
  const unf = await services.db.createJoinerEntry('sub-unfinished', {
    Name: 'Lina Draft',
    Department: 'Marketing',
    Phone: '+49 170 200',
    Uni: 'TUM',
    Degree: 'Master',
    'Size Merch': 'S',
    'Semester Joined': 'SS2027',
    'TBC Email': 'lina.draft@tum-blockchain.com',
    'Private Email': 'lina.db@example.invalid',
    'University Email': 'lina.draft@tum.de',
    GitHub: 'linadraft',
  })
  await services.googleAccounts.createUser({
    primaryEmail: 'lina.draft@tum-blockchain.com',
    givenName: 'Lina',
    familyName: 'Draft',
    password: 'TempPassword123456',
    memberId: unf.member_id,
  })
  await services.db.markJoinerStep('sub-unfinished', 'google_account_created')

  const doneEntry = await services.db.createJoinerEntry('sub-done', {
    Name: 'Nora Done',
    Department: 'Industry',
    Phone: '+49 170 201',
    Uni: 'TUM',
    Degree: 'Bachelor',
    'Size Merch': 'M',
    'Semester Joined': 'SS2027',
    'TBC Email': 'nora.done@tum-blockchain.com',
    'Private Email': 'nora.done@example.invalid',
    'University Email': 'nora.done@tum.de',
    GitHub: 'noradone',
  })
  await services.googleAccounts.createUser({
    primaryEmail: 'nora.done@tum-blockchain.com',
    givenName: 'Nora',
    familyName: 'Done',
    password: 'TempPassword123456',
    memberId: doneEntry.member_id,
  })
  await services.db.markJoinerStep('sub-done', 'google_account_created')
  await services.db.markJoinerStep('sub-done', 'email_sent')
  await services.db.markJoinerStep('sub-done', 'access_granted')

  const csvText = buildCsv([
    // 1. Existing submission_id (DB private email wins over CSV)
    'sub-unfinished,2027-04-10 10:00:00,Lina,Draft,lina.csv@example.invalid,lina.draft@tum.de,Research,+49 170 200,TUM,Master,S,linadraft',
    // 2. Done funnel joiner matched by university email (different submission id)
    'sub-done-reupload,2027-04-10 10:01:00,Nora,Done,other@example.invalid,nora.done@tum.de,Industry,+49 170 201,TUM,Bachelor,M,noradone',
    // 3. Existing non-funnel member (seeded Eva Test in fake services)
    'sub-existing,2027-04-10 10:02:00,Eva,Test,eva.test@example.invalid,eva.test@tum.de,Research,+49 170 202,TUM,Master,M,evatest',
    // 4. Same full name as existing member, different email -> name_collision
    'sub-name-dup,2027-04-10 10:03:00,Eva,Test,eva.other@example.invalid,eva.other@tum.de,Research,+49 170 203,TUM,Master,M,evaother',
  ])

  const res = await previewMod.previewJoiners(
    { csv: csvText, semesterJoined: 'SS2027' },
    services,
  )

  const bySub = Object.fromEntries(res.rows.map((r) => [r.submissionId, r]))
  assert.equal(bySub['sub-unfinished'].state, 'unfinished')
  assert.equal(bySub['sub-unfinished'].privateEmail, 'lina.db@example.invalid')
  assert.equal(bySub['sub-unfinished'].department, 'Marketing')
  assert.equal(bySub['sub-unfinished'].selectable, true)
  assert.equal(bySub['sub-unfinished'].selectedByDefault, true)
  assert.equal(bySub['sub-unfinished'].canEditClubEmail, false)
  assert.equal(bySub['sub-unfinished'].canEditDepartment, true)

  assert.equal(bySub['sub-done-reupload'].state, 'done')
  assert.equal(bySub['sub-done-reupload'].selectable, false)
  assert.equal(bySub['sub-done-reupload'].canResendPassword, true)
  assert.equal(bySub['sub-done-reupload'].logSubmissionId, 'sub-done')

  assert.equal(bySub['sub-existing'].state, 'already_member')
  assert.equal(bySub['sub-existing'].selectable, false)

  assert.equal(bySub['sub-name-dup'].state, 'needs_decision')
  assert.equal(bySub['sub-name-dup'].decisionReason, 'name_collision')
  assert.equal(bySub['sub-name-dup'].selectable, false)

  // Confirming different person + free address resolves name_collision to ready
  const resolved = await previewMod.previewJoiners(
    {
      csv: csvText,
      semesterJoined: 'SS2027',
      overrides: {
        'sub-name-dup': {
          confirmDifferentPerson: true,
          clubEmail: 'eva.test2@tum-blockchain.com',
        },
      },
    },
    services,
  )
  const resolvedDup = resolved.rows.find((r) => r.submissionId === 'sub-name-dup')
  assert.equal(resolvedDup.state, 'ready')
  assert.equal(resolvedDup.selectable, true)
})

test('previewJoiners detects Google user/alias/group, DB, intra-CSV collisions and non-Latin names', async () => {
  servicesMod.resetFakeJoinerServices()
  const services = servicesMod.createFakeJoinerServices()

  const csvText = buildCsv([
    // Max Sample collides with seeded Google account/alias in fake services
    'sub-taken,2027-04-10 10:00:00,Max,Sample,max.s@example.invalid,max.s@tum.de,Industry,+49 170 301,TUM,Master,L,maxs',
    // Two distinct rows in same CSV generating same club email
    'sub-csv-a,2027-04-10 10:01:00,Sam,Twin,sam.a@example.invalid,sam.a@tum.de,Marketing,+49 170 302,TUM,Master,M,sama',
    'sub-csv-b,2027-04-10 10:02:00,Sam,Twin,sam.b@example.invalid,sam.b@tum.de,Marketing,+49 170 303,TUM,Master,M,samb',
    // Non-Latin name -> address_required
    'sub-nonlatin,2027-04-10 10:03:00,山田,太郎,taro@example.invalid,taro@tum.de,Education,+49 170 304,TUM,PhD,L,taro',
    // Ready joiner in Research -> planned missing group research@ on manualTasks + Notion university email
    'sub-ready,2027-04-10 10:04:00,Ada,Example,ada.ex@example.invalid,ada.ex@tum.de,Research,+49 170 305,TUM,Master,S,adaex',
  ])

  const res = await previewMod.previewJoiners(
    { csv: csvText, semesterJoined: 'SS2027' },
    services,
  )
  const bySub = Object.fromEntries(res.rows.map((r) => [r.submissionId, r]))

  assert.equal(bySub['sub-taken'].state, 'needs_decision')
  assert.equal(bySub['sub-taken'].decisionReason, 'address_taken')
  assert.equal(bySub['sub-taken'].suggestedClubEmail, 'max.sample2@tum-blockchain.com')

  assert.equal(bySub['sub-csv-a'].state, 'ready')
  assert.equal(bySub['sub-csv-b'].state, 'needs_decision')
  assert.equal(bySub['sub-csv-b'].decisionReason, 'address_taken')
  assert.equal(bySub['sub-csv-b'].suggestedClubEmail, 'sam.twin2@tum-blockchain.com')

  assert.equal(bySub['sub-nonlatin'].state, 'needs_decision')
  assert.equal(bySub['sub-nonlatin'].decisionReason, 'address_required')
  assert.equal(bySub['sub-nonlatin'].clubEmail, null)

  assert.equal(bySub['sub-ready'].state, 'ready')
  assert.equal(bySub['sub-ready'].clubEmail, 'ada.example@tum-blockchain.com')
  assert.ok(bySub['sub-ready'].plannedGoogleGroups.includes('members@tum-blockchain.com'))
  assert.ok(
    bySub['sub-ready'].plannedManualTasks.some(
      (t) => t.platform === 'notion' && t.target === 'ada.ex@tum.de',
    ),
  )

  // Operator overrides resolve address_taken and address_required
  const withOverrides = await previewMod.previewJoiners(
    {
      csv: csvText,
      semesterJoined: 'SS2027',
      overrides: {
        'sub-taken': { clubEmail: 'max.sample2@tum-blockchain.com' },
        'sub-nonlatin': { clubEmail: 'taro.yamada@tum-blockchain.com' },
      },
    },
    services,
  )
  const ovBySub = Object.fromEntries(withOverrides.rows.map((r) => [r.submissionId, r]))
  assert.equal(ovBySub['sub-taken'].state, 'ready')
  assert.equal(ovBySub['sub-nonlatin'].state, 'ready')
  assert.equal(ovBySub['sub-nonlatin'].clubEmail, 'taro.yamada@tum-blockchain.com')
})

test('previewJoiners is strictly read-only', async () => {
  servicesMod.resetFakeJoinerServices()
  const base = servicesMod.createFakeJoinerServices()
  let mutations = 0
  const spyServices = {
    ...base,
    db: {
      ...base.db,
      createJoinerEntry: async () => { mutations += 1; throw new Error('must not write') },
      updateJoinerEntry: async () => { mutations += 1; throw new Error('must not write') },
      markJoinerStep: async () => { mutations += 1; throw new Error('must not write') },
    },
    googleAccounts: {
      ...base.googleAccounts,
      createUser: async () => { mutations += 1; throw new Error('must not create') },
      resetPasswordIfNeverSignedIn: async () => { mutations += 1; throw new Error('must not reset') },
    },
    googleAdapter: {
      ...base.googleAdapter,
      grantAccess: async () => { mutations += 1; throw new Error('must not grant') },
      revokeAccess: async () => { mutations += 1; throw new Error('must not revoke') },
    },
    tallyAdapter: {
      ...base.tallyAdapter,
      grantAccess: async () => { mutations += 1; throw new Error('must not grant') },
      revokeAccess: async () => { mutations += 1; throw new Error('must not revoke') },
    },
    sendEmail: async () => { mutations += 1; throw new Error('must not email') },
  }

  const csvText = buildCsv([
    'sub-ro,2027-04-10 10:00:00,Ada,Example,ada.ro@example.invalid,ada.ro@tum.de,Marketing,+49 170 400,TUM,Master,M,adaro',
  ])
  const res = await previewMod.previewJoiners({ csv: csvText, semesterJoined: 'SS2027' }, spyServices)
  assert.equal(res.rows.length, 1)
  assert.equal(res.rows[0].state, 'ready')
  assert.equal(mutations, 0)
})
