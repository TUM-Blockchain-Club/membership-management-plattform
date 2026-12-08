import assert from 'node:assert/strict'
import test from 'node:test'
import { load } from './helpers/load-ts-module.mjs'

const options = load('lib/memberOptions.ts')
const address = load('lib/joiners/address.ts')
const csv = load('lib/joiners/csv.ts', { '@/lib/memberOptions': options })

test('memberOptions exports shared lists and defaultSemesterForDate', () => {
  assert.deepEqual([...options.SELF_SELECTABLE_DEPARTMENTS], [
    'Industry',
    'Web3 Talents',
    'Legal & Finance',
    'External Relations',
    'Education',
    'Marketing',
    'IT & Development',
    'Research',
  ])
  assert.deepEqual([...options.BOARD_ASSIGNED_DEPARTMENTS], ['President', 'Vice President'])
  assert.deepEqual([...options.MEMBER_DEGREES], ['Bachelor', 'Master', 'PhD', 'Associate', 'Diploma', 'Other'])
  assert.deepEqual([...options.MERCH_SIZES], ['XS', 'S', 'M', 'L', 'XL', 'XXL'])
})

test('address generation handles umlauts, accents, double names, hyphens, and non-Latin', () => {
  assert.equal(address.generateClubAddress('Jörg', 'Müller'), 'joerg.mueller@tum-blockchain.com')
  assert.equal(address.generateClubAddress('Renée Marie', 'van der Berg-Weiß'), 'renee.vanderberg-weiss@tum-blockchain.com')
  assert.equal(address.generateClubAddress('Änne-Marie', 'Österreich Übel'), 'aenne-marie.oesterreichuebel@tum-blockchain.com')
  assert.equal(address.generateClubAddress('山田', '太郎'), null)
  assert.equal(address.generateClubAddress('', 'Example'), null)
  assert.equal(address.generateClubAddress('Ada', '---'), null)
  assert.equal(address.generateClubAddress('Ada', 'Example', 'club.example'), 'ada.example@club.example')

  assert.equal(
    address.suggestNextFreeAddress('max.sample@tum-blockchain.com', new Set(['max.sample@tum-blockchain.com', 'max.sample2@tum-blockchain.com'])),
    'max.sample3@tum-blockchain.com',
  )
  assert.equal(
    address.suggestNextFreeAddress('Max.Sample@tum-blockchain.com', new Set(['MAX.SAMPLE@TUM-BLOCKCHAIN.COM'])),
    'max.sample2@tum-blockchain.com',
  )
  assert.equal(
    address.suggestNextFreeAddress('free.person@tum-blockchain.com', new Set(['other@tum-blockchain.com'])),
    'free.person@tum-blockchain.com',
  )

  assert.equal(address.isValidClubAddress('ada.example@tum-blockchain.com'), true)
  assert.equal(address.isValidClubAddress('renee.vanderberg-weiss@tum-blockchain.com'), true)
  assert.equal(address.isValidClubAddress('ada.example@gmail.com'), false)
  assert.equal(address.isValidClubAddress('ada..example@tum-blockchain.com'), false)
  assert.equal(address.isValidClubAddress('.ada@tum-blockchain.com'), false)
  assert.equal(address.isValidClubAddress('ada.@tum-blockchain.com'), false)
  assert.equal(address.isValidClubAddress('ada example@tum-blockchain.com'), false)
  assert.equal(address.isValidClubAddress('ada@club.example', 'club.example'), true)
})

test('defaultSemesterForDate returns WS/SS semester codes', () => {
  assert.equal(options.defaultSemesterForDate(new Date('2026-10-01T12:00:00Z')), 'WS2026')
  assert.equal(options.defaultSemesterForDate(new Date('2026-11-15T12:00:00Z')), 'WS2026')
  assert.equal(options.defaultSemesterForDate(new Date('2026-12-31T12:00:00Z')), 'WS2026')
  assert.equal(options.defaultSemesterForDate(new Date('2027-01-01T12:00:00Z')), 'WS2026')
  assert.equal(options.defaultSemesterForDate(new Date('2027-02-01T12:00:00Z')), 'WS2026')
  assert.equal(options.defaultSemesterForDate(new Date('2027-03-31T12:00:00Z')), 'WS2026')
  assert.equal(options.defaultSemesterForDate(new Date('2027-04-01T12:00:00Z')), 'SS2027')
  assert.equal(options.defaultSemesterForDate(new Date('2027-05-01T12:00:00Z')), 'SS2027')
  assert.equal(options.defaultSemesterForDate(new Date('2027-09-30T12:00:00Z')), 'SS2027')
})

test('parseJoinerCsv handles BOM, quotes, line breaks, extra columns, X->twitter, and ignores Area of Expertise', () => {
  const input = '\uFEFF  Submission ID ,Submitted at,First name,Last name,Private email,University email,Department,Phone,University,Degree,Merch size,LinkedIn,GitHub,Telegram,Discord,Instagram,X,Area of Expertise,Extra Column\r\n'
    + 'sub-1,2027-04-10 10:00:00,Ada,Example,ada@example.invalid,ada@tum.de,research,+49 170 111,"TU\n""Munich""",master,m,,,,,,@ada_x,ignored-expertise,ignored\r\n'
  const res = csv.parseJoinerCsv(input)
  assert.equal(res.ok, true)
  assert.equal(res.rows.length, 1)
  assert.equal(res.rows[0].validationErrors.length, 0)
  assert.equal(res.rows[0].rowNumber, 1)
  assert.equal(res.rows[0].fullName, 'Ada Example')
  assert.equal(res.rows[0].department, 'Research')
  assert.equal(res.rows[0].degree, 'Master')
  assert.equal(res.rows[0].merchSize, 'M')
  assert.equal(res.rows[0].university, 'TU\n"Munich"')
  assert.equal(res.rows[0].socials.twitter, '@ada_x')
  assert.equal('areaOfExpertise' in res.rows[0], false)
})

test('parseJoinerCsv enforces file limits, required columns, required fields, at least 1 social, and blocks President/VP', () => {
  assert.equal(csv.parseJoinerCsv('').ok, false)
  assert.equal(csv.parseJoinerCsv('First name,Last name\nAda,Example').ok, false)
  // Missing any social header at all
  assert.equal(
    csv.parseJoinerCsv(
      'Submission ID,Submitted at,First name,Last name,Private email,University email,Department,Phone,University,Degree,Merch size\n'
      + 's1,2027-04-10 10:00:00,Ada,Example,ada@example.invalid,ada@tum.de,Research,+49 1,TUM,Master,M',
    ).ok,
    false,
  )
  // Header-only (0 rows)
  assert.equal(
    csv.parseJoinerCsv(
      'Submission ID,Submitted at,First name,Last name,Private email,University email,Department,Phone,University,Degree,Merch size,GitHub\n',
    ).ok,
    false,
  )

  const over100 = [
    'Submission ID,Submitted at,First name,Last name,Private email,University email,Department,Phone,University,Degree,Merch size,GitHub',
    ...Array.from({ length: 101 }, (_, i) => `s${i},2027-04-10 10:00:00,A,B,a${i}@example.invalid,a${i}@tum.de,Research,+49 1,TUM,Master,M,gh${i}`),
  ].join('\n')
  assert.equal(csv.parseJoinerCsv(over100).ok, false)
  assert.equal(csv.parseJoinerCsv('a'.repeat(1_048_577)).ok, false)

  const badRows = 'Submission ID,Submitted at,First name,Last name,Private email,University email,Department,Phone,University,Degree,Merch size,GitHub\n'
    + 's1,2027-04-10 10:00:00,No,Social,no@example.invalid,no@tum.de,Research,+49 1,TUM,Master,M,\n'
    + 's2,2027-04-10 10:00:00,Bad,Dept,bad@example.invalid,bad@tum.de,President,+49 1,TUM,Master,M,gh2\n'
    + 's3,2027-04-10 10:00:00,Miss,Phone,mp@example.invalid,mp@tum.de,Research,,TUM,Master,M,gh3\n'
    + 's4,2027-04-10 10:00:00,Bad,Degree,bd@example.invalid,bd@tum.de,Vice President,+49 1,TUM,Postdoc,XXXL,gh4'
  const res = csv.parseJoinerCsv(badRows)
  assert.equal(res.ok, true)
  assert.match(res.rows[0].validationErrors.join(' '), /social/i)
  assert.match(res.rows[1].validationErrors.join(' '), /department/i)
  assert.match(res.rows[2].validationErrors.join(' '), /phone/i)
  assert.match(res.rows[3].validationErrors.join(' '), /department/i)
  assert.match(res.rows[3].validationErrors.join(' '), /degree/i)
  assert.match(res.rows[3].validationErrors.join(' '), /merch/i)
})

test('parseJoinerCsv marks older duplicate rows by private email, university email, or submission ID as replaced', () => {
  const dup = 'Submission ID,Submitted at,First name,Last name,Private email,University email,Department,Phone,University,Degree,Merch size,GitHub\n'
    + 's1,2027-04-10 10:00:00,Ada,Example,ada@example.invalid,ada@tum.de,Research,+49 1,TUM,Master,M,ada1\n'
    + 's2,2027-04-10 12:00:00,Ada,Example,ADA@example.invalid,ada@tum.de,Industry,+49 1,TUM,Master,M,ada2\n'
    + 's3,2027-04-10 11:00:00,Ada,Example,other@example.invalid,ADA@tum.de,Marketing,+49 1,TUM,Master,M,ada3\n'
    + 's4,2027-04-10 09:00:00,Bob,One,bob1@example.invalid,bob1@tum.de,Education,+49 2,TUM,Bachelor,L,bob1\n'
    + 's4,2027-04-10 09:00:00,Bob,Two,bob2@example.invalid,bob2@tum.de,Education,+49 2,TUM,Bachelor,L,bob2'
  const res = csv.parseJoinerCsv(dup)
  assert.equal(res.ok, true)
  assert.equal(res.rows[0].replacedByRow, 2)
  assert.equal(res.rows[1].replacedByRow, undefined)
  assert.equal(res.rows[2].replacedByRow, 2)
  // Equal timestamp tie-breaks to later row in file (row 5 beats row 4)
  assert.equal(res.rows[3].replacedByRow, 5)
  assert.equal(res.rows[4].replacedByRow, undefined)
})
