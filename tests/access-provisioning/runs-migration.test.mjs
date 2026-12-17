// Runs the real migration in an in-memory Postgres. Never connects to a server.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test, { after, before } from 'node:test'

import { PGlite } from '@electric-sql/pglite'

const migration = readFileSync('supabase/migrations/2026-12-16_07_access_provisioning_runs.sql', 'utf8')

const STUBS = `
  create role authenticated; create role anon; create role service_role bypassrls;
  create schema auth;
  create function auth.jwt() returns jsonb language sql stable as $$
    select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb
  $$;
  grant usage on schema auth to authenticated, anon, service_role;
  grant usage on schema public to authenticated, anon, service_role;
`
// Stands in for the real check, which reads members_main.
const MANAGER_CHECK = `
  create function public.can_manage_access_provisioning() returns boolean
    language sql stable security definer as $$
      select coalesce((auth.jwt() ->> 'manager')::boolean, false)
    $$;
  grant execute on function public.can_manage_access_provisioning() to authenticated, service_role;
`

let db

before(async () => {
  db = await PGlite.create()
  await db.exec(STUBS + MANAGER_CHECK)
  await db.exec(migration)
  await db.exec(migration) // The file must stay safe to apply again.
})

after(() => db?.close())

const as = (role, claims, sql, params = []) =>
  db.transaction(async (tx) => {
    await tx.query(`select set_config('request.jwt.claims', $1, true)`, [claims ? JSON.stringify(claims) : ''])
    await tx.exec(`set local role ${role}`)
    return tx.query(sql, params)
  })

const denied = (promise) => assert.rejects(promise, (error) => error.code === '42501')
const violates = (promise) => assert.rejects(promise, (error) => error.code === '23514' || error.code === '23505')

const insertRun = (role = 'service_role') =>
  as(
    role,
    null,
    `insert into public.access_provisioning_runs (trigger, started_by, platform_ids) values ('manual', 145, '{google-workspace}') returning id`,
  )

const insertAction = (runId, overrides = {}, role = 'service_role') => {
  const row = {
    member_id: 145,
    platform_id: 'google-workspace',
    action: 'grant',
    role: 'MEMBER',
    identifier: `member-${Math.random().toString(36).slice(2)}@example.invalid`,
    classification: 'approval',
    classification_reasons: '{privileged_role}',
    status: 'pending_approval',
    ...overrides,
  }
  const columns = Object.keys(row)
  return as(
    role,
    null,
    `insert into public.access_provisioning_actions (run_id, ${columns.join(', ')}) values ($1, ${columns.map((_, i) => `$${i + 2}`).join(', ')}) returning id`,
    [runId, ...Object.values(row)],
  )
}

test('creates only the two tables, their indexes and two read policies', async () => {
  const { rows: tables } = await db.query(
    `select tablename, rowsecurity from pg_tables where schemaname = 'public' order by 1`,
  )
  assert.deepEqual(tables, [
    { tablename: 'access_provisioning_actions', rowsecurity: true },
    { tablename: 'access_provisioning_runs', rowsecurity: true },
  ])
  const { rows: policies } = await db.query(
    `select tablename, policyname, cmd, roles::text from pg_policies order by 1`,
  )
  assert.deepEqual(policies, [
    {
      tablename: 'access_provisioning_actions',
      policyname: 'provisioning managers read actions',
      cmd: 'SELECT',
      roles: '{authenticated}',
    },
    {
      tablename: 'access_provisioning_runs',
      policyname: 'provisioning managers read runs',
      cmd: 'SELECT',
      roles: '{authenticated}',
    },
  ])
  const { rows: indexes } = await db.query(`select indexname from pg_indexes where schemaname = 'public' order by 1`)
  assert.deepEqual(
    indexes.map((r) => r.indexname),
    [
      'access_provisioning_actions_one_open_idx',
      'access_provisioning_actions_pkey',
      'access_provisioning_actions_platform_member_idx',
      'access_provisioning_actions_run_idx',
      'access_provisioning_actions_status_idx',
      'access_provisioning_runs_created_idx',
      'access_provisioning_runs_pkey',
      'access_provisioning_runs_status_idx',
    ],
  )
  const { rows: functions } = await db.query(
    `select proname from pg_proc where pronamespace = 'public'::regnamespace order by 1`,
  )
  assert.deepEqual(
    functions.map((r) => r.proname),
    ['can_manage_access_provisioning'],
    'no function is created or replaced',
  )
})

test('only Platform Access managers can read; members and anon cannot', async () => {
  const {
    rows: [run],
  } = await insertRun()
  await insertAction(run.id)
  const manager = await as(
    'authenticated',
    { manager: true },
    `select count(*)::int as n from public.access_provisioning_actions where run_id = $1`,
    [run.id],
  )
  assert.equal(manager.rows[0].n, 1)
  const member = await as(
    'authenticated',
    { manager: false },
    `select count(*)::int as n from public.access_provisioning_actions`,
  )
  assert.equal(member.rows[0].n, 0)
  const memberRuns = await as('authenticated', {}, `select count(*)::int as n from public.access_provisioning_runs`)
  assert.equal(memberRuns.rows[0].n, 0)
  await denied(as('anon', null, `select * from public.access_provisioning_runs`))
  await denied(as('anon', null, `select * from public.access_provisioning_actions`))
})

test('no client can write, not even a manager', async () => {
  const {
    rows: [run],
  } = await insertRun()
  const {
    rows: [action],
  } = await insertAction(run.id)
  for (const claims of [{ manager: true }, { manager: false }]) {
    await denied(insertRun('authenticated'))
    await denied(insertAction(run.id, {}, 'authenticated'))
    await denied(
      as('authenticated', claims, `update public.access_provisioning_actions set status = 'approved' where id = $1`, [
        action.id,
      ]),
    )
    await denied(
      as('authenticated', claims, `delete from public.access_provisioning_actions where id = $1`, [action.id]),
    )
    await denied(as('authenticated', claims, `delete from public.access_provisioning_runs where id = $1`, [run.id]))
  }
})

test('the server writes with the service role but can never delete', async () => {
  const {
    rows: [run],
  } = await insertRun()
  const {
    rows: [action],
  } = await insertAction(run.id)
  const updated = await as(
    'service_role',
    null,
    `update public.access_provisioning_actions set status = 'approved', decided_by = 7, decided_at = now() where id = $1 returning status`,
    [action.id],
  )
  assert.equal(updated.rows[0].status, 'approved')
  await denied(as('service_role', null, `delete from public.access_provisioning_actions where id = $1`, [action.id]))
  await denied(as('service_role', null, `delete from public.access_provisioning_runs where id = $1`, [run.id]))
})

test('rejects unknown values and anything that looks like an API response', async () => {
  const {
    rows: [run],
  } = await insertRun()
  await violates(insertAction(run.id, { status: 'done_maybe' }))
  await violates(insertAction(run.id, { classification: 'later' }))
  await violates(insertAction(run.id, { action: 'delete' }))
  await violates(insertAction(run.id, { platform_id: 'Google Workspace' }))
  await violates(insertAction(run.id, { error_code: '{"error":{"message":"Forbidden"}}' }))
  await violates(insertAction(run.id, { error_code: 'HTTP 403 Forbidden' }))
  await violates(insertAction(run.id, { classification_reasons: '{"Bad Reason"}' }))
  await violates(insertAction(run.id, { identifier: '  ' }))
  await violates(insertAction(run.id, { reason: 'x'.repeat(501) }))
  await violates(
    as(
      'service_role',
      null,
      `insert into public.access_provisioning_runs (trigger, platform_ids) values ('cron', '{github}')`,
    ),
  )
  await violates(
    as(
      'service_role',
      null,
      `insert into public.access_provisioning_runs (trigger, platform_ids) values ('manual', '{}')`,
    ),
  )
  await violates(
    as(
      'service_role',
      null,
      `insert into public.access_provisioning_runs (trigger, platform_ids) values ('manual', '{"Not a platform"}')`,
    ),
  )
  await violates(
    as('service_role', null, `update public.access_provisioning_runs set status = 'cancelled' where id = $1`, [run.id]),
  )
  await violates(
    as('service_role', null, `update public.access_provisioning_runs set status = 'finished' where id = $1`, [run.id]),
  )
  const ok = await insertAction(run.id, {
    status: 'failed',
    classification: 'auto',
    classification_reasons: '{}',
    error_code: 'timeout',
  })
  assert.equal(ok.rows.length, 1)
})

test('the same change cannot be queued twice while an earlier one is unfinished', async () => {
  const {
    rows: [first],
  } = await insertRun()
  const {
    rows: [second],
  } = await insertRun()
  const item = { identifier: 'Same.Person@example.invalid', action: 'revoke', status: 'pending_approval' }
  const {
    rows: [pending],
  } = await insertAction(first.id, item)
  await violates(insertAction(second.id, { ...item, identifier: 'same.person@example.invalid', status: 'approved' }))
  await as('service_role', null, `update public.access_provisioning_actions set status = 'cancelled' where id = $1`, [
    pending.id,
  ])
  const again = await insertAction(second.id, item)
  assert.equal(again.rows.length, 1)
})

test('refuses to run before the rules migration', async () => {
  const fresh = await PGlite.create()
  try {
    await fresh.exec(STUBS)
    await assert.rejects(fresh.exec(migration), /access_provisioning_rules\.sql first/)
    await fresh.exec('rollback') // The script stops inside its own transaction.
    const { rows } = await fresh.query(`select count(*)::int as n from pg_tables where schemaname = 'public'`)
    assert.equal(rows[0].n, 0)
  } finally {
    await fresh.close()
  }
})
