// Rules tab wording that the server's behaviour depends on.
import assert from 'node:assert/strict'
import test from 'node:test'

import { load } from '../helpers/load-ts-module.mjs'
import { loadProvisioningModule } from './contract.helper.mjs'

const rules = load('lib/accessRules.ts')
const { DESIRED_ACCESS_DEPENDENCIES } = loadProvisioningModule('desired.ts')

test('Leadership is the President and Vice President; Board covers the department heads', () => {
  assert.deepEqual(
    Array.from(rules.LEADERSHIP_SEATS, (seat) => seat.label),
    ['President', 'Vice President'],
  )
  assert.equal(rules.BOARD_ROW.label, 'Board members')
})

test('every members_main status has a row, and Active is the default rule', () => {
  assert.deepEqual(Array.from(rules.MEMBER_STATUS_VALUES), [
    'Active',
    'Passive',
    'Honorary',
    'Alumni',
    'Advisor',
    'Left',
    'Kicked out',
  ])
  assert.deepEqual(Array.from(rules.NON_ACTIVE_STATUSES), [
    'Passive',
    'Honorary',
    'Alumni',
    'Advisor',
    'Left',
    'Kicked out',
  ])
  assert.equal(rules.subjectKeyOf('default', '*'), 'default:*')
  assert.equal(rules.subjectKeyOf('department', ' Marketing '), 'department:marketing')
})

test('Not set and No access are told apart', () => {
  assert.notEqual(rules.NOT_SET_LABEL, rules.NO_ACCESS_LABEL)
  assert.match(rules.NOT_SET_HELP, /inherits/)
})

test('every rule that also decides another platform warns about it in the preview', () => {
  const deciding = Object.values(DESIRED_ACCESS_DEPENDENCIES)
    .flat()
    .map((dependency) => dependency.platformId)
  assert.ok(deciding.length > 0)
  for (const platformId of deciding) {
    assert.ok(rules.SHARED_ORGANIZATION_NOTES[platformId], `${platformId} needs a note`)
  }
  assert.match(rules.SHARED_ORGANIZATION_NOTES.vercel, /Vaultwarden/)
})
