import assert from 'node:assert/strict'
import test, { describe } from 'node:test'
import { loadProvisioningModule } from './contract.helper.mjs'

const {
  RuleChangeError,
  buildRulebookRows,
  findStoredRule,
  mergeRuleMetadata,
  parseRuleChange,
  planRuleSave,
  previewRuleChange,
  validateRuleChange,
} = loadProvisioningModule('rulebook.ts')
const { STALE_RULE_MESSAGE } = loadProvisioningModule('lib/accessRules.ts')

// Fictional members only.
const MEMBERS = [
  { id: 1, Name: 'Ada', Status: 'Active', Role: 'Core Member', Department: 'Research' },
  { id: 2, Name: 'Ben', Status: 'Active', Role: 'Core Member', Department: 'Marketing' },
  { id: 3, Name: 'Cleo', Status: 'Advisor', Role: 'Core Member', Department: 'Research' },
  { id: 4, Name: 'Dan', Status: 'Alumni', Role: 'Ex-Core Member', Department: 'Research' },
  { id: 5, Name: 'Eve', Status: 'Active', Role: 'Board Member', Department: 'IT & Development' },
  { id: 6, Name: 'Finn', Status: 'Active', Role: 'Board Member', Department: 'President' },
  { id: 7, Name: 'Gia', Status: 'Active', Role: 'Board Member', Department: 'Marketing' },
  { id: 8, Name: 'Hal', Status: 'Active', Role: 'Core Member', Department: ' research ' },
  { id: 9, Name: 'Ivy', Status: 'Active', Role: 'Core Member', Department: '' },
]

const rule = (platform_id, subject_type, subject_value, target_role, metadata = {}, overrides = {}) => ({
  id: `${platform_id}:${subject_type}:${subject_value}`,
  platform_id,
  subject_type,
  subject_value,
  target_role,
  metadata,
  enabled: true,
  version: 1,
  ...overrides,
})

const BOARD_GROUPS = { groups: ['members@tum-blockchain.com', 'board@tum-blockchain.com'], preserveUserAccounts: true }
const RULES = [
  rule('google-workspace', 'default', '*', 'MEMBER', { groups: ['members@tum-blockchain.com'], preserveUserAccounts: true }),
  ...['head_of_it', 'president', 'vice_president', 'board_member'].map((role) =>
    rule('google-workspace', 'governance_role', role, 'MEMBER', BOARD_GROUPS)),
  rule('google-workspace', 'department', 'Research', 'MEMBER',
    { groups: ['research@tum-blockchain.com'], allowAdvisors: true, preserveUserAccounts: true },
    { enabled: false, version: 2 }),
  rule('google-workspace', 'department', 'Marketing', 'MEMBER',
    { groups: ['marketing@tum-blockchain.com'], allowAdvisors: true, preserveUserAccounts: true }),
  rule('google-workspace', 'department', 'IT&Dev', 'MEMBER', { groups: ['it@tum-blockchain.com'] }),
  rule('github', 'default', '*', null, { basePermission: 'none' }),
  rule('github', 'governance_role', 'head_of_it', 'admin'),
  rule('github', 'explicit_grant', '*', 'member', { teams: ['members'] }),
]

const PLATFORMS = {
  'google-workspace': {
    id: 'google-workspace', name: 'Google Workspace', mode: 'automated', metadataLists: ['groups'],
    roles: [{ id: 'MEMBER', label: 'Member', privileged: false }, { id: 'MANAGER', label: 'Manager', privileged: true }],
  },
  github: {
    id: 'github', name: 'GitHub', mode: 'automated', metadataLists: ['teams'],
    roles: [{ id: 'member', label: 'Member', privileged: false }, { id: 'admin', label: 'Owner (admin)', privileged: true }],
  },
}

const { rows } = buildRulebookRows(MEMBERS, RULES)

/** Runs the same steps as the API: parse, validate, plan, preview. */
function preview(change, { grants = [], rules = RULES } = {}) {
  const parsed = parseRuleChange({ metadataPatch: {}, ...change })
  const existing = findStoredRule(rules, parsed.platformId, parsed.subjectType, parsed.subjectValue)
  const row = validateRuleChange(parsed, { platform: PLATFORMS[parsed.platformId], rows, existing })
  const plan = planRuleSave(parsed, existing, row)
  return previewRuleChange({ members: MEMBERS, rules, grants, proposed: plan.proposed, replacesId: existing?.id })
}

const names = (result, kind) => result.entries.filter((entry) => entry.kind === kind).map((entry) => entry.name)

describe('rulebook rows', () => {
  test('lists everyone, the governance roles in fixed order, then departments with counts only', () => {
    assert.deepEqual(
      rows.map((row) => [row.subjectType, row.subjectValue, row.activeMembers, row.advisors]),
      [
        ['default', '*', 7, 1],
        ['governance_role', 'head_of_it', 1, 0],
        ['governance_role', 'president', 1, 0],
        ['governance_role', 'vice_president', 0, 0],
        ['governance_role', 'board_member', 1, 0],
        ['department', 'IT & Development', 1, 0],
        ['department', 'IT&Dev', 0, 0],
        ['department', 'Marketing', 2, 0],
        ['department', 'Research', 2, 1],
      ],
    )
    for (const row of rows) assert.ok(!('Name' in row) && !('members' in row))
  })

  test('merges department spellings case-insensitively and keeps the stored rule spelling', () => {
    assert.equal(rows.filter((row) => row.subjectValue.toLowerCase() === 'research').length, 1)
    assert.ok(rows.some((row) => row.subjectValue === 'Research'))
  })

  test('a leadership position in Department is not a department row unless a rule exists for it', () => {
    assert.ok(!rows.some((row) => row.subjectType === 'department' && row.subjectValue === 'President'))
    const withRule = buildRulebookRows(MEMBERS, [...RULES, rule('mailgun', 'department', 'President', 'admin')])
    assert.ok(withRule.rows.some((row) => row.subjectType === 'department' && row.subjectValue === 'President'))
  })

  test('group counts do not double count', () => {
    const { groups } = buildRulebookRows(MEMBERS, RULES)
    assert.deepEqual(groups.map((group) => [group.id, group.activeMembers, group.advisors]), [
      ['everyone', 7, 1],
      ['leadership', 2, 0],
      ['board', 1, 0],
      ['departments', 5, 1],
    ])
  })
})

describe('previewRuleChange', () => {
  test('enabling a disabled department rule adds its group to members and gives opted-in advisors access', () => {
    const result = preview({ platformId: 'google-workspace', subjectType: 'department', subjectValue: 'Research', targetRole: 'MEMBER', enabled: true, expectedVersion: 2 })
    assert.deepEqual(result.counts, { gain: 1, lose: 0, role: 0, details: 2 })
    assert.deepEqual(names(result, 'gain'), ['Cleo'])
    assert.deepEqual(names(result, 'details'), ['Ada', 'Hal'])
    const ada = result.entries.find((entry) => entry.name === 'Ada')
    assert.deepEqual([ada.beforeRole, ada.afterRole, ada.added, ada.removed], ['MEMBER', 'MEMBER', ['research@tum-blockchain.com'], []])
    // Alumni never get access, whatever the rules say.
    assert.ok(!result.entries.some((entry) => entry.name === 'Dan'))
  })

  test('a change to a rule that stays disabled has no effect', () => {
    const result = preview({ platformId: 'google-workspace', subjectType: 'department', subjectValue: 'Research', targetRole: 'MANAGER', enabled: false, expectedVersion: 2 })
    assert.deepEqual(result, { counts: { gain: 0, lose: 0, role: 0, details: 0 }, entries: [] })
  })

  test('disabling a rule removes its group; a member with another source keeps access', () => {
    const result = preview({ platformId: 'google-workspace', subjectType: 'department', subjectValue: 'Marketing', targetRole: 'MEMBER', enabled: false, expectedVersion: 1 })
    // Ben falls back to the everyone rule. Gia keeps the board rule, which merges department groups too.
    assert.deepEqual(result.counts, { gain: 0, lose: 0, role: 0, details: 2 })
    assert.deepEqual(result.entries[0], {
      name: 'Ben', memberStatus: 'Active', kind: 'details', beforeRole: 'MEMBER', afterRole: 'MEMBER',
      added: [], removed: ['marketing@tum-blockchain.com'],
    })
    assert.deepEqual(result.entries[1].name, 'Gia')
    assert.deepEqual(result.entries[1].removed, ['marketing@tum-blockchain.com'])
  })

  test('removing a role takes access away; changing it is a role change', () => {
    const lose = preview({ platformId: 'github', subjectType: 'governance_role', subjectValue: 'head_of_it', targetRole: null, enabled: true, expectedVersion: 1 })
    assert.deepEqual(lose.counts, { gain: 0, lose: 1, role: 0, details: 0 })
    assert.deepEqual([lose.entries[0].name, lose.entries[0].beforeRole, lose.entries[0].afterRole], ['Eve', 'admin', null])

    const change = preview({ platformId: 'github', subjectType: 'governance_role', subjectValue: 'head_of_it', targetRole: 'member', enabled: true, expectedVersion: 1 })
    assert.deepEqual(change.counts, { gain: 0, lose: 0, role: 1, details: 0 })
    assert.deepEqual([change.entries[0].beforeRole, change.entries[0].afterRole], ['admin', 'member'])
  })

  test('a new rule gives access to every active member it covers, and personal grants still win', () => {
    const grants = [{ id: 'g1', member_id: 2, platform_id: 'github', role: 'member', metadata: {}, active: true, expires_at: null }]
    const result = preview({ platformId: 'github', subjectType: 'department', subjectValue: 'Marketing', targetRole: 'admin', enabled: true, expectedVersion: null }, { grants })
    // Ben keeps his personal grant; Gia is a board member without a GitHub board rule, so the department applies.
    assert.deepEqual(result.counts, { gain: 1, lose: 0, role: 0, details: 0 })
    assert.deepEqual(names(result, 'gain'), ['Gia'])
  })

  test('advisors are included only when the rule opts in', () => {
    const optOut = preview({ platformId: 'google-workspace', subjectType: 'department', subjectValue: 'Research', targetRole: 'MEMBER', enabled: true, expectedVersion: 2, metadataPatch: { allowAdvisors: false } })
    assert.equal(optOut.counts.gain, 0)
    assert.ok(!optOut.entries.some((entry) => entry.name === 'Cleo'))
  })
})

describe('validation and saving', () => {
  const base = { platformId: 'google-workspace', subjectType: 'department', subjectValue: 'Marketing', targetRole: 'MEMBER', enabled: true, expectedVersion: 1, metadataPatch: {} }
  const plan = (change) => {
    const parsed = parseRuleChange(change)
    const existing = findStoredRule(RULES, parsed.platformId, parsed.subjectType, parsed.subjectValue)
    return planRuleSave(parsed, existing, validateRuleChange(parsed, { platform: PLATFORMS[parsed.platformId], rows, existing }))
  }
  const rejects = (change, status, pattern) => assert.throws(() => plan(change), (error) => {
    assert.ok(error instanceof RuleChangeError)
    assert.equal(error.status, status)
    assert.match(error.message, pattern)
    return true
  })

  test('rejects roles outside the catalog, including a different casing', () => {
    rejects({ ...base, targetRole: 'OWNER' }, 400, /not a Google Workspace role/)
    rejects({ ...base, targetRole: 'member' }, 400, /not a Google Workspace role/)
  })

  test('rejects subjects that are not matrix rows', () => {
    rejects({ ...base, subjectValue: 'Sales' }, 400, /not in the rulebook/)
    rejects({ ...base, subjectType: 'governance_role', subjectValue: 'treasurer' }, 400, /not in the rulebook/)
    rejects({ ...base, subjectType: 'explicit_grant', subjectValue: '*' }, 400, /Unknown rule row/)
  })

  test('rejects a stale or missing version with the reload message', () => {
    rejects({ ...base, expectedVersion: 2 }, 409, new RegExp(STALE_RULE_MESSAGE))
    rejects({ ...base, expectedVersion: null }, 409, /Reload/)
    rejects({ ...base, subjectValue: 'Web3 Talents', expectedVersion: null }, 400, /not in the rulebook/)
  })

  test('rejects settings the platform does not use and advisors on governance rules', () => {
    rejects({ ...base, metadataPatch: { teams: ['x'] } }, 400, /no teams/)
    rejects({ ...base, metadataPatch: { preserveUserAccounts: false } }, 400, /can be edited here/)
    rejects({ ...base, subjectType: 'governance_role', subjectValue: 'board_member', metadataPatch: { allowAdvisors: true } }, 400, /Advisors/)
  })

  test('keeps metadata keys the editor does not change', () => {
    const result = plan({ ...base, metadataPatch: { groups: ['marketing@tum-blockchain.com', 'events@tum-blockchain.com'], allowAdvisors: false } })
    assert.deepEqual(result.proposed.metadata, {
      groups: ['marketing@tum-blockchain.com', 'events@tum-blockchain.com'],
      preserveUserAccounts: true,
    })
    assert.equal(result.unchanged, false)
    assert.deepEqual(mergeRuleMetadata({ basePermission: 'none' }, { teams: [] }), { basePermission: 'none' })
  })

  test('marks an identical save as unchanged and needs a role to create a rule', () => {
    assert.equal(plan(base).unchanged, true)
    assert.throws(
      () => plan({ ...base, platformId: 'github', subjectValue: 'Research', targetRole: null, expectedVersion: null }),
      /Choose a role/,
    )
  })
})
