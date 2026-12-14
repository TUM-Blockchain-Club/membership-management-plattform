// Rules tab wording that the server's behaviour depends on.
import assert from 'node:assert/strict'
import test from 'node:test'

import { load } from '../helpers/load-ts-module.mjs'
import { loadProvisioningModule } from './contract.helper.mjs'

const rules = load('lib/accessRules.ts')
const { DESIRED_ACCESS_DEPENDENCIES } = loadProvisioningModule('desired.ts')

test('a row nobody is in says so', () => {
  assert.equal(rules.describeCounts({ activeMembers: 0, advisors: 0 }), 'no members')
  assert.equal(rules.describeCounts({ activeMembers: 9, advisors: 1 }), '9 active · 1 advisor')
  assert.equal(rules.describeCounts({ activeMembers: 0, advisors: 2 }), '2 advisors')
  assert.equal(rules.describeCounts({ activeMembers: 5, advisors: 0 }), '5 active')
})

test('the Board row says it leaves out leadership', () => {
  const board = rules.GOVERNANCE_ROWS.find((row) => row.value === 'board_member')
  assert.equal(board.label, 'Board members (without leadership)')
})

test('every rule that also decides another platform warns about it in the preview', () => {
  const deciding = Object.values(DESIRED_ACCESS_DEPENDENCIES).flat().map((dependency) => dependency.platformId)
  assert.ok(deciding.length > 0)
  for (const platformId of deciding) {
    assert.ok(rules.SHARED_ORGANIZATION_NOTES[platformId], `${platformId} needs a note`)
  }
  assert.match(rules.SHARED_ORGANIZATION_NOTES.vercel, /Vaultwarden/)
})
