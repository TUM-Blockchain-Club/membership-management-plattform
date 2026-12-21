// Runs the advisor grant migration in an in-memory Postgres. Never connects to a server.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import test, { after, before } from 'node:test'
import { PGlite } from '@electric-sql/pglite'

const NEW_CHECK = `coalesce(target."Status",'') not in ('Active','Advisor')`
const OLD_CHECK = `target."Status" is distinct from 'Active'`
const advisors = readFileSync('supabase/admin_access_advisors.sql', 'utf8')
const adminAccess = readFileSync('supabase/admin_access.sql', 'utf8')
const setAccess = readFileSync('supabase/yearbook.sql', 'utf8')
  .match(/create or replace function public\.set_admin_access[\s\S]*?end \$\$;/)[0]
// What production runs before the migration: the old check plus a scope this branch does not define.
const installed = setAccess.replace(NEW_CHECK, OLD_CHECK).replace(`'newsletter','yearbook'`, `'newsletter','yearbook','recruiting'`)

let db
before(async () => {
  db = await PGlite.create()
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls; create schema auth;
    create function auth.jwt() returns jsonb language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb $$;
    create function auth.uid() returns uuid language sql stable as $$ select (auth.jwt()->>'sub')::uuid $$;
    grant usage on schema auth to authenticated,service_role;
    create table public.members_main(id bigint primary key,"TBC Email" text,"Role" text,"Status" text);
    insert into public.members_main values
      (1,'m1@example.invalid','Board Member','Active'),(2,'m2@example.invalid','Core Member','Active'),
      (3,'m3@example.invalid','Core Member','Advisor'),(4,'m4@example.invalid','Core Member','Alumni'),
      (5,'m5@example.invalid','Core Member',null),(6,'m6@example.invalid','Core Member','Passive');
    create function public.current_member_id() returns bigint language sql stable security definer set search_path='' as $$ select id from public.members_main where "TBC Email"=auth.jwt()->>'email' $$;
    create function public.check_email_has_special_access(check_email text) returns boolean language sql stable as $$ select false $$;`)
  await db.exec(adminAccess)
  await db.exec(`alter table public.admin_assignments drop constraint admin_assignments_scope_check;
    alter table public.admin_access_audit drop constraint admin_access_audit_scope_check;`)
  await db.exec(installed)
})
after(() => db?.close())

const change = (actor, target, enabled, scope = 'newsletter') => db.transaction(async tx => {
  await tx.query(`select set_config('request.jwt.claims',$1,true)`, [JSON.stringify({ email: `m${actor}@example.invalid`, sub: `00000000-0000-4000-8000-00000000000${actor}` })])
  await tx.exec('set local role authenticated')
  return (await tx.query('select public.set_admin_access($1,$2,$3) as result', [target, scope, enabled])).rows[0].result.changed
})

test('the migration lets advisors receive grants and keeps every other rule', async () => {
  assert.match(installed, /is distinct from 'Active'/)
  assert.match(installed, /'recruiting'/)
  await assert.rejects(change(1, 3, true), /Only active members/)
  await db.exec(advisors)
  await db.exec(advisors) // Safe to apply again.
  assert.equal(await change(1, 2, true), true)
  assert.equal(await change(1, 3, true), true)
  assert.equal(await change(1, 3, true, 'recruiting'), true)
  for (const id of [4, 5, 6]) await assert.rejects(change(1, id, true), /active members and advisors/)
  for (const actor of [2, 3]) await assert.rejects(change(actor, 2, true), /Only board members/)
  assert.equal(await change(1, 3, false), true)
  const audit = await db.query('select action from public.admin_access_audit where member_id=3 order by id')
  assert.deepEqual(audit.rows.map(row => row.action), ['granted', 'granted', 'revoked'])
  const acl = await db.query(`select has_function_privilege('anon','public.set_admin_access(bigint,text,boolean)','execute') as anon,
    has_function_privilege('service_role','public.set_admin_access(bigint,text,boolean)','execute') as service`)
  assert.deepEqual(acl.rows[0], { anon: false, service: false })
})

test('the migration stops when it does not recognise the installed check', async () => {
  await db.exec(setAccess.replace(NEW_CHECK, 'false'))
  await assert.rejects(db.exec(advisors), /Unexpected status check/)
})

test('every setup file and the UI use the same rule', () => {
  for (const file of ['admin_access', 'event_grants', 'yearbook']) {
    assert.ok(readFileSync(`supabase/${file}.sql`, 'utf8').includes(NEW_CHECK), file)
  }
  const script = `import { canReceiveAdminAccess as can } from './lib/adminAccess.ts'
    console.log(JSON.stringify(['Active','Advisor','Alumni','Honorary','Passive','Left','Kicked out',null].filter(can)))`
  const out = execFileSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8' })
  assert.deepEqual(JSON.parse(out), ['Active', 'Advisor'])
})
