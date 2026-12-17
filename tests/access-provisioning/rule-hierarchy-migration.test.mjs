// Runs the rules and rule-hierarchy migrations in an in-memory Postgres. Never connects to a server.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test, { after, before } from 'node:test'

import { PGlite } from '@electric-sql/pglite'

const rulesMigration = readFileSync('supabase/migrations/2026-12-16_03_access_provisioning_rules.sql', 'utf8')
const hierarchyMigration = readFileSync(
  'supabase/migrations/2026-12-16_08_access_provisioning_rule_hierarchy.sql',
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
    (2, 'Ada', 'ada@tum-blockchain.com', 'Advisor', 'Member', 'Marketing'),
    (3, 'Bo', 'bo@tum-blockchain.com', 'Alumni', 'Member', 'Marketing');
`
const MANAGER = { sub: '00000000-0000-0000-0000-000000000001', email: 'head@tum-blockchain.com' }

let db

before(async () => {
  db = await PGlite.create()
  await db.exec(STUBS)
  await db.exec(rulesMigration)
  // The state production was in: Tally gives advisors access, Google adds them to department groups.
  await db.exec(`
    update public.access_provisioning_rules set target_role = 'member', metadata = '{"allowAdvisors":true}'
      where platform_id = 'tally' and subject_type = 'default';
  `)
  await db.exec(hierarchyMigration)
  await db.exec(hierarchyMigration) // The file must stay safe to apply again.
})

after(() => db?.close())

const rows = async (sql, params = []) => (await db.query(sql, params)).rows

const asManager = (sql, params = []) =>
  db.transaction(async (tx) => {
    await tx.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify(MANAGER)])
    await tx.exec('set local role authenticated')
    return tx.query(sql, params)
  })

test('a default rule that included advisors becomes an Advisor status rule', async () => {
  const [rule] = await rows(`select target_role, metadata from public.access_provisioning_rules
    where platform_id = 'tally' and subject_type = 'status' and subject_value = 'Advisor'`)
  assert.deepEqual(rule, { target_role: 'member', metadata: {} })
})

test('advisors in a department that included them get a member rule with its role and lists', async () => {
  const [rule] = await rows(`select target_role, metadata from public.access_provisioning_rules
    where platform_id = 'google-workspace' and subject_type = 'member' and subject_value = '2'`)
  assert.equal(rule.target_role, 'MEMBER')
  assert.deepEqual(rule.metadata, { groups: ['marketing@tum-blockchain.com'] })
  const alumni = await rows(
    `select 1 from public.access_provisioning_rules where subject_type = 'member' and subject_value = '3'`,
  )
  assert.equal(alumni.length, 0)
})

test('no rule keeps the advisors flag, and every change is audited', async () => {
  const flagged = await rows(`select 1 from public.access_provisioning_rules where metadata ? 'allowAdvisors'`)
  assert.equal(flagged.length, 0)
  const [{ count }] = await rows(`select count(*)::int as count from public.access_provisioning_rule_audit
    where action = 'updated' and before_state -> 'metadata' ? 'allowAdvisors'`)
  assert.ok(count >= 9)
})

test('Tally rules give only member', async () => {
  const roles = await rows(`select distinct target_role from public.access_provisioning_rules
    where platform_id = 'tally' and target_role is not null`)
  assert.deepEqual(
    roles.map((row) => row.target_role),
    ['member'],
  )
})

test('Mailgun rules give only basic or admin', async () => {
  const roles = await rows(`select distinct target_role from public.access_provisioning_rules
    where platform_id = 'mailgun' and target_role is not null order by 1`)
  assert.deepEqual(
    roles.map((row) => row.target_role),
    ['admin', 'basic'],
  )
})

test('the rule function accepts status and member rules and rejects unknown ones', async () => {
  const saved = await asManager(`select subject_type, version from public.upsert_access_provisioning_rule(
    'github', 'status', 'Alumni', null, '{"noAccess":true}'::jsonb, true)`)
  assert.equal(saved.rows[0].subject_type, 'status')
  await asManager(
    `select * from public.upsert_access_provisioning_rule('github', 'member', '3', 'member', '{}'::jsonb, true)`,
  )
  await assert.rejects(
    asManager(
      `select * from public.upsert_access_provisioning_rule('github', 'status', 'Active', 'member', '{}'::jsonb, true)`,
    ),
    (error) => error.code === '22023',
  )
  await assert.rejects(
    asManager(
      `select * from public.upsert_access_provisioning_rule('github', 'member', '999', 'member', '{}'::jsonb, true)`,
    ),
    (error) => error.code === '22023',
  )
})

test('the offered Google groups are seeded and only the server writes resources', async () => {
  const groups = await rows(
    `select resource_key from public.access_provisioning_resources where platform_id = 'google-workspace'`,
  )
  assert.equal(groups.length, 20)
  await assert.rejects(
    asManager(
      `insert into public.access_provisioning_resources (platform_id, kind, resource_key) values ('github', 'team', 'x')`,
    ),
    (error) => error.code === '42501',
  )
})
