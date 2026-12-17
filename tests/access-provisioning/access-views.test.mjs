import assert from 'node:assert/strict'
import test, { describe } from 'node:test'
import { load } from '../helpers/load-ts-module.mjs'

const platforms = load('lib/accessOverview.ts')
const views = load('app/(dashboard)/access-overview/_components/platform/accessViews.ts', {
  '@/lib/accessOverview': platforms,
})
const plain = (value) => JSON.parse(JSON.stringify(value))

const entry = (fields) => ({ memberKey: null, name: null, memberStatus: null, account: null, ...fields })

const summary = (fields = {}) => ({
  status: 'checked',
  checkedAt: '2026-12-14T09:30:00.000Z',
  correct: 0,
  correctMemberKeys: [],
  missing: [],
  remove: [],
  wrongRole: [],
  unmatched: [],
  protectedAccounts: [],
  ...fields,
})

// Google lists one membership per group; Ada misses two groups, Bob one.
const google = summary({
  correct: 5,
  correctMemberKeys: [3],
  missing: [
    entry({
      memberKey: 1,
      name: 'Ada',
      memberStatus: 'Active',
      account: 'ada@club.example',
      group: 'all@club.example',
      expectedRole: 'MEMBER',
    }),
    entry({
      memberKey: 1,
      name: 'Ada',
      memberStatus: 'Active',
      account: 'ada@club.example',
      group: 'it@club.example',
      expectedRole: 'MEMBER',
    }),
    entry({
      memberKey: 1,
      name: 'Ada',
      memberStatus: 'Active',
      account: 'ada@club.example',
      group: 'it@club.example',
      expectedRole: 'MEMBER',
    }),
    entry({
      memberKey: 2,
      name: 'Bob',
      memberStatus: 'Active',
      account: 'bob@club.example',
      group: 'all@club.example',
      expectedRole: 'MEMBER',
    }),
  ],
  remove: [
    entry({ account: 'Stranger@Else.example', group: 'all@club.example', currentRole: 'MEMBER' }),
    entry({ account: 'stranger@else.example', group: 'it@club.example', currentRole: 'MEMBER' }),
  ],
  protectedAccounts: [entry({ account: 'owner@club.example', group: 'all@club.example' })],
})

describe('Google Workspace per person', () => {
  test('merges group memberships into one row per person with group chips', () => {
    const rows = plain(views.groupByPerson(google.missing))
    assert.deepEqual(
      rows.map((row) => [row.key, row.name, row.groups]),
      [
        ['member:1', 'Ada', ['all@club.example', 'it@club.example']],
        ['member:2', 'Bob', ['all@club.example']],
      ],
    )
    assert.equal(rows[0].expectedRole, 'MEMBER')
  })

  test('accounts without a member are grouped by account, ignoring case', () => {
    const rows = views.groupByPerson(google.remove)
    assert.equal(rows.length, 1)
    assert.equal(rows[0].key, 'account:stranger@else.example')
    assert.deepEqual(plain(rows[0].groups), ['all@club.example', 'it@club.example'])
  })

  test('summary counts are people, not memberships', () => {
    assert.deepEqual(plain(views.countPeople(google)), {
      correct: 1,
      missing: 2,
      remove: 1,
      wrongRole: 0,
      unmatched: 0,
      protectedAccounts: 1,
    })
  })

  test('search matches name, account or group', () => {
    const rows = views.groupByPerson(google.missing)
    assert.deepEqual(plain(views.filterPersonRows(rows, ' ADA ').map((row) => row.key)), ['member:1'])
    assert.deepEqual(plain(views.filterPersonRows(rows, 'bob@').map((row) => row.key)), ['member:2'])
    assert.deepEqual(plain(views.filterPersonRows(rows, 'it@club').map((row) => row.key)), ['member:1'])
    assert.equal(views.filterPersonRows(rows, '').length, 2)
  })
})

describe('by member', () => {
  const directory = [
    { id: 1, Name: 'Ada Lovelace', Status: 'Active' },
    { id: 2, Name: 'Bob', Status: 'Active' },
    { id: 3, Name: 'Cy', Status: 'Alumni' },
    { id: 4, Name: 'Dee', Status: 'Active' },
  ]
  const github = summary({
    correctMemberKeys: [1],
    unmatched: [entry({ memberKey: 2, name: 'Bob', memberStatus: 'Active', missingField: 'GitHub username' })],
    wrongRole: [
      entry({
        memberKey: 3,
        name: 'Cy',
        memberStatus: 'Alumni',
        account: 'cy',
        currentRole: 'admin',
        expectedRole: 'member',
      }),
    ],
    remove: [entry({ memberKey: 3, name: 'Cy', memberStatus: 'Alumni', account: 'cy-old', currentRole: 'member' })],
  })
  const results = {
    'google-workspace': google,
    github,
    supabase: { status: 'failed', reason: 'timeout' },
    notion: { status: 'not_connected' },
  }
  const rows = plain(views.buildMemberRows(results, directory))
  const byKey = Object.fromEntries(rows.map((row) => [row.key, row]))

  test('has one row per person seen on any checked platform, sorted by name', () => {
    assert.deepEqual(
      rows.map((row) => row.name),
      ['Ada Lovelace', 'Bob', 'Cy', 'owner@club.example', 'Stranger@Else.example'],
    )
    // Dee appears nowhere: no access expected and none held, so no row.
    assert.equal(byKey['member:4'], undefined)
  })

  test('cells show each platform’s state, and unchecked platforms stay unknown', () => {
    const ada = byKey['member:1']
    assert.equal(ada.cells['google-workspace'].status, 'missing')
    assert.deepEqual(ada.cells['google-workspace'].groups, ['all@club.example', 'it@club.example'])
    assert.equal(ada.cells.github.status, 'correct')
    assert.equal(ada.cells.supabase.status, 'unknown')
    assert.equal(ada.cells.notion.status, 'unknown')
    assert.equal(byKey['member:3'].cells['google-workspace'].status, 'correct')
    assert.equal(byKey['member:3'].cells.vercel.status, 'unknown')
    assert.equal(byKey['member:2'].cells.github.status, 'unmatched')
  })

  test('several states on one platform show the one to act on first', () => {
    // Cy holds a wrong role on one account and a second account that should go.
    assert.equal(byKey['member:3'].cells.github.status, 'remove')
  })

  test('names and status come from the directory; non-members keep their account', () => {
    assert.equal(byKey['member:1'].name, 'Ada Lovelace')
    assert.equal(byKey['member:3'].memberStatus, 'Alumni')
    const stranger = byKey['account:stranger@else.example']
    assert.equal(stranger.isMember, false)
    assert.equal(stranger.memberKey, null)
    assert.equal(stranger.cells.github.status, 'none')
  })

  test('a member missing from the directory still gets a readable name', () => {
    const [row] = plain(views.buildMemberRows({ github: summary({ correctMemberKeys: [9] }) }, []))
    assert.equal(row.name, 'Member #9')
  })

  test('only members with something to fix count as having issues; protected owners do not', () => {
    assert.equal(byKey['member:1'].hasIssue, true)
    const owner = byKey['account:owner@club.example']
    assert.equal(owner.cells['google-workspace'].status, 'protectedAccounts')
    assert.equal(owner.hasIssue, false)
    const correctOnly = plain(views.buildMemberRows({ github: summary({ correctMemberKeys: [4] }) }, directory))
    assert.equal(correctOnly[0].hasIssue, false)
  })

  test('filters by issue and by name', () => {
    const all = views.buildMemberRows(results, directory)
    assert.deepEqual(plain(views.filterMemberRows(all, { query: '', onlyIssues: true }).map((row) => row.key)), [
      'member:1',
      'member:2',
      'member:3',
      'account:stranger@else.example',
    ])
    assert.equal(views.filterMemberRows(all, { query: '', onlyIssues: false }).length, 5)
    assert.deepEqual(plain(views.filterMemberRows(all, { query: 'love', onlyIssues: true }).map((row) => row.key)), [
      'member:1',
    ])
  })
})

test('a person row keeps the department, and is null without one', () => {
  const rows = plain(
    views.groupByPerson([
      entry({
        memberKey: 7,
        name: 'Dee',
        memberStatus: 'Active',
        account: 'dee@club.example',
        department: 'Marketing',
      }),
      entry({ account: 'nobody@else.example' }),
    ]),
  )
  assert.deepEqual(
    rows.map((row) => row.department),
    ['Marketing', null],
  )
})
