import assert from 'node:assert/strict'
import test, { describe } from 'node:test'
import { loadProvisioningModule } from './contract.helper.mjs'

const {
  RuleChangeError,
  buildRulebookCells,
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
  rule('google-workspace', 'default', '*', 'MEMBER', {
    groups: ['members@tum-blockchain.com'],
    preserveUserAccounts: true,
  }),
  ...['head_of_it', 'president', 'vice_president', 'board_member'].map((role) =>
    rule('google-workspace', 'governance_role', role, 'MEMBER', BOARD_GROUPS),
  ),
  rule(
    'google-workspace',
    'department',
    'Research',
    'MEMBER',
    { groups: ['research@tum-blockchain.com'], preserveUserAccounts: true },
    { enabled: false, version: 2 },
  ),
  rule('google-workspace', 'department', 'Marketing', 'MEMBER', {
    groups: ['marketing@tum-blockchain.com'],
    preserveUserAccounts: true,
  }),
  // A department with a rule but no members still gets a row.
  rule('google-workspace', 'department', 'Legal & Finance', 'MEMBER', { groups: ['legalfinance@tum-blockchain.com'] }),
  rule('github', 'default', '*', null, { basePermission: 'none' }),
  rule('github', 'governance_role', 'head_of_it', 'admin'),
  rule('github', 'explicit_grant', '*', 'member', { teams: ['members'] }),
]

const PLATFORMS = {
  'google-workspace': {
    id: 'google-workspace',
    name: 'Google Workspace',
    mode: 'automated',
    metadataLists: ['groups'],
    roles: [
      { id: 'MEMBER', label: 'Member', privileged: false },
      { id: 'MANAGER', label: 'Manager', privileged: true },
    ],
  },
  github: {
    id: 'github',
    name: 'GitHub',
    mode: 'automated',
    metadataLists: ['teams'],
    roles: [
      { id: 'member', label: 'Member', privileged: false },
      { id: 'admin', label: 'Owner (admin)', privileged: true },
    ],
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
  const top = rows
    .filter((row) => row.parentId === null)
    .map((row) => [row.group, row.subjectType, row.subjectValue, row.memberCount])

  test('lists active members, the two leadership seats, Board, departments and every other status', () => {
    assert.deepEqual(top, [
      ['active', 'default', '*', 7],
      ['leadership', 'governance_role', 'president', 1],
      ['leadership', 'governance_role', 'vice_president', 0],
      ['board', 'governance_role', 'board_member', 2],
      ['departments', 'department', 'IT & Development', 1],
      ['departments', 'department', 'Legal & Finance', 0],
      ['departments', 'department', 'Marketing', 2],
      ['departments', 'department', 'Research', 2],
      ['statuses', 'status', 'Passive', 0],
      ['statuses', 'status', 'Honorary', 0],
      ['statuses', 'status', 'Alumni', 1],
      ['statuses', 'status', 'Advisor', 1],
      ['statuses', 'status', 'Left', 0],
      ['statuses', 'status', 'Kicked out', 0],
    ])
  })

  test('Board expands to the department head seats, and every seat to its holder', () => {
    const seats = rows.filter((row) => row.parentId === 'governance_role:board_member')
    assert.deepEqual(
      seats.map((row) => [row.subjectValue, row.label, row.description]),
      [
        ['head_of_it', 'Head of IT & Development', 'Eve'],
        ['head_of_marketing', 'Head of Marketing', 'Gia'],
      ],
    )
    const holders = rows.filter((row) => row.parentId === 'governance_role:head_of_marketing')
    assert.deepEqual(
      holders.map((row) => [row.subjectKey, row.label, row.depth]),
      [['member:7', 'Gia', 2]],
    )
    assert.equal(rows.find((row) => row.id === 'governance_role:president').description, 'Finn')
  })

  test('departments and statuses expand to their members; a member keeps one rule wherever they appear', () => {
    const research = rows.filter((row) => row.parentId === 'department:research').map((row) => row.label)
    assert.deepEqual(research, ['Ada', 'Hal'])
    const advisors = rows.filter((row) => row.parentId === 'status:Advisor')
    assert.deepEqual(
      advisors.map((row) => [row.label, row.description]),
      [['Cleo', 'Advisor · Research']],
    )
    const gia = rows.filter((row) => row.subjectKey === 'member:7')
    assert.ok(gia.length >= 3)
    assert.equal(new Set(rows.map((row) => row.id)).size, rows.length)
  })

  test('merges department spellings case-insensitively and keeps the stored rule spelling', () => {
    assert.equal(
      rows.filter((row) => row.subjectType === 'department' && row.subjectValue.toLowerCase() === 'research').length,
      1,
    )
    assert.ok(rows.some((row) => row.subjectValue === 'Research'))
  })

  test('a leadership position in Department is not a department row unless a rule exists for it', () => {
    assert.ok(!rows.some((row) => row.subjectType === 'department' && row.subjectValue === 'President'))
    const withRule = buildRulebookRows(MEMBERS, [...RULES, rule('mailgun', 'department', 'President', 'admin')])
    assert.ok(withRule.rows.some((row) => row.subjectType === 'department' && row.subjectValue === 'President'))
  })

  test('a seat with a rule but no holder stays listed as vacant', () => {
    const withRule = buildRulebookRows(MEMBERS, [
      ...RULES,
      rule('github', 'governance_role', 'head_of_research', 'member'),
    ])
    const seat = withRule.rows.find((row) => row.subjectValue === 'head_of_research')
    assert.deepEqual(
      [seat.label, seat.description, seat.parentId],
      ['Head of Research', 'Vacant', 'governance_role:board_member'],
    )
  })

  test('group counts do not double count', () => {
    const { groups } = buildRulebookRows(MEMBERS, RULES)
    assert.deepEqual(
      groups.map((group) => [group.id, group.memberCount]),
      [
        ['active', 7],
        ['leadership', 1],
        ['board', 2],
        ['departments', 5],
        ['statuses', 2],
      ],
    )
  })
})

describe('rulebook cells', () => {
  const cellsFor = (rules) => buildRulebookCells(rows, MEMBERS, rules, [], ['google-workspace', 'github'])

  test('a member rule that differs from what the member inherits is highlighted', () => {
    const cells = cellsFor([...RULES, rule('google-workspace', 'member', '2', 'MANAGER')])
    const ben = cells['member:2']['google-workspace']
    assert.equal(ben.differs, true)
    assert.equal(ben.inherited.role, 'MEMBER')
    assert.equal(ben.inherited.source, 'Marketing')
    assert.equal(ben.effective.role, 'MANAGER')
    assert.equal(ben.effective.source, "this member's own rule")
    assert.equal(cells['member:1']['google-workspace'].differs, false)
  })

  test('a member rule that only changes the lists is highlighted too, and one that changes nothing is not', () => {
    const added = cellsFor([
      ...RULES,
      rule('google-workspace', 'member', '1', null, { groups: ['trading@tum-blockchain.com'] }),
    ])
    assert.equal(added['member:1']['google-workspace'].differs, true)
    assert.deepEqual(added['member:1']['google-workspace'].effective.lists.groups, [
      'members@tum-blockchain.com',
      'trading@tum-blockchain.com',
    ])
    const same = cellsFor([...RULES, rule('google-workspace', 'member', '1', 'MEMBER')])
    assert.equal(same['member:1']['google-workspace'].differs, false)
  })

  const grant = (member_id, platform_id, role, metadata = {}) => ({
    id: `${platform_id}:${member_id}`,
    member_id,
    platform_id,
    role,
    metadata,
    active: true,
    expires_at: null,
  })

  test('a personal grant that changes what the rules give is highlighted; one that repeats them is not', () => {
    const rules = [...RULES, rule('github', 'department', 'Marketing', 'member', { teams: ['members'] })]
    const grants = [
      grant(1, 'github', 'member', { teams: ['members'] }),
      grant(2, 'github', 'member', { teams: ['members'] }),
    ]
    const cells = buildRulebookCells(rows, MEMBERS, rules, grants, ['github'])
    // Ada has no GitHub rule, so only the grant gives access.
    const ada = cells['member:1'].github
    assert.equal(ada.differs, true)
    assert.equal(ada.withoutGrant.role, null)
    // The editor's "without this rule" still includes the grant.
    assert.equal(ada.inherited.role, 'member')
    assert.equal(ada.inherited.source, 'a personal grant')
    // Ben's department already gives the same.
    assert.equal(cells['member:2'].github.differs, false)
    assert.equal(cells['member:2'].github.withoutGrant, undefined)
  })

  test('a personal grant that changes a derived platform is highlighted there too', () => {
    const derived = { pitch: { platformId: 'github', role: 'admin', sourceName: 'GitHub' } }
    const cells = buildRulebookCells(rows, MEMBERS, RULES, [grant(1, 'github', 'member')], ['github', 'pitch'], {
      derived,
    })
    assert.equal(cells['member:1'].pitch.differs, true)
    assert.equal(cells['member:1'].pitch.withoutGrant.role, null)
  })

  test('a row whose role differs from the row above it is highlighted; one that only adds groups is not', () => {
    const cells = cellsFor([
      ...RULES,
      rule('github', 'department', 'Marketing', null, {}, {}),
      rule('github', 'governance_role', 'board_member', 'member'),
    ])
    assert.equal(cells['department:marketing']['google-workspace'].differs, false)
    assert.deepEqual(cells['department:marketing']['google-workspace'].effective.lists.groups, [
      'members@tum-blockchain.com',
      'marketing@tum-blockchain.com',
    ])
    assert.equal(cells['governance_role:board_member'].github.differs, true)
    assert.equal(cells['governance_role:head_of_it'].github.differs, true)
    assert.equal(cells['governance_role:head_of_it'].github.inherited.role, 'member')
    // A status has nothing above it.
    assert.equal(cells['status:Alumni'].github.differs, false)
  })

  test('a derived platform mirrors its source: everyone with Google Workspace is a Pitch admin', () => {
    const derived = { pitch: { platformId: 'google-workspace', role: 'admin', sourceName: 'Google Workspace' } }
    // A stored Pitch rule is ignored: Pitch has no rules of its own.
    const rules = [
      ...RULES,
      rule('pitch', 'default', '*', 'member'),
      rule('google-workspace', 'member', '2', null, { noAccess: true }),
    ]
    const cells = buildRulebookCells(rows, MEMBERS, rules, [], ['google-workspace', 'pitch'], { derived })
    const ada = cells['member:1']
    assert.ok(ada['google-workspace'].effective.role)
    assert.deepEqual(JSON.parse(JSON.stringify(ada.pitch.effective)), {
      role: 'admin',
      source: 'Google Workspace',
      lists: {},
    })
    // Ben has No access on Google, so no Pitch either, and the highlight follows Google's.
    const ben = cells['member:2']
    assert.equal(ben['google-workspace'].effective.role, null)
    assert.equal(ben.pitch.effective.role, null)
    assert.equal(ben.pitch.inherited.role, 'admin')
    assert.equal(ben.pitch.differs, true)
    // Lists and sources of other platforms never leak into the mirror.
    assert.deepEqual(Object.keys(cells['department:marketing'].pitch.effective.lists), [])
  })

  test('a suspended Google account gives no Pitch', () => {
    const derived = {
      pitch: {
        platformId: 'google-workspace',
        role: 'admin',
        sourceName: 'Google Workspace',
        exceptRoles: ['SUSPENDED'],
      },
    }
    const rules = [...RULES, rule('google-workspace', 'member', '1', 'SUSPENDED')]
    const cells = buildRulebookCells(rows, MEMBERS, rules, [], ['google-workspace', 'pitch'], { derived })
    assert.equal(cells['member:1']['google-workspace'].effective.role, 'SUSPENDED')
    assert.equal(cells['member:1'].pitch.effective.role, null)
  })
})

describe('previewRuleChange', () => {
  test('enabling a disabled department rule adds its group to its active members only', () => {
    const result = preview({
      platformId: 'google-workspace',
      subjectType: 'department',
      subjectValue: 'Research',
      targetRole: 'MEMBER',
      enabled: true,
      expectedVersion: 2,
    })
    assert.deepEqual(result.counts, { gain: 0, lose: 0, role: 0, details: 2 })
    assert.deepEqual(names(result, 'details'), ['Ada', 'Hal'])
    const ada = result.entries.find((entry) => entry.name === 'Ada')
    assert.deepEqual(
      [ada.beforeRole, ada.afterRole, ada.added, ada.removed],
      ['MEMBER', 'MEMBER', ['research@tum-blockchain.com'], []],
    )
    // Department rules never reach the advisor or the alumnus in Research.
    assert.ok(!result.entries.some((entry) => entry.name === 'Dan' || entry.name === 'Cleo'))
  })

  test('a change to a rule that stays disabled has no effect', () => {
    const result = preview({
      platformId: 'google-workspace',
      subjectType: 'department',
      subjectValue: 'Research',
      targetRole: 'MANAGER',
      enabled: false,
      expectedVersion: 2,
    })
    assert.deepEqual(result, { counts: { gain: 0, lose: 0, role: 0, details: 0 }, entries: [] })
  })

  test('disabling a rule removes its group; a member with another source keeps access', () => {
    const result = preview({
      platformId: 'google-workspace',
      subjectType: 'department',
      subjectValue: 'Marketing',
      targetRole: 'MEMBER',
      enabled: false,
      expectedVersion: 1,
    })
    // Ben falls back to the everyone rule. Gia keeps the board rule, which merges department groups too.
    assert.deepEqual(result.counts, { gain: 0, lose: 0, role: 0, details: 2 })
    assert.deepEqual(result.entries[0], {
      name: 'Ben',
      memberStatus: 'Active',
      kind: 'details',
      beforeRole: 'MEMBER',
      afterRole: 'MEMBER',
      added: [],
      removed: ['marketing@tum-blockchain.com'],
    })
    assert.deepEqual(result.entries[1].name, 'Gia')
    assert.deepEqual(result.entries[1].removed, ['marketing@tum-blockchain.com'])
  })

  test('removing a role takes access away; changing it is a role change', () => {
    const lose = preview({
      platformId: 'github',
      subjectType: 'governance_role',
      subjectValue: 'head_of_it',
      targetRole: null,
      enabled: true,
      expectedVersion: 1,
    })
    assert.deepEqual(lose.counts, { gain: 0, lose: 1, role: 0, details: 0 })
    assert.deepEqual(
      [lose.entries[0].name, lose.entries[0].beforeRole, lose.entries[0].afterRole],
      ['Eve', 'admin', null],
    )

    const change = preview({
      platformId: 'github',
      subjectType: 'governance_role',
      subjectValue: 'head_of_it',
      targetRole: 'member',
      enabled: true,
      expectedVersion: 1,
    })
    assert.deepEqual(change.counts, { gain: 0, lose: 0, role: 1, details: 0 })
    assert.deepEqual([change.entries[0].beforeRole, change.entries[0].afterRole], ['admin', 'member'])
  })

  test('a new rule gives access to every active member it covers, and personal grants still win', () => {
    const grants = [
      { id: 'g1', member_id: 2, platform_id: 'github', role: 'member', metadata: {}, active: true, expires_at: null },
    ]
    const result = preview(
      {
        platformId: 'github',
        subjectType: 'department',
        subjectValue: 'Marketing',
        targetRole: 'admin',
        enabled: true,
        expectedVersion: null,
      },
      { grants },
    )
    // Ben keeps his personal grant; Gia is a board member without a GitHub board rule, so the department applies.
    assert.deepEqual(result.counts, { gain: 1, lose: 0, role: 0, details: 0 })
    assert.deepEqual(names(result, 'gain'), ['Gia'])
  })

  test('a status rule gives that status access; a member rule sets one member apart', () => {
    const alumni = preview({
      platformId: 'google-workspace',
      subjectType: 'status',
      subjectValue: 'Alumni',
      targetRole: 'MEMBER',
      noAccess: false,
      enabled: true,
      expectedVersion: null,
      metadataPatch: { groups: ['alumni@tum-blockchain.com'] },
    })
    assert.deepEqual(names(alumni, 'gain'), ['Dan'])
    const block = preview({
      platformId: 'google-workspace',
      subjectType: 'member',
      subjectValue: '2',
      targetRole: null,
      noAccess: true,
      enabled: true,
      expectedVersion: null,
    })
    assert.deepEqual(names(block, 'lose'), ['Ben'])
    const extra = preview({
      platformId: 'google-workspace',
      subjectType: 'member',
      subjectValue: '2',
      targetRole: null,
      noAccess: false,
      enabled: true,
      expectedVersion: null,
      metadataPatch: { groups: ['trading@tum-blockchain.com'] },
    })
    assert.deepEqual(extra.entries, [
      {
        name: 'Ben',
        memberStatus: 'Active',
        kind: 'details',
        beforeRole: 'MEMBER',
        afterRole: 'MEMBER',
        added: ['trading@tum-blockchain.com'],
        removed: [],
      },
    ])
  })
})

describe('validation and saving', () => {
  const base = {
    platformId: 'google-workspace',
    subjectType: 'department',
    subjectValue: 'Marketing',
    targetRole: 'MEMBER',
    enabled: true,
    expectedVersion: 1,
    metadataPatch: {},
  }
  const plan = (change) => {
    const parsed = parseRuleChange(change)
    const existing = findStoredRule(RULES, parsed.platformId, parsed.subjectType, parsed.subjectValue)
    return planRuleSave(
      parsed,
      existing,
      validateRuleChange(parsed, { platform: PLATFORMS[parsed.platformId], rows, existing }),
    )
  }
  const rejects = (change, status, pattern) =>
    assert.throws(
      () => plan(change),
      (error) => {
        assert.ok(error instanceof RuleChangeError)
        assert.equal(error.status, status)
        assert.match(error.message, pattern)
        return true
      },
    )

  test('rejects roles outside the catalog, including a different casing', () => {
    rejects({ ...base, targetRole: 'OWNER' }, 400, /not a Google Workspace role/)
    rejects({ ...base, targetRole: 'member' }, 400, /not a Google Workspace role/)
  })

  test('rejects subjects that are not matrix rows', () => {
    rejects({ ...base, subjectValue: 'Sales' }, 400, /not in the rulebook/)
    rejects({ ...base, subjectType: 'governance_role', subjectValue: 'treasurer' }, 400, /not in the rulebook/)
    rejects({ ...base, subjectType: 'explicit_grant', subjectValue: '*' }, 400, /Unknown rule row/)
    rejects(
      { ...base, subjectType: 'status', subjectValue: 'Active', expectedVersion: null },
      400,
      /not in the rulebook/,
    )
    rejects({ ...base, subjectType: 'member', subjectValue: '99', expectedVersion: null }, 400, /not in the rulebook/)
  })

  test('rejects a stale or missing version with the reload message', () => {
    rejects({ ...base, expectedVersion: 2 }, 409, new RegExp(STALE_RULE_MESSAGE))
    rejects({ ...base, expectedVersion: null }, 409, /Reload/)
    rejects({ ...base, subjectValue: 'Web3 Talents', expectedVersion: null }, 400, /not in the rulebook/)
  })

  test('rejects settings the platform does not use, the retired advisors flag and replaced lists outside member rules', () => {
    rejects({ ...base, metadataPatch: { teams: ['x'] } }, 400, /no teams/)
    rejects({ ...base, metadataPatch: { preserveUserAccounts: false } }, 400, /can be edited here/)
    rejects({ ...base, metadataPatch: { allowAdvisors: true } }, 400, /can be edited here/)
    rejects({ ...base, metadataPatch: { replaceLists: true } }, 400, /Only a member's rule/)
  })

  test('refuses any rule on a platform that follows another one', () => {
    const platform = {
      ...PLATFORMS.github,
      id: 'pitch',
      name: 'Pitch',
      roles: [{ id: 'admin', label: 'Admin', privileged: true }],
      derivedFrom: { platformId: 'google-workspace', role: 'admin' },
    }
    const parsed = parseRuleChange({
      ...base,
      platformId: 'pitch',
      subjectValue: 'Research',
      targetRole: 'admin',
      metadataPatch: {},
      expectedVersion: null,
    })
    assert.throws(
      () => validateRuleChange(parsed, { platform, rows, existing: undefined }),
      /Pitch follows Google Workspace and has no rules of its own/,
    )
  })

  test('refuses a role the platform lists as not available, unless the rule already has it', () => {
    const platform = {
      ...PLATFORMS.github,
      roles: [
        ...PLATFORMS.github.roles,
        { id: 'owner', label: 'Owner', privileged: true, disabled: true, note: 'Not available.' },
      ],
    }
    const parsed = parseRuleChange({
      ...base,
      platformId: 'github',
      subjectValue: 'Research',
      targetRole: 'owner',
      expectedVersion: null,
    })
    assert.throws(() => validateRuleChange(parsed, { platform, rows, existing: undefined }), /Not available/)
    const kept = rule('github', 'department', 'Research', 'owner')
    assert.doesNotThrow(() => validateRuleChange(parsed, { platform, rows, existing: kept }))
  })

  test('keeps metadata keys the editor does not change', () => {
    const result = plan({
      ...base,
      metadataPatch: { groups: ['marketing@tum-blockchain.com', 'events@tum-blockchain.com'] },
    })
    assert.deepEqual(result.proposed.metadata, {
      groups: ['marketing@tum-blockchain.com', 'events@tum-blockchain.com'],
      preserveUserAccounts: true,
    })
    assert.equal(result.unchanged, false)
    assert.deepEqual(mergeRuleMetadata({ basePermission: 'none' }, { teams: [] }), { basePermission: 'none' })
    // The retired advisors flag is dropped on the next save; No access is stored as a flag.
    assert.deepEqual(mergeRuleMetadata({ allowAdvisors: true, groups: ['a'] }, {}, { noAccess: true }), {
      groups: ['a'],
      noAccess: true,
    })
    assert.deepEqual(mergeRuleMetadata({ noAccess: true }, {}), {})
  })

  test('marks an identical save as unchanged and needs a role to create a rule', () => {
    assert.equal(plan(base).unchanged, true)
    assert.throws(
      () => plan({ ...base, platformId: 'github', subjectValue: 'Research', targetRole: null, expectedVersion: null }),
      /Choose a role or No access/,
    )
    const noAccess = plan({
      ...base,
      platformId: 'github',
      subjectValue: 'Research',
      targetRole: null,
      noAccess: true,
      expectedVersion: null,
    })
    assert.deepEqual([noAccess.proposed.target_role, noAccess.proposed.metadata], [null, { noAccess: true }])
  })
})
