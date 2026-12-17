// Runs the Access Management permission migration in an in-memory Postgres. Never connects to a server.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test, { after, before } from 'node:test'

import { PGlite } from '@electric-sql/pglite'

const rulesMigration = readFileSync('supabase/migrations/2026-12-16_03_access_provisioning_rules.sql', 'utf8')
const hierarchyMigration = readFileSync(
  'supabase/migrations/2026-12-16_08_access_provisioning_rule_hierarchy.sql',
  'utf8',
)
const permissionMigration = readFileSync('supabase/migrations/2026-12-16_09_access_management_permission.sql', 'utf8')
const removeItDevMigration = readFileSync(
  'supabase/migrations/2026-12-16_10_access_provisioning_remove_it_dev.sql',
  'utf8',
)
const pitchMigration = readFileSync(
  'supabase/migrations/2026-12-16_11_access_provisioning_pitch_follows_google.sql',
  'utf8',
)

const STUBS = `
  create role authenticated; create role anon; create role service_role bypassrls;
  create schema auth;
  create function auth.jwt() returns jsonb language sql stable as $$
    select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb
  $$;
  create function auth.uid() returns uuid language sql stable as $$
    select nullif(auth.jwt() ->> 'sub', '')::uuid
  $$;
  grant usage on schema auth to authenticated, anon, service_role;
  grant usage on schema public to authenticated, anon, service_role;
  create table public.members_main (
    id bigint primary key, "Name" text, "TBC Email" text, "Status" text, "Role" text, "Department" text
  );
  create function public.current_member_id() returns bigint language sql stable as $$ select null::bigint $$;
  insert into public.members_main values
    (1, 'Head', 'head@tum-blockchain.com', 'Active', 'Board Member', 'IT & Development'),
    (2, 'Pres', 'pres@tum-blockchain.com', 'Active', 'Board Member', 'President'),
    (3, 'Vice', 'vice@tum-blockchain.com', 'Active', 'Board Member', 'Vice President'),
    (4, 'Mia', 'mia@tum-blockchain.com', 'Active', 'Board Member', 'Marketing'),
    (5, 'Al', 'al@tum-blockchain.com', 'Alumni', 'Member', 'IT & Development');
`
const claims = (id, email) => ({ sub: `00000000-0000-0000-0000-00000000000${id}`, email })
const HEAD = claims(1, 'head@tum-blockchain.com')
const MIA = claims(4, 'mia@tum-blockchain.com')

let db

before(async () => {
  db = await PGlite.create()
  await db.exec(STUBS)
  await db.exec(rulesMigration)
  await db.exec(hierarchyMigration)
  await db.exec(permissionMigration)
  await db.exec(permissionMigration) // The file must stay safe to apply again.
})

after(() => db?.close())

const rows = async (sql, params = []) => (await db.query(sql, params)).rows

const as = (who, sql, params = []) =>
  db.transaction(async (tx) => {
    await tx.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify(who)])
    await tx.exec('set local role authenticated')
    return tx.query(sql, params)
  })

const canManage = async (who) => (await as(who, 'select public.can_manage_access_provisioning() as ok')).rows[0].ok

const upsert = (who, subjectType, subjectValue, role, metadata = {}) =>
  as(who, 'select * from public.upsert_access_provisioning_rule($1, $2, $3, $4, $5::jsonb, true)', [
    'access-management',
    subjectType,
    subjectValue,
    role,
    JSON.stringify(metadata),
  ])

test('the three seats get Access Management by default, nobody else does', async () => {
  const seeded = await rows(`select subject_value, target_role from public.access_provisioning_rules
    where platform_id = 'access-management' order by subject_value`)
  assert.deepEqual(
    seeded.map((rule) => `${rule.subject_value}:${rule.target_role}`),
    ['head_of_it:manager', 'president:manager', 'vice_president:manager'],
  )
  assert.equal(await canManage(HEAD), true)
  assert.equal(await canManage(MIA), false)
  const [{ count }] = await rows('select public.access_management_manager_count() as count')
  assert.equal(count, 3)
})

test('a member rule gives the page to someone else and can take it from a seat holder', async () => {
  await upsert(HEAD, 'member', '4', 'manager')
  assert.equal(await canManage(MIA), true)
  await upsert(HEAD, 'member', '3', null, { noAccess: true })
  const [{ allowed }] = await rows('select public.access_management_allows(3) as allowed')
  assert.equal(allowed, false)
})

test('rules may only name the three seats or one member, with the manager role', async () => {
  await assert.rejects(upsert(HEAD, 'department', 'Marketing', 'manager'), /seat, or a single member/)
  await assert.rejects(upsert(HEAD, 'governance_role', 'board_member', 'manager'), /seat, or a single member/)
  await assert.rejects(upsert(HEAD, 'member', '4', 'admin'), /only the manager role/)
})

test('nobody can remove the last people who can open the page', async () => {
  // Leaves Head of IT and Mia; then try to remove both in one transaction.
  await upsert(HEAD, 'governance_role', 'president', null, { noAccess: true })
  await assert.rejects(
    db.transaction(async (tx) => {
      await tx.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify(HEAD)])
      await tx.exec('set local role authenticated')
      // Mia first: once Head of IT has lost it, they could not change rules at all.
      await tx.query(
        `select public.upsert_access_provisioning_rule('access-management', 'member', '4', null, '{"noAccess":true}', true)`,
      )
      await tx.query(
        `select public.upsert_access_provisioning_rule('access-management', 'governance_role', 'head_of_it', null, '{"noAccess":true}', true)`,
      )
    }),
    /Nobody would be able to open Access Management/,
  )
  assert.equal(await canManage(HEAD), true)
  assert.equal(await canManage(MIA), true)
})

test('a member change that leaves nobody with access is refused too', async () => {
  await upsert(HEAD, 'member', '4', null, { noAccess: true }) // Only Head of IT is left.
  await assert.rejects(
    db.exec(`update public.members_main set "Status" = 'Alumni' where id = 1`),
    /Nobody would be able to open Access Management/,
  )
  // Handing over in one transaction works: the new holder is in before the old one leaves.
  await db.exec(`begin;
    update public.members_main set "Department" = 'IT & Development' where id = 5;
    update public.members_main set "Status" = 'Active', "Role" = 'Board Member' where id = 5;
    update public.members_main set "Status" = 'Alumni' where id = 1;
  commit;`)
  const [{ allowed }] = await rows('select public.access_management_allows(5) as allowed')
  assert.equal(allowed, true)
})

test('the IT&Dev department rule is deleted and audited, and IT&Dev is no IT seat', async () => {
  // The first seed created it; production still had it.
  await db.exec(`insert into public.access_provisioning_rules (platform_id, subject_type, subject_value, target_role, metadata)
    values ('google-workspace', 'department', 'IT&Dev', 'MEMBER', '{}')`)
  await db.exec(removeItDevMigration)
  await db.exec(removeItDevMigration)
  const left = await rows(
    `select 1 from public.access_provisioning_rules where lower(subject_value) in ('it&dev', 'it & dev')`,
  )
  assert.equal(left.length, 0)
  const [audit] = await rows(
    `select before_state ->> 'subject_value' as subject from public.access_provisioning_rule_audit where action = 'deleted'`,
  )
  assert.equal(audit.subject, 'IT&Dev')
  const [{ seat, old }] = await rows(`select public.access_management_seat('Board Member', 'IT & Development') as seat,
    public.access_management_seat('Board Member', 'IT&Dev') as old`)
  assert.equal(seat, 'head_of_it')
  assert.equal(old, null)
})

test('stored Pitch rules are deleted and audited, and new ones are refused', async () => {
  await db.exec(`insert into public.access_provisioning_rules (platform_id, subject_type, subject_value, target_role, metadata)
    values ('pitch', 'default', '*', 'member', '{}'), ('pitch', 'governance_role', 'president', 'admin', '{}')`)
  await db.exec(pitchMigration)
  await db.exec(pitchMigration)
  assert.equal((await rows(`select 1 from public.access_provisioning_rules where platform_id = 'pitch'`)).length, 0)
  assert.equal(
    (
      await rows(
        `select 1 from public.access_provisioning_rule_audit where platform_id = 'pitch' and action = 'deleted'`,
      )
    ).length,
    2,
  )
  // An earlier test handed the Head of IT seat to member 5.
  await assert.rejects(
    as(
      claims(5, 'al@tum-blockchain.com'),
      `select public.upsert_access_provisioning_rule('pitch', 'default', '*', 'admin', '{}', true)`,
    ),
    /Pitch follows Google Workspace/,
  )
})
