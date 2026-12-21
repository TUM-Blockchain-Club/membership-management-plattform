import assert from 'node:assert/strict'
import test from 'node:test'

import {
  canEditDashboardMember,
  canEditProfileField,
  getEditableMemberPayload,
} from '../app/dashboard/lib/memberUtils.ts'

test('board members can edit members from every department', () => {
  const boardMember = { id: 1 }
  const targetMember = { id: 2 }

  assert.equal(
    canEditDashboardMember({
      actor: boardMember,
      target: targetMember,
      hasSpecialAccess: false,
      isBoardMember: true,
    }),
    true
  )
})

test('ordinary members keep self-only editing access', () => {
  const member = { id: 1 }

  assert.equal(
    canEditDashboardMember({
      actor: member,
      target: member,
      hasSpecialAccess: false,
      isBoardMember: false,
    }),
    true
  )
  assert.equal(
    canEditDashboardMember({
      actor: member,
      target: { id: 2 },
      hasSpecialAccess: false,
      isBoardMember: false,
    }),
    false
  )
})

test('special-access users retain access to other members', () => {
  assert.equal(
    canEditDashboardMember({
      actor: { id: 1 },
      target: { id: 2 },
      hasSpecialAccess: true,
      isBoardMember: false,
    }),
    true
  )
})

test('only admins can change department, role, status and semester joined', () => {
  for (const fieldKey of ['Department', 'Role', 'Status', 'Semester Joined']) {
    for (const isOwnProfile of [true, false]) {
      assert.equal(
        canEditProfileField({ fieldKey, isOwnProfile, hasSpecialAccess: false, targetHasSpecialAccess: false }),
        false,
        `${fieldKey} must be locked for non-admins (own profile: ${isOwnProfile})`
      )
      assert.equal(
        canEditProfileField({ fieldKey, isOwnProfile, hasSpecialAccess: true, targetHasSpecialAccess: false }),
        true,
        `${fieldKey} must be editable for admins (own profile: ${isOwnProfile})`
      )
    }
  }
})

test('members can add, change and clear their own university email and merch size', () => {
  for (const fieldKey of ['University Email', 'Size Merch']) {
    assert.equal(
      canEditProfileField({ fieldKey, isOwnProfile: true, hasSpecialAccess: false, targetHasSpecialAccess: false }),
      true
    )
  }
  for (const value of ['you@tum.de', '']) {
    assert.deepEqual(getEditableMemberPayload({ 'University Email': value }), { 'University Email': value })
  }
})
