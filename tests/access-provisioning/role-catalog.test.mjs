import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { REPO_ROOT, loadProvisioningModule } from './contract.helper.mjs'

const { defaultAdapterRegistry } = loadProvisioningModule('index.ts')

// Copied from the seed in supabase/migrations/2026-12-16_03_access_provisioning_rules.sql:
// [platform_id, subject_type, subject_value, target_role]. The last test keeps it in sync.
const SEEDED_RULES = [
  // github
  ['github', 'default', '*', null],
  ['github', 'governance_role', 'head_of_it', 'admin'],
  ['github', 'governance_role', 'president', 'admin'],
  ['github', 'governance_role', 'vice_president', 'admin'],
  ['github', 'explicit_grant', '*', 'member'],
  // vercel
  ['vercel', 'default', '*', null],
  ['vercel', 'governance_role', 'head_of_it', 'vaultwarden_collection_member'],
  ['vercel', 'governance_role', 'president', 'vaultwarden_collection_member'],
  ['vercel', 'governance_role', 'vice_president', 'vaultwarden_collection_member'],
  ['vercel', 'explicit_grant', '*', 'vaultwarden_collection_member'],
  // vaultwarden
  ['vaultwarden', 'default', '*', null],
  ['vaultwarden', 'governance_role', 'head_of_it', 'admin'],
  ['vaultwarden', 'governance_role', 'president', 'admin'],
  ['vaultwarden', 'governance_role', 'vice_president', 'admin'],
  ['vaultwarden', 'explicit_grant', '*', 'user'],
  // supabase
  ['supabase', 'default', '*', null],
  ['supabase', 'governance_role', 'head_of_it', 'Administrator'],
  ['supabase', 'governance_role', 'president', 'Administrator'],
  ['supabase', 'governance_role', 'vice_president', 'Administrator'],
  ['supabase', 'explicit_grant', '*', 'Developer'],
  // mailgun
  ['mailgun', 'default', '*', null],
  ['mailgun', 'governance_role', 'head_of_it', 'admin'],
  ['mailgun', 'governance_role', 'president', null],
  ['mailgun', 'governance_role', 'vice_president', null],
  ['mailgun', 'explicit_grant', '*', 'developer'],
  // plausible
  ['plausible', 'default', '*', null],
  ['plausible', 'governance_role', 'head_of_it', 'admin'],
  ['plausible', 'governance_role', 'president', 'admin'],
  ['plausible', 'governance_role', 'vice_president', 'admin'],
  ['plausible', 'explicit_grant', '*', 'viewer'],
  // google-workspace
  ['google-workspace', 'default', '*', 'MEMBER'],
  ['google-workspace', 'governance_role', 'head_of_it', 'MEMBER'],
  ['google-workspace', 'governance_role', 'president', 'MEMBER'],
  ['google-workspace', 'governance_role', 'vice_president', 'MEMBER'],
  ['google-workspace', 'governance_role', 'board_member', 'MEMBER'],
  ['google-workspace', 'department', 'IT & Development', 'MEMBER'],
  ['google-workspace', 'department', 'Marketing', 'MEMBER'],
  ['google-workspace', 'department', 'Industry', 'MEMBER'],
  ['google-workspace', 'department', 'Legal & Finance', 'MEMBER'],
  ['google-workspace', 'department', 'External Relations', 'MEMBER'],
  ['google-workspace', 'department', 'Research', 'MEMBER'],
  ['google-workspace', 'department', 'Web3 Talents', 'MEMBER'],
  ['google-workspace', 'explicit_grant', '*', 'MEMBER'],
  // notion
  ['notion', 'default', '*', 'teamspace_member'],
  ['notion', 'governance_role', 'head_of_it', 'board_group'],
  ['notion', 'governance_role', 'president', 'board_group'],
  ['notion', 'governance_role', 'vice_president', 'board_group'],
  ['notion', 'governance_role', 'board_member', 'board_group'],
  ['notion', 'explicit_grant', '*', 'teamspace_member'],
  // tally
  ['tally', 'default', '*', 'member'],
  ['tally', 'governance_role', 'head_of_it', 'admin'],
  ['tally', 'governance_role', 'president', 'admin'],
  ['tally', 'governance_role', 'vice_president', 'admin'],
  ['tally', 'explicit_grant', '*', 'member'],
  // whatsapp
  ['whatsapp', 'default', '*', null],
  ['whatsapp', 'governance_role', 'head_of_it', 'admin'],
  ['whatsapp', 'governance_role', 'president', 'admin'],
  ['whatsapp', 'governance_role', 'vice_president', 'admin'],
  ['whatsapp', 'explicit_grant', '*', 'community_member'],
  // ghost
  ['ghost', 'default', '*', null],
  ['ghost', 'governance_role', 'head_of_it', 'admin'],
  ['ghost', 'governance_role', 'president', 'admin'],
  ['ghost', 'governance_role', 'vice_president', 'admin'],
  ['ghost', 'explicit_grant', '*', 'author'],
]

// supabase/migrations/2026-12-16_08_access_provisioning_rule_hierarchy.sql narrows Mailgun to basic or admin and
// Tally to member; the rules as they are after it.
const MIGRATED_ROLES = {
  mailgun: { developer: 'basic', support: 'basic', billing: 'basic' },
  tally: { admin: 'member' },
}
const CURRENT_RULES = SEEDED_RULES.map(([platform, subjectType, subjectValue, targetRole]) => [
  platform,
  subjectType,
  subjectValue,
  MIGRATED_ROLES[platform]?.[targetRole] ?? targetRole,
])

test('every seeded target_role, after the hierarchy migration, exists in its platform role catalog with the same casing', () => {
  const missing = []
  for (const [platform, subjectType, subjectValue, targetRole] of CURRENT_RULES) {
    if (targetRole === null) continue
    const adapter = defaultAdapterRegistry.get(platform)
    assert.ok(adapter, `no adapter registered for seeded platform "${platform}"`)
    // A derived platform (Pitch) ignores its stored rules: it follows its source platform.
    if (adapter.derivedFrom) continue
    if (!adapter.roles.some((role) => role.id === targetRole)) {
      missing.push(`${platform} ${subjectType} ${subjectValue}: "${targetRole}"`)
    }
  }
  assert.deepEqual(missing, [])
})

test('every seeded platform has a catalog and leadership roles are marked privileged where they are admin roles', () => {
  const platforms = new Set(SEEDED_RULES.map(([platform]) => platform))
  for (const platform of platforms) {
    const { roles } = defaultAdapterRegistry.require(platform)
    assert.ok(roles.length > 0, `${platform} has an empty role catalog`)
    for (const role of roles) {
      if (/^(admin|administrator|owner)$/i.test(role.id)) {
        assert.equal(role.privileged, true, `${platform} ${role.id} must be privileged`)
      }
    }
  }
  // Owner-level roles are protected by the adapters, so rules must not be able to assign them:
  // one may only be listed disabled, to show it is not available.
  for (const adapter of defaultAdapterRegistry.list()) {
    assert.ok(
      !adapter.roles.some((role) => /^owner$/i.test(role.id) && !role.disabled),
      `${adapter.id} lists an owner role`,
    )
  }
})

test('the fixture matches the seed in supabase/migrations/2026-12-16_03_access_provisioning_rules.sql', () => {
  const sql = readFileSync(
    path.join(REPO_ROOT, 'supabase/migrations/2026-12-16_03_access_provisioning_rules.sql'),
    'utf8',
  ).replace(/\r\n/g, '\n')
  const start = sql.indexOf('with seeded as (')
  const end = sql.indexOf('on conflict (platform_id, subject_type, subject_value) do nothing', start)
  assert.ok(start > 0 && end > start, 'seed statement not found')
  const tuple = /\(\s*'([^']+)'\s*,\s*'([^']+)'\s*,\s*'([^']*)'\s*,\s*(null|'[^']*')\s*,\s*'\{.*?\}'::jsonb\s*\)/g
  const seeded = [...sql.slice(start, end).matchAll(tuple)].map((match) => [
    match[1],
    match[2],
    match[3],
    match[4] === 'null' ? null : match[4].slice(1, -1),
  ])
  assert.deepEqual(seeded, SEEDED_RULES)
})

test('admin-level flags, cautionary labels and the manual-platform roles are as agreed', () => {
  const role = (platform, id) => {
    const found = defaultAdapterRegistry.require(platform).roles.find((item) => item.id === id)
    assert.ok(found, `${platform} has no "${id}" role`)
    return found
  }
  // Roles that can manage keys, billing, other people's access or every teamspace.
  for (const [platform, id] of [
    ['mailgun', 'admin'],
    ['vaultwarden', 'manager'],
    ['vaultwarden', 'admin'],
    ['notion', 'board_group'],
    ['github', 'admin'],
    ['google-workspace', 'SUPER_ADMIN'],
    ['tally', 'owner'],
  ]) {
    assert.equal(role(platform, id).privileged, true, `${platform} ${id} must be privileged`)
  }
  for (const [platform, id] of [
    ['ghost', 'contributor'],
    ['ghost', 'editor'],
    ['plausible', 'editor'],
  ]) {
    assert.equal(role(platform, id).privileged, false, `${platform} ${id} is not admin-level`)
  }
  // Member or Super admin, plus Suspended account for the Left and Kicked out rows.
  assert.deepEqual(
    defaultAdapterRegistry.require('google-workspace').roles.map((item) => item.id),
    ['MEMBER', 'SUPER_ADMIN', 'SUSPENDED'],
  )
  assert.equal(role('google-workspace', 'SUSPENDED').privileged, false)
  assert.deepEqual(
    defaultAdapterRegistry.require('mailgun').roles.map((item) => item.id),
    ['basic', 'admin'],
  )
  assert.deepEqual(
    defaultAdapterRegistry.require('tally').roles.map((item) => [item.id, item.disabled === true]),
    [
      ['member', false],
      ['owner', true],
    ],
  )
  assert.match(role('tally', 'owner').note, /not owned by the club/)
  assert.equal(role('github', 'admin').label, 'admin / owner (removal is manual)')
  assert.deepEqual(
    defaultAdapterRegistry.require('ghost').roles.map((item) => item.id),
    ['contributor', 'author', 'editor', 'admin'],
  )
  assert.deepEqual(
    defaultAdapterRegistry.require('plausible').roles.map((item) => item.id),
    ['viewer', 'editor', 'admin'],
  )
})
