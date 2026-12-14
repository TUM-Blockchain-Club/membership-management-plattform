// Isolated PostgreSQL test for supabase/recruiting.sql. Starts a throwaway cluster in a unique temp
// dir that listens on a Unix socket only (no TCP), stubs the Supabase roles/auth/storage pieces,
// applies admin_access.sql and recruiting.sql (twice), and checks every RPC. No network, no real data.
//
//   pnpm test:recruiting:db           (PG_BIN defaults to PostgreSQL 17, else 16)
import assert from 'node:assert/strict'
import { execFile, execFileSync } from 'node:child_process'
import { chownSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { load } from './helpers/load-ts-module.mjs'
import { buildRecruitingFixture, fixtureToSql } from './fixtures/recruiting.mjs'
import { editFormV2, NEW_DETAIL_ID, NEW_EVENT_ID, NEW_SOURCE_ID } from './fixtures/recruiting-form-edit.mjs'

const bin = process.env.PG_BIN || ['/usr/lib/postgresql/17/bin', '/usr/lib/postgresql/16/bin'].find((dir) => existsSync(join(dir, 'initdb')))
if (!bin) throw new Error('PostgreSQL binaries not found; set PG_BIN')
const pipeline = load('lib/recruiting/pipeline.ts')
const rubric = load('lib/recruiting/rubric.ts')

const dir = mkdtempSync(join(tmpdir(), 'recruiting-db-'))
const asRoot = process.getuid?.() === 0
// initdb refuses to run as root; use the postgres OS user then.
const server = (command, args) => asRoot
  ? execFileSync('runuser', ['-u', 'postgres', '--', join(bin, command), ...args], { stdio: 'ignore' })
  : execFileSync(join(bin, command), args, { stdio: 'ignore' })
const psqlArgs = ['-h', dir, '-p', '5432', '-U', 'postgres', '-d', 'postgres', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1']
const sql = (query) => execFileSync(join(bin, 'psql'), psqlArgs, { input: query, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim()
const sqlAsync = (query) => promisify(execFile)(join(bin, 'psql'), [...psqlArgs, '-c', query], { encoding: 'utf8' }).then((r) => r.stdout.trim())
const q = (value) => (value === null || value === undefined ? 'null' : `'${String(value).replace(/'/g, "''")}'`)
const j = (value) => `${q(JSON.stringify(value))}::jsonb`
const as = (role, query) => `set role ${role}; ${query}`
const json = (role, call) => JSON.parse(sql(as(role, `select (${call})::text;`)))
const anon = (call) => json('anon', call)
const svc = (call) => json('service_role', call)
const scalar = (query) => sql(query)

const PRESIDENT = 1, BOARD = 2, DELEGATE = 3, MEMBER = 4, VP = 5, INACTIVE = 6, NO_LINK_BOARD = 7
const OPEN = 'wise-2026-27', OLD = 'sose-2026', NEXT = 'sose-2027'

const stubs = `
create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
grant usage on schema public to anon, authenticated, service_role;
-- Supabase grants new public tables/functions to the API roles by default; the migration must undo that.
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
create schema auth;
create function auth.jwt() returns jsonb language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb $$;
create function auth.uid() returns uuid language sql stable as $$ select nullif(auth.jwt()->>'sub','')::uuid $$;
grant usage on schema auth to anon, authenticated, service_role;
create schema storage;
grant usage on schema storage to anon, authenticated, service_role;
create table storage.buckets(id text primary key, name text not null, public boolean default false, file_size_limit bigint, allowed_mime_types text[]);
create table storage.objects(id uuid primary key default gen_random_uuid(), bucket_id text references storage.buckets(id), name text not null, metadata jsonb, created_at timestamptz default now(), unique (bucket_id, name));
alter table storage.objects enable row level security;
grant select, insert on storage.objects to anon, authenticated;
grant all on storage.objects, storage.buckets to service_role;
insert into storage.buckets(id, name) values ('other', 'other');
create table public.members_main(id bigint primary key, created_at timestamptz not null default now(), "Name" text not null, "TBC Email" text, "Role" text, "Status" text, "Department" text);
create function public.current_member_id() returns bigint language sql stable security definer set search_path='' as $$ select id from public.members_main where lower("TBC Email")=lower(auth.jwt()->>'email') $$;
create function public.check_email_has_special_access(check_email text) returns boolean language sql stable as $$ select false $$;
insert into public.members_main(id, "Name", "TBC Email", "Role", "Status", "Department") values
  (1, 'Pat President', 'member1@example.invalid', 'Board Member', 'Active', 'President'),
  (2, 'Bo Board', 'member2@example.invalid', 'Board Member', 'Active', 'IT & Development'),
  (3, 'Dee Delegate', 'member3@example.invalid', 'Core Member', 'Active', 'Research'),
  (4, 'Nora Normal', 'member4@example.invalid', 'Core Member', 'Active', 'Marketing'),
  (5, 'Vic Vice', 'member5@example.invalid', 'Board Member', 'Active', 'Marketing, Vice President'),
  (6, 'Ina Inactive', 'member6@example.invalid', 'Core Member', 'Left', 'Industry'),
  (7, 'Lin Nolink', 'member7@example.invalid', 'Board Member', 'Active', 'Industry');
`

const ratings = { Marketing: 1, 'Legal & Finance': 2, Industry: 3, 'IT & Development': 4, 'Web3 Talents': 5, 'External Relations': 0, Research: 1 }
let emailCounter = 0
const payload = (overrides = {}) => ({
  full_name: 'Alex Example', email: `applicant${++emailCounter}@example.invalid`, linkedin_url: 'linkedin.com/in/alex',
  in_munich: true, university: 'TUM', subject: 'Informatics', degree: 'Bachelor', semester: '3',
  blockchain_connection: 'Synthetic answer', proud_projects: 'Synthetic answer', stand_out: 'Synthetic answer',
  hackathon_before: false, department_ratings: ratings, hours_per_week: 10, onboarding_available: true, privacy_consent: true,
  ...overrides,
})
let cvCounter = 0
const uploadCv = (size = 1000) => {
  const name = `incoming/cv-${++cvCounter}.pdf`
  sql(`insert into storage.objects(bucket_id, name, metadata) values ('recruiting-cvs', ${q(name)}, ${j({ size, mimetype: 'application/pdf' })});`)
  return name
}
let fingerprintCounter = 0
const submit = (body, cv = uploadCv(), key = null, fingerprint = `fp-${++fingerprintCounter}`) =>
  anon(`public.recruiting_submit_application(${j(body)}, ${q(cv)}, ${q(fingerprint)}, ${key ? `${q(key)}::uuid` : 'null'})`)
const manual = (actor, cycle = OPEN, body = payload(), cv = null) =>
  svc(`public.recruiting_add_manual_application(${actor}, ${q(cycle)}, ${j(body)}, ${q(cv)})`)
const transition = (actor, id, action, body = {}, expected = null) =>
  svc(`public.recruiting_transition(${actor}, ${q(id)}::uuid, ${q(action)}, ${j(body)}, ${expected ? `${q(expected)}::timestamptz` : 'null'})`)
const app = (id) => JSON.parse(scalar(`select (to_jsonb(a))::text from public.recruiting_applications a where id = ${q(id)}::uuid`))
const scheduleBody = { interview_at: '2027-01-10T10:00:00Z' }
const iso = (offsetMs) => new Date(Date.now() + offsetMs).toISOString()
const DAY = 86_400_000

let started = false
try {
  if (asRoot) chownSync(dir, Number(execFileSync('id', ['-u', 'postgres'], { encoding: 'utf8' }).trim()), Number(execFileSync('id', ['-g', 'postgres'], { encoding: 'utf8' }).trim()))
  server('initdb', ['-D', join(dir, 'data'), '-A', 'trust', '--no-locale', '-U', 'postgres'])
  server('pg_ctl', ['-D', join(dir, 'data'), '-l', join(dir, 'log'), '-o', `-F -k ${dir} -p 5432 -h ''`, '-w', 'start'])
  started = true
  sql(stubs)
  sql(readFileSync('supabase/admin_access.sql', 'utf8'))
  const migration = readFileSync('supabase/recruiting.sql', 'utf8')
  sql(migration)
  sql(migration)
  console.log('ok - migration applies twice')

  // --- Admin scope ------------------------------------------------------------------------------
  const claims = (id) => `set role authenticated; set request.jwt.claims = '{"email":"member${id}@example.invalid","sub":"00000000-0000-4000-8000-00000000000${id}"}';`
  assert.equal(JSON.parse(sql(`${claims(1)} select public.set_admin_access(${DELEGATE}, 'recruiting', true)::text;`)).changed, true)
  assert.throws(() => sql(`${claims(3)} select public.set_admin_access(${MEMBER}, 'recruiting', true);`))
  assert.equal(scalar(`select public.check_email_can_manage_recruiting('member3@example.invalid')`), 't')
  assert.equal(scalar(`select public.check_email_can_manage_recruiting('member4@example.invalid')`), 'f')
  console.log('ok - recruiting admin scope can be granted by board members only')

  // --- Capabilities -----------------------------------------------------------------------------
  const can = (id, capability) => scalar(`select public.recruiting_member_can(${id}, '${capability}')`) === 't'
  const expected = {
    [PRESIDENT]: [true, true, true], [BOARD]: [true, true, false], [DELEGATE]: [true, false, false],
    [MEMBER]: [false, false, false], [VP]: [true, true, true], [INACTIVE]: [false, false, false], 999: [false, false, false],
  }
  for (const [id, caps] of Object.entries(expected)) {
    assert.deepEqual(['access', 'edit_templates', 'manage_cycles'].map((cap) => can(id, cap)), caps, `capabilities of ${id}`)
  }
  assert.equal(can(PRESIDENT, 'everything'), false)
  // recruiting.sql alone limits manage_cycles to President/VP; e10 (tested below) widens it to every Board Member.
  console.log('ok - capabilities for normal member, delegate, board, president and VP')

  // --- Privileges -------------------------------------------------------------------------------
  const tables = ['recruiting_settings', 'recruiting_form_versions', 'recruiting_cycles', 'recruiting_applications', 'recruiting_reviews',
    'recruiting_potential_marks', 'recruiting_notes', 'recruiting_messages', 'recruiting_email_templates', 'recruiting_events',
    'recruiting_saved_views', 'recruiting_gmail_sync', 'recruiting_submission_attempts']
  const assertLockedDown = (table) => {
    assert.equal(scalar(`select relrowsecurity from pg_class where oid = 'public.${table}'::regclass`), 't', `${table} RLS`)
    for (const role of ['anon', 'authenticated']) {
      for (const privilege of ['select', 'insert', 'update', 'delete']) {
        assert.equal(scalar(`select has_table_privilege('${role}', 'public.${table}', '${privilege}')`), 'f', `${role} ${privilege} ${table}`)
      }
    }
    assert.equal(scalar(`select has_table_privilege('service_role', 'public.${table}', 'select')`), 't', `service_role ${table}`)
  }
  tables.forEach(assertLockedDown)
  const definer = sql(`select p.proname || ':' || coalesce(array_to_string(p.proconfig, ','), '') from pg_proc p
    where p.pronamespace = 'public'::regnamespace and p.proname like 'recruiting%' and p.prosecdef`).split('\n')
  assert.ok(definer.length > 20)
  for (const row of definer) assert.match(row, /:search_path=""$/, `search_path of ${row}`)
  const anonCallable = sql(`select p.proname from pg_proc p where p.pronamespace = 'public'::regnamespace
    and p.proname like 'recruiting%' and has_function_privilege('anon', p.oid, 'execute') order by 1`).split('\n')
  assert.deepEqual(anonCallable, ['recruiting_submit_application', 'recruiting_withdraw_application', 'recruiting_withdraw_preview'])
  assert.equal(sql(`select count(*) from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname like 'recruiting%'
    and has_function_privilege('authenticated', p.oid, 'execute')`), '0')
  assert.equal(scalar(`select has_function_privilege('service_role', 'public.recruiting_transition(bigint,uuid,text,jsonb,timestamptz)', 'execute')`), 't')
  console.log('ok - tables are server-only, definer functions pin search_path, anon reaches only the website RPCs')

  // --- Cycles, partitions and the public view ----------------------------------------------------
  assert.equal(anon(`public.recruiting_submit_application(${j(payload())}, 'incoming/none.pdf', 'fp-none', null)`).error, 'not_open')
  assert.equal(scalar(`select count(*) from public.recruiting_public_cycle`), '0')
  const createCycle = (actor, id, opens, closes, due, automation = true) => svc(`public.recruiting_create_cycle(${actor}, ${q(id)}, ${q(`Cycle ${id}`)},
    ${q(opens)}::timestamptz, ${q(closes)}::timestamptz, ${q(due)}::timestamptz, ${automation})`)
  for (const actor of [MEMBER, DELEGATE, BOARD]) assert.equal(createCycle(actor, OPEN, iso(-DAY), iso(10 * DAY), iso(20 * DAY)).error, 'forbidden')
  assert.equal(createCycle(PRESIDENT, 'winter-2026', iso(-DAY), iso(10 * DAY), iso(20 * DAY)).error, 'invalid_payload')
  assert.equal(createCycle(PRESIDENT, OPEN, iso(10 * DAY), iso(DAY), iso(20 * DAY)).field, 'dates')
  assert.equal(createCycle(PRESIDENT, OPEN, iso(-DAY), iso(10 * DAY), iso(5 * DAY)).field, 'dates')
  assert.equal(createCycle(PRESIDENT, OPEN, iso(-10 * DAY), iso(10 * DAY), iso(20 * DAY)).ok, true)
  assert.equal(createCycle(VP, NEXT, iso(100 * DAY), iso(130 * DAY), iso(140 * DAY), false).ok, true)
  assert.equal(createCycle(PRESIDENT, 'wise-2027-28', iso(5 * DAY), iso(15 * DAY), iso(20 * DAY)).error, 'overlap')
  assert.equal(createCycle(PRESIDENT, OPEN, iso(200 * DAY), iso(210 * DAY), iso(220 * DAY)).error, 'conflict')
  // A cycle inserted directly (imports, fixtures) gets its partition from the trigger.
  sql(`insert into public.recruiting_cycles(id, name, opens_at, closes_at, screening_due_at, automation_enabled)
    values ('${OLD}', 'Summer semester 2026', now() - interval '200 days', now() - interval '150 days', now() - interval '140 days', true);`)
  for (const cycle of [OPEN, NEXT, OLD]) {
    const partition = `recruiting_applications_${cycle.replace(/-/g, '_')}`
    assert.equal(scalar(`select relispartition from pg_class where oid = 'public.${partition}'::regclass`), 't')
    assertLockedDown(partition)
    assert.throws(() => sql(as('anon', `select count(*) from public.${partition}`)))
    assert.throws(() => sql(as('authenticated', `select count(*) from public.${partition}`)))
  }
  assert.throws(() => sql(as('anon', 'select count(*) from public.recruiting_applications')))
  assert.equal(scalar(`select public.recruiting_cycle_phase('${OPEN}')`), 'open')
  assert.equal(scalar(`select public.recruiting_cycle_phase('${NEXT}')`), 'upcoming')
  assert.equal(scalar(`select public.recruiting_cycle_phase('${OLD}')`), 'closed')
  assert.equal(scalar(`select public.recruiting_cycle_phase(c) from public.recruiting_cycles c where id = '${OPEN}'`), 'open')
  const publicCycle = () => JSON.parse(sql(as('anon', 'select row_to_json(v)::text from public.recruiting_public_cycle v')))
  const visible = publicCycle()
  assert.deepEqual(Object.keys(visible), ['id', 'name', 'opens_at', 'closes_at', 'phase', 'form_version', 'form_definition'])
  assert.equal(visible.id, OPEN)
  assert.equal(visible.phase, 'open')
  assert.deepEqual(visible.form_definition, JSON.parse(readFileSync('lib/recruiting/form-v1.json', 'utf8')))
  assert.throws(() => sql(as('anon', 'select count(*) from public.recruiting_cycles')))
  console.log('ok - cycle creation rules, overlap refusal, locked-down partitions, phases, public view')

  // --- Booking links ----------------------------------------------------------------------------
  const booking = (actor, url) => svc(`public.recruiting_set_booking_url(${actor}, ${q(url)})`)
  assert.equal(booking(MEMBER, 'https://cal.example.invalid/x').error, 'forbidden')
  assert.equal(booking(PRESIDENT, 'http://cal.example.invalid/x').error, 'invalid_payload')
  assert.equal(booking(PRESIDENT, `https://cal.example.invalid/${'x'.repeat(500)}`).error, 'invalid_payload')
  for (const id of [PRESIDENT, BOARD, DELEGATE, VP]) assert.equal(booking(id, `https://cal.example.invalid/m${id}`).ok, true)
  assert.equal(booking(NO_LINK_BOARD, 'https://cal.example.invalid/tmp').ok, true)
  assert.deepEqual(booking(NO_LINK_BOARD, null), { ok: true, booking_url: null })
  console.log('ok - booking links')

  // --- Storage ----------------------------------------------------------------------------------
  assert.equal(scalar(`select public::text || file_size_limit || allowed_mime_types::text from storage.buckets where id = 'recruiting-cvs'`), 'false5242880{application/pdf}')
  sql(as('anon', `insert into storage.objects(bucket_id, name) values ('recruiting-cvs', 'incoming/anon-upload.pdf')`))
  assert.throws(() => sql(as('anon', `insert into storage.objects(bucket_id, name) values ('recruiting-cvs', 'wise-2026-27/x.pdf')`)))
  assert.throws(() => sql(as('anon', `insert into storage.objects(bucket_id, name) values ('recruiting-cvs', 'incoming/x.exe')`)))
  assert.throws(() => sql(as('anon', `insert into storage.objects(bucket_id, name) values ('other', 'incoming/x.pdf')`)))
  console.log('ok - anon may only upload PDFs under recruiting-cvs/incoming/')

  // --- Website submission -----------------------------------------------------------------------
  const happyBody = payload({ email: ' Happy.Applicant@Example.invalid ', github_url: 'github.com/happy', motivation_remote: 'hidden', in_munich: true })
  const key = '11111111-2222-4333-8444-555555555555'
  const cv = uploadCv()
  const happy = submit(happyBody, cv, key)
  assert.equal(happy.ok, true)
  assert.equal(happy.cycle_id, OPEN)
  assert.match(happy.reference, /^TBC-W26-[2-9A-HJ-NP-Z]{5}$/)
  const stored = JSON.parse(scalar(`select (to_jsonb(a))::text from public.recruiting_applications a where reference = ${q(happy.reference)}`))
  assert.equal(stored.email, 'Happy.Applicant@Example.invalid')
  assert.equal(stored.email_normalized, 'happy.applicant@example.invalid')
  assert.equal(stored.linkedin_url, 'https://linkedin.com/in/alex')
  assert.equal(stored.github_url, 'https://github.com/happy')
  assert.equal(stored.motivation_remote, null, 'hidden conditional answers are dropped')
  assert.equal(stored.hours_per_week, 10)
  assert.equal(stored.semester, '3')
  assert.deepEqual(stored.department_ratings, ratings)
  assert.deepEqual(stored.answers, { blockchain_connection: 'Synthetic answer', proud_projects: 'Synthetic answer', stand_out: 'Synthetic answer' })
  assert.equal(stored.cv_path, cv)
  assert.equal(stored.cv_status, 'pending_check')
  assert.equal(stored.source, 'website')
  assert.equal(stored.stage, 'applied')
  assert.equal(stored.outcome, null)
  assert.ok(stored.privacy_consent_at)
  assert.match(stored.withdraw_token_hash, /^[0-9a-f]{64}$/)
  assert.equal(scalar(`select count(*) from public.recruiting_events where application_id = '${stored.id}' and type = 'submitted'`), '1')
  const confirmation = JSON.parse(scalar(`select (to_jsonb(m))::text from public.recruiting_messages m where application_id = '${stored.id}'`))
  assert.equal(confirmation.template_key, 'application_received')
  assert.equal(confirmation.state, 'queued')
  assert.equal(confirmation.to_email, 'Happy.Applicant@Example.invalid')
  assert.deepEqual(Object.keys(confirmation.variables).sort(), ['cycle_name', 'first_name', 'full_name', 'withdraw_link'])
  assert.equal(confirmation.variables.first_name, 'Alex')
  assert.equal(confirmation.variables.cycle_name, `Cycle ${OPEN}`)
  const token = confirmation.variables.withdraw_link.match(/^https:\/\/www\.tum-blockchain\.com\/membership\/withdraw\?token=([0-9a-f]{64})$/)[1]
  assert.equal(scalar(`select public.recruiting_hash_token(${q(token)})`), stored.withdraw_token_hash)

  // Idempotent retry, duplicate email, CV reuse.
  assert.deepEqual(submit(happyBody, cv, key), happy)
  assert.equal(scalar(`select count(*) from public.recruiting_applications where email_normalized = 'happy.applicant@example.invalid'`), '1')
  assert.equal(submit({ ...happyBody, email: 'HAPPY.applicant@example.invalid' }).error, 'duplicate_email')
  assert.equal(submit(payload(), cv).error, 'cv_missing')
  assert.equal(submit(payload(), 'incoming/never-uploaded.pdf').error, 'cv_missing')
  assert.equal(submit(payload(), null).error, 'cv_missing')
  assert.deepEqual(submit(payload(), 'elsewhere/cv.pdf'), { ok: false, error: 'invalid_field', field: 'cv', reason: 'format' })
  assert.deepEqual(submit(payload(), uploadCv(5_242_881)), { ok: false, error: 'invalid_field', field: 'cv', reason: 'too_large' })

  // Field validation mirrors lib/recruiting/validate.ts.
  const invalid = [
    [{ full_name: '  ' }, 'full_name', 'required'],
    [{ full_name: 'x'.repeat(121) }, 'full_name', 'too_long'],
    [{ email: 'not-an-email' }, 'email', 'format'],
    [{ linkedin_url: 'linkedin' }, 'linkedin_url', 'format'],
    [{ linkedin_url: 42 }, 'linkedin_url', 'type'],
    [{ in_munich: 'yes' }, 'in_munich', 'type'],
    [{ in_munich: false }, 'motivation_remote', 'required'],
    [{ university: 'MIT' }, 'university', 'option'],
    [{ university: 'Other' }, 'university_other', 'required'],
    [{ degree: 'Other', degree_other: '' }, 'degree_other', 'required'],
    [{ semester: '99' }, 'semester', 'option'],
    [{ hackathon_before: true }, 'hackathon_experience', 'required'],
    [{ hours_per_week: 0 }, 'hours_per_week', 'range'],
    [{ hours_per_week: 41 }, 'hours_per_week', 'range'],
    [{ hours_per_week: 2.5 }, 'hours_per_week', 'type'],
    [{ hours_per_week: '10' }, 'hours_per_week', 'type'],
    [{ department_ratings: { ...ratings, Research: undefined } }, 'department_ratings', 'required'],
    [{ department_ratings: { ...ratings, Sales: 3 } }, 'department_ratings', 'option'],
    [{ department_ratings: { ...ratings, Research: 6 } }, 'department_ratings', 'range'],
    [{ department_ratings: {} }, 'department_ratings', 'required'],
    [{ privacy_consent: false }, 'privacy_consent', 'consent'],
    [{ privacy_consent: undefined }, 'privacy_consent', 'required'],
    [{ blockchain_connection: 'x'.repeat(3001) }, 'blockchain_connection', 'too_long'],
  ]
  for (const [overrides, field, reason] of invalid) {
    assert.deepEqual(submit(payload(overrides)), { ok: false, error: 'invalid_field', field, reason }, JSON.stringify(overrides).slice(0, 80))
  }
  assert.equal(anon(`public.recruiting_submit_application('[]'::jsonb, 'incoming/x.pdf', 'fp-array', null)`).field, 'payload')
  const conditional = submit(payload({ in_munich: false, motivation_remote: 'Moving to Munich', university: 'Other', university_other: 'Example University',
    hackathon_before: true, hackathon_experience: 'Built a thing', own_initiative: 'Started a club' }))
  assert.equal(conditional.ok, true)
  const conditionalRow = JSON.parse(scalar(`select (to_jsonb(a))::text from public.recruiting_applications a where reference = ${q(conditional.reference)}`))
  assert.equal(conditionalRow.motivation_remote, 'Moving to Munich')
  assert.equal(conditionalRow.university_other, 'Example University')
  assert.equal(conditionalRow.answers.hackathon_experience, 'Built a thing')
  assert.equal(conditionalRow.answers.own_initiative, 'Started a club')

  // Throttle: 5 attempts per fingerprint per 10 minutes, counting failed ones.
  for (let attempt = 0; attempt < 5; attempt++) assert.equal(submit(payload({ full_name: '' }), uploadCv(), null, 'fp-throttle').error, 'invalid_field')
  assert.equal(submit(payload(), uploadCv(), null, 'fp-throttle').error, 'rate_limited')
  assert.equal(submit(payload(), uploadCv(), null, 'fp-other').ok, true)
  sql(`update public.recruiting_submission_attempts set created_at = created_at - interval '11 minutes'`)
  assert.equal(submit(payload(), uploadCv(), null, 'fp-throttle').ok, true)

  // Window: after closes_at → deadline_passed; once screening ended and a cycle is upcoming → not_open.
  sql(`update public.recruiting_cycles set opens_at = now() - interval '10 days', closes_at = now() - interval '1 hour' where id = '${OPEN}'`)
  assert.deepEqual(submit(payload()), { ok: false, error: 'deadline_passed', cycle_id: OPEN })
  assert.equal(publicCycle().id, NEXT)
  assert.equal(publicCycle().phase, 'upcoming')
  sql(`update public.recruiting_cycles set screening_due_at = now() - interval '1 minute', closes_at = now() - interval '2 minutes' where id = '${OPEN}'`)
  assert.deepEqual(submit(payload()), { ok: false, error: 'not_open', cycle_id: NEXT })
  sql(`update public.recruiting_cycles set opens_at = now() - interval '10 days', closes_at = now() + interval '10 days', screening_due_at = now() + interval '20 days' where id = '${OPEN}'`)
  assert.equal(submit(payload()).ok, true)
  console.log('ok - submissions: happy path, idempotency, duplicate email, CV checks, field validation, throttle, window')

  // --- Withdraw ----------------------------------------------------------------------------------
  assert.deepEqual(anon(`public.recruiting_withdraw_preview('nope')`), { ok: false, status: 'invalid', cycle_name: null, first_name: null })
  assert.deepEqual(anon(`public.recruiting_withdraw_preview(${q('0'.repeat(64))})`).status, 'invalid')
  assert.deepEqual(anon(`public.recruiting_withdraw_preview(${q(token)})`), { ok: true, status: 'active', cycle_name: `Cycle ${OPEN}`, first_name: 'Alex' })
  assert.deepEqual(anon(`public.recruiting_withdraw_application(${q(token)})`), { ok: true, status: 'withdrawn' })
  assert.deepEqual(anon(`public.recruiting_withdraw_application(${q(token)})`), { ok: true, status: 'withdrawn' })
  assert.equal(anon(`public.recruiting_withdraw_preview(${q(token)})`).status, 'withdrawn')
  assert.equal(app(stored.id).outcome, 'withdrawn')
  assert.equal(app(stored.id).outcome_by, null)
  assert.equal(scalar(`select count(*) from public.recruiting_messages where application_id = '${stored.id}' and template_key = 'withdrawal_confirmed'`), '1')
  assert.equal(scalar(`select payload->>'by' from public.recruiting_events where application_id = '${stored.id}' and type = 'withdrawn'`), 'applicant')
  assert.deepEqual(anon(`public.recruiting_withdraw_application('nope')`), { ok: false, status: 'invalid' })
  const decided = submit(payload())
  const decidedId = scalar(`select id from public.recruiting_applications where reference = ${q(decided.reference)}`)
  const decidedToken = JSON.parse(scalar(`select variables::text from public.recruiting_messages where application_id = '${decidedId}'`)).withdraw_link.split('token=')[1]
  assert.equal(transition(BOARD, decidedId, 'reject').ok, true)
  assert.deepEqual(anon(`public.recruiting_withdraw_application(${q(decidedToken)})`), { ok: false, status: 'decided' })
  assert.equal(anon(`public.recruiting_withdraw_preview(${q(decidedToken)})`).status, 'decided')
  console.log('ok - withdraw preview and withdraw (active, repeated, decided, invalid)')

  // --- Manual applications ----------------------------------------------------------------------
  assert.equal(manual(MEMBER).error, 'forbidden')
  assert.equal(manual(DELEGATE, 'sose-1999').error, 'not_found')
  const late = manual(DELEGATE, OLD)
  assert.equal(late.ok, true, 'manual adds ignore the cycle dates')
  const lateRow = app(late.application_id)
  assert.equal(lateRow.source, 'manual')
  assert.equal(lateRow.added_by_member_id, DELEGATE)
  assert.equal(lateRow.cv_status, 'missing')
  assert.equal(lateRow.withdraw_token_hash, null)
  assert.equal(scalar(`select count(*) from public.recruiting_messages where application_id = '${late.application_id}'`), '0')
  assert.equal(manual(DELEGATE, OPEN, payload({ email: 'happy.applicant@example.invalid' })).error, 'duplicate_email')
  assert.equal(manual(DELEGATE, OPEN, payload({ hours_per_week: 99 })).reason, 'range')
  const withCv = manual(BOARD, OPEN, payload(), uploadCv())
  assert.equal(app(withCv.application_id).cv_status, 'pending_check')
  console.log('ok - manual applications')

  // --- Transition matrix (every action from every state, checked against lib/recruiting/pipeline.ts)
  const STATES = {
    applied: [], invited: ['invite'], scheduled: ['invite', 'schedule'], interviewed: ['invite', 'schedule', 'mark_interviewed'],
    accepted: ['accept'], rejected: ['reject'], withdrawn: ['withdraw'],
  }
  const bodyFor = (action) => (action === 'schedule' ? scheduleBody : {})
  let checked = 0
  for (const [stateName, path] of Object.entries(STATES)) {
    for (const action of pipeline.RECRUITING_ACTIONS) {
      const { application_id: id } = manual(PRESIDENT)
      for (const step of path) assert.equal(transition(PRESIDENT, id, step, bodyFor(step)).ok, true, `${stateName} via ${step}`)
      const before = app(id)
      const allowed = pipeline.isTransitionAllowed({ stage: before.stage, outcome: before.outcome }, action)
      const result = transition(PRESIDENT, id, action, bodyFor(action), before.updated_at)
      if (allowed) {
        assert.equal(result.ok, true, `${action} from ${stateName}: ${JSON.stringify(result)}`)
        const next = pipeline.applyTransition({ stage: before.stage, outcome: before.outcome }, action)
        assert.equal(result.application.stage, next.stage)
        assert.equal(result.application.outcome, next.outcome)
        assert.equal(result.application.withdraw_token_hash, undefined)
        const definition = pipeline.RECRUITING_ACTION_DEFINITIONS[action]
        assert.equal(result.message_id !== null, definition.template !== null, `${action} message`)
        if (definition.template) {
          assert.equal(scalar(`select template_key from public.recruiting_messages where id = '${result.message_id}'`), definition.template)
        }
        if (definition.setsOwner) assert.equal(result.application.owner_member_id, PRESIDENT)
        assert.equal(scalar(`select count(*) from public.recruiting_events where application_id = '${id}' and actor_member_id = ${PRESIDENT}
          and type in ('invited','scheduled','rescheduled','interviewed','accepted','rejected','withdrawn','reopened')`), String(path.length + 1))
      } else {
        assert.deepEqual(result, { ok: false, error: 'invalid_transition' }, `${action} from ${stateName}`)
        assert.equal(app(id).updated_at, before.updated_at)
      }
      checked++
    }
  }
  assert.equal(checked, 49)
  console.log('ok - all 49 action/state combinations match pipeline.ts')

  // --- Transition details ------------------------------------------------------------------------
  const fresh = () => manual(DELEGATE).application_id
  {
    const id = fresh()
    assert.equal(transition(MEMBER, id, 'invite').error, 'forbidden')
    assert.equal(transition(INACTIVE, id, 'invite').error, 'forbidden')
    assert.equal(transition(PRESIDENT, '00000000-0000-4000-8000-000000000000', 'invite').error, 'not_found')
    assert.equal(transition(PRESIDENT, id, 'promote').error, 'invalid_payload')
    assert.equal(transition(NO_LINK_BOARD, id, 'invite').error, 'missing_booking_link')
    assert.equal(transition(NO_LINK_BOARD, id, 'accept').error, 'missing_booking_link')
    // Conflict on a stale expected_updated_at; the current row comes back for the UI.
    const before = app(id)
    const invite = transition(DELEGATE, id, 'invite', {}, before.updated_at)
    assert.equal(invite.ok, true)
    assert.equal(invite.application.owner_member_id, DELEGATE)
    assert.notEqual(invite.application.updated_at, before.updated_at)
    const conflict = transition(BOARD, id, 'schedule', scheduleBody, before.updated_at)
    assert.equal(conflict.error, 'conflict')
    assert.equal(conflict.application.stage, 'invited')
    // Follow-ups start with the invite and stop on the next move.
    assert.ok(Math.abs(Date.parse(invite.application.next_follow_up_at) - Date.now() - 4 * DAY) < 60_000)
    const message = JSON.parse(scalar(`select (to_jsonb(m))::text from public.recruiting_messages m where id = '${invite.message_id}'`))
    assert.deepEqual(message.variables, { first_name: 'Alex', full_name: 'Alex Example', cycle_name: `Cycle ${OPEN}`,
      sender_name: 'Dee Delegate', sender_role: 'Research', booking_link: `https://cal.example.invalid/m${DELEGATE}` })
    assert.equal(message.triggered_by_member_id, DELEGATE)
    assert.equal(transition(BOARD, id, 'schedule', { interview_at: 'tomorrow-ish' }).field, 'interview_at')
    assert.equal(transition(BOARD, id, 'schedule', {}).field, 'interview_at')
    assert.equal(transition(BOARD, id, 'schedule', { ...scheduleBody, co_interviewer_member_ids: [12345] }).field, 'co_interviewer_member_ids')
    assert.equal(transition(BOARD, id, 'schedule', { ...scheduleBody, co_interviewer_member_ids: 'x' }).field, 'co_interviewer_member_ids')
    const scheduled = transition(BOARD, id, 'schedule', { ...scheduleBody, co_interviewer_member_ids: [PRESIDENT, PRESIDENT] }, invite.application.updated_at)
    assert.equal(scheduled.ok, true)
    assert.deepEqual(scheduled.application.co_interviewer_member_ids, [PRESIDENT])
    assert.equal(scheduled.application.next_follow_up_at, null)
    assert.equal(scheduled.application.owner_member_id, DELEGATE)
    const rescheduled = transition(BOARD, id, 'schedule', { interview_at: '2027-01-11T09:30:00+01:00' })
    assert.equal(rescheduled.application.interview_at, '2027-01-11T08:30:00+00:00')
    assert.deepEqual(rescheduled.application.co_interviewer_member_ids, [PRESIDENT], 'kept when not sent')
    assert.equal(scalar(`select count(*) from public.recruiting_events where application_id = '${id}' and type = 'rescheduled'`), '1')
    assert.equal(transition(DELEGATE, id, 'accept', { final_department: 'Sales' }).field, 'final_department')
    const accepted = transition(DELEGATE, id, 'accept', { final_department: 'Research' })
    assert.equal(accepted.application.final_department, 'Research')
    assert.equal(accepted.application.outcome_by, DELEGATE)
    assert.equal(transition(DELEGATE, id, 'reopen').error, 'forbidden')
    assert.equal(transition(BOARD, id, 'reopen').error, 'forbidden')
    const reopened = transition(VP, id, 'reopen')
    assert.equal(reopened.ok, true)
    assert.equal(reopened.application.outcome, null)
    assert.equal(reopened.application.final_department, null)
    assert.equal(reopened.application.stage, 'scheduled')
    const rejected = transition(DELEGATE, id, 'reject', { reason: '  Not in Munich  ' })
    assert.equal(rejected.application.rejection_reason, 'Not in Munich')
    assert.equal(transition(DELEGATE, fresh(), 'reject', { reason: 'x'.repeat(2001) }).field, 'reason')
  }
  // Revoking the scope removes access immediately.
  sql(`${claims(1)} select public.set_admin_access(${DELEGATE}, 'recruiting', false);`)
  assert.equal(transition(DELEGATE, manual(BOARD).application_id, 'invite').error, 'forbidden')
  sql(`${claims(1)} select public.set_admin_access(${DELEGATE}, 'recruiting', true);`)
  // Automation disabled: allowed, but nothing is queued and no follow-ups are planned.
  {
    const { application_id: id } = manual(BOARD, NEXT)
    const invited = transition(BOARD, id, 'invite')
    assert.equal(invited.ok, true)
    assert.equal(invited.message_id, null)
    assert.equal(invited.application.next_follow_up_at, null)
    assert.equal(transition(BOARD, id, 'accept').message_id, null)
    assert.equal(scalar(`select count(*) from public.recruiting_messages where application_id = '${id}'`), '0')
  }
  // Two people acting at once with the same version: exactly one wins.
  {
    const id = fresh()
    const version = app(id).updated_at
    const call = (actor) => sqlAsync(as('service_role', `select public.recruiting_transition(${actor}, '${id}', 'invite', '{}'::jsonb, '${version}'::timestamptz)::text`))
    const results = (await Promise.all([PRESIDENT, BOARD, DELEGATE, VP].map(call))).map((out) => JSON.parse(out))
    assert.equal(results.filter((result) => result.ok).length, 1)
    assert.ok(results.filter((result) => !result.ok).every((result) => result.error === 'conflict' || result.error === 'invalid_transition'))
    assert.equal(scalar(`select count(*) from public.recruiting_messages where application_id = '${id}'`), '1')
  }
  console.log('ok - permissions, booking link, conflicts, concurrency, payload validation, reopen, automation off')

  // --- Reviews, potential marks, notes -----------------------------------------------------------
  {
    const id = fresh()
    const scores = Object.fromEntries(rubric.RUBRIC_KEYS.map((criterion, index) => [criterion, (index % 4) + 1]))
    const review = (actor, state, s = scores, recommendation = 'yes', comment = null) =>
      svc(`public.recruiting_submit_review(${actor}, '${id}', ${q(state)}, ${j(s)}, ${q(recommendation)}, ${q(comment)})`)
    assert.equal(review(MEMBER, 'submitted').error, 'forbidden')
    assert.equal(review(BOARD, 'maybe').field, 'state')
    assert.equal(review(BOARD, 'submitted', { ...scores, motivation: 5 }).field, 'scores')
    assert.equal(review(BOARD, 'submitted', { ...scores, motivation: 2.5 }).field, 'scores')
    assert.equal(review(BOARD, 'submitted', { ...scores, charisma: 2 }).field, 'scores')
    const partial = Object.fromEntries(Object.entries(scores).filter(([criterion]) => criterion !== 'motivation'))
    assert.equal(review(BOARD, 'submitted', partial).field, 'scores')
    assert.equal(review(BOARD, 'submitted', scores, 'maybe').field, 'recommendation')
    assert.equal(review(BOARD, 'submitted', scores, 'yes', 'x'.repeat(2001)).field, 'comment')
    const skipped = review(BOARD, 'skipped', { motivation: 4 }, 'yes')
    assert.deepEqual([skipped.review.state, skipped.review.scores, skipped.review.recommendation], ['skipped', {}, null])
    const submitted = review(BOARD, 'submitted', scores, 'strong_yes', ' Great ')
    assert.deepEqual([submitted.review.state, submitted.review.recommendation, submitted.review.comment], ['submitted', 'strong_yes', 'Great'])
    assert.deepEqual(submitted.review.scores, scores)
    assert.equal(review(DELEGATE, 'submitted').ok, true)
    assert.equal(scalar(`select count(*) from public.recruiting_reviews where application_id = '${id}'`), '2')
    const toggle = (actor) => svc(`public.recruiting_toggle_potential(${actor}, '${id}')`)
    assert.equal(toggle(MEMBER).error, 'forbidden')
    assert.deepEqual(toggle(BOARD), { ok: true, marked: true })
    assert.deepEqual(toggle(DELEGATE), { ok: true, marked: true })
    assert.deepEqual(toggle(BOARD), { ok: true, marked: false })
    assert.equal(scalar(`select string_agg(member_id::text, ',') from public.recruiting_potential_marks where application_id = '${id}'`), String(DELEGATE))
    const note = (actor, body) => svc(`public.recruiting_add_note(${actor}, '${id}', ${q(body)})`)
    assert.equal(note(MEMBER, 'Hi').error, 'forbidden')
    assert.equal(note(BOARD, '   ').field, 'body')
    assert.equal(note(BOARD, ' Met at a meetup ').note.body, 'Met at a meetup')
    assert.equal(svc(`public.recruiting_add_note(${BOARD}, '00000000-0000-4000-8000-000000000000', 'x')`).error, 'not_found')
  }
  console.log('ok - reviews, potential marks, notes')

  // --- Templates ----------------------------------------------------------------------------------
  assert.equal(scalar('select count(*) from public.recruiting_email_templates'), '7')
  const required = { application_received: ['withdraw_link'], interview_invite: ['booking_link'], interview_invite_follow_up: ['booking_link'] }
  for (const [templateKey, variables] of Object.entries(required)) {
    for (const variable of variables) {
      assert.equal(scalar(`select (subject || body_md) ~ '\\{\\{\\s*${variable}\\s*\\}\\}' from public.recruiting_email_templates where key = '${templateKey}'`), 't')
    }
  }
  const updateTemplate = (actor, templateKey, subject, body) => svc(`public.recruiting_update_template(${actor}, ${q(templateKey)}, ${q(subject)}, ${q(body)})`)
  assert.equal(updateTemplate(DELEGATE, 'rejection', 'Hi', 'Body').error, 'forbidden')
  assert.equal(updateTemplate(BOARD, 'unknown', 'Hi', 'Body').error, 'not_found')
  assert.deepEqual(updateTemplate(BOARD, 'interview_invite', 'Hi', 'No link here'), { ok: false, error: 'missing_variable', field: 'booking_link' })
  assert.equal(updateTemplate(BOARD, 'interview_invite', ' ', 'Book: {{ booking_link }}').field, 'subject')
  const saved = updateTemplate(BOARD, 'interview_invite', 'Interview {{first_name}}', 'Book: {{ booking_link }}')
  assert.equal(saved.template.updated_by, BOARD)
  console.log('ok - templates seeded with required variables; board-only editing')

  // --- Outbox -------------------------------------------------------------------------------------
  {
    const claim = (limit, id = null) => JSON.parse(sql(as('service_role', `select coalesce(json_agg(c), '[]')::text from public.recruiting_claim_messages(${limit}, ${id ? `'${id}'` : 'null'}) c`)))
    assert.equal(scalar(`select has_function_privilege('anon', 'public.recruiting_claim_messages(integer,uuid)', 'execute')`), 'f')
    const id = fresh()
    const invite = transition(DELEGATE, id, 'invite')
    const versionAfterInvite = invite.application.updated_at
    const [claimed] = claim(10, invite.message_id)
    assert.equal(claimed.id, invite.message_id)
    assert.equal(claimed.state, 'sending')
    assert.equal(claimed.attempts, 1)
    assert.deepEqual(claim(10, invite.message_id), [], 'a claimed message is not claimed again')
    assert.equal(svc(`public.recruiting_mark_message_sent('00000000-0000-4000-8000-000000000000', 'g', 't', 's', 'h', 'x')`).error, 'not_found')
    const sent = svc(`public.recruiting_mark_message_sent('${invite.message_id}', 'gmail-1', 'thread-1', 'Subject', '<p>Hi</p>', 'Hi', 'recruiting@example.invalid')`)
    assert.equal(sent.ok, true)
    assert.equal(sent.message.state, 'sent')
    assert.equal(sent.message.from_email, 'recruiting@example.invalid')
    assert.equal(svc(`public.recruiting_mark_message_sent('${invite.message_id}', 'gmail-1', 'thread-1', 'S', 'h', 't')`).error, 'invalid_state')
    const afterSend = app(id)
    assert.ok(afterSend.last_outbound_at)
    assert.equal(afterSend.gmail_thread_id, 'thread-1')
    assert.equal(afterSend.updated_at, versionAfterInvite, 'email bookkeeping does not cause conflicts')
    assert.equal(transition(DELEGATE, id, 'schedule', scheduleBody, versionAfterInvite).ok, true)

    // Failures back off exponentially and give up after 8 attempts.
    const failing = transition(DELEGATE, fresh(), 'invite').message_id
    for (let attempt = 1; attempt <= 8; attempt++) {
      sql(`update public.recruiting_messages set next_attempt_at = now() - interval '1 second' where id = '${failing}'`)
      assert.equal(claim(1, failing).length, 1)
      const failed = svc(`public.recruiting_mark_message_failed('${failing}', 'Gmail said no')`)
      assert.equal(failed.attempts, attempt)
      if (attempt < 8) {
        assert.equal(failed.state, 'queued')
        const delay = Date.parse(failed.next_attempt_at) - Date.now()
        assert.ok(Math.abs(delay - 2 ** (attempt - 1) * 60_000) < 30_000, `backoff ${attempt}: ${delay}`)
        assert.deepEqual(claim(1, failing), [], 'not due yet')
      } else {
        assert.equal(failed.state, 'failed')
      }
    }
    assert.equal(scalar(`select last_error from public.recruiting_messages where id = '${failing}'`), 'Gmail said no')
    assert.equal(svc(`public.recruiting_mark_message_failed('${failing}', 'again')`).error, 'invalid_state')

    // SKIP LOCKED: a row locked by another worker is skipped, the rest are claimed.
    sql(`update public.recruiting_messages set state = 'sent' where state in ('queued', 'sending')`)
    const queued = [fresh(), fresh(), fresh()].map((applicationId) => transition(DELEGATE, applicationId, 'invite').message_id)
    const locker = sqlAsync(`begin; select id from public.recruiting_messages where id = '${queued[0]}' for update; select pg_sleep(2); commit;`)
    await new Promise((resolve) => setTimeout(resolve, 700))
    const batch = claim(100)
    assert.deepEqual(batch.map((row) => row.id).sort(), queued.slice(1).sort())
    await locker
    assert.deepEqual(claim(100).map((row) => row.id), [queued[0]])
    // A worker that died mid-send releases the message after 15 minutes.
    sql(`update public.recruiting_messages set claimed_at = now() - interval '16 minutes' where id = '${queued[1]}'`)
    assert.deepEqual(claim(100).map((row) => [row.id, row.attempts]), [[queued[1], 2]])
  }
  console.log('ok - outbox claim, sent, failed with backoff, SKIP LOCKED, stale lease')

  // --- Form version 2 (date-independent onboarding question) --------------------------------------
  {
    const v2 = readFileSync('supabase/recruiting_e0_form_v2.sql', 'utf8')
    sql(v2)
    sql(v2)
    assert.equal(scalar(`select form_version from public.recruiting_cycles where id = '${OPEN}'`), '1')
    assert.equal(createCycle(PRESIDENT, 'sose-2031', iso(1000 * DAY), iso(1010 * DAY), iso(1020 * DAY)).ok, true)
    assert.equal(scalar(`select form_version from public.recruiting_cycles where id = 'sose-2031'`), '2')
    assert.deepEqual(JSON.parse(scalar(`select definition::text from public.recruiting_form_versions where version = 2`)),
      JSON.parse(readFileSync('lib/recruiting/form-v2.json', 'utf8')))
  }
  console.log('ok - form version 2 applies twice and is the default for new cycles only')

  // --- Fixture loads cleanly ----------------------------------------------------------------------
  {
    const fixture = buildRecruitingFixture({ seed: 7, count: 30, cycleId: 'wise-2030-31', opensAt: '2030-10-01T08:00:00Z', closesAt: '2030-11-15T22:59:00Z', screeningDueAt: '2030-11-30T22:59:00Z' })
    assert.deepEqual(buildRecruitingFixture({ seed: 7, count: 30, cycleId: 'wise-2030-31', opensAt: '2030-10-01T08:00:00Z', closesAt: '2030-11-15T22:59:00Z', screeningDueAt: '2030-11-30T22:59:00Z' }), fixture)
    sql(fixtureToSql(fixture))
    sql(fixtureToSql(fixture))
    assert.equal(scalar(`select count(*) from public.recruiting_applications_wise_2030_31`), '30')
    assert.equal(scalar(`select count(distinct stage || coalesce(outcome, '')) > 4 from public.recruiting_applications where cycle_id = 'wise-2030-31'`), 't')
    assert.equal(scalar(`select count(*) from public.recruiting_messages where cycle_id = 'wise-2030-31' and state = 'queued'`), '0')
    assert.equal(scalar(`select count(*) > 0 from public.recruiting_messages where cycle_id = 'wise-2030-31' and direction = 'in'`), 't')
    assert.equal(scalar(`select bool_and(email like '%@example.invalid') from public.recruiting_applications where cycle_id = 'wise-2030-31'`), 't')
    assertLockedDown('recruiting_applications_wise_2030_31')
  }
  console.log('ok - synthetic fixture loads twice into its own partition')

  // --- Go-live adjustments: member-side final department, withdraw links without www -------------
  {
    const golive = readFileSync('supabase/recruiting_e9_golive.sql', 'utf8')
    sql(golive)
    sql(golive)
    assert.equal(scalar(`select value from public.recruiting_settings where key = 'website_base_url'`), 'https://tum-blockchain.com')
    assert.equal(transition(BOARD, manual(BOARD).application_id, 'accept', { final_department: 'External Affairs' }).field, 'final_department')
    const accepted = transition(BOARD, manual(BOARD).application_id, 'accept', { final_department: 'External Relations' })
    assert.equal(accepted.ok, true)
    assert.equal(accepted.application.final_department, 'External Relations')
    assert.equal(transition(BOARD, manual(BOARD).application_id, 'accept', { final_department: 'Research' }).application.final_department, 'Research')
  }
  console.log('ok - go-live migration applies twice; final department uses External Relations')

  // --- e10: every Board Member manages semesters (create, edit dates, reopen) ----------------------
  {
    const e10 = readFileSync('supabase/recruiting_e10_board_manage_cycles.sql', 'utf8')
    assert.equal(can(BOARD, 'manage_cycles'), false, 'President/VP only before e10')
    sql(e10)
    sql(e10)
    const caps = ['access', 'edit_templates', 'manage_cycles']
    const expectedE10 = {
      [PRESIDENT]: [true, true, true], [BOARD]: [true, true, true], [DELEGATE]: [true, false, false],
      [MEMBER]: [false, false, false], [VP]: [true, true, true], [INACTIVE]: [false, false, false],
      [NO_LINK_BOARD]: [true, true, true], 999: [false, false, false],
    }
    for (const [id, expectedCaps] of Object.entries(expectedE10)) {
      assert.deepEqual(caps.map((cap) => can(id, cap)), expectedCaps, `capabilities of ${id} after e10`)
    }
    assert.equal(can(BOARD, 'create_cycles'), false, 'no separate create capability')
    // Creating: any Board Member; not the delegate (recruiting scope), normal or inactive members.
    for (const actor of [MEMBER, DELEGATE, INACTIVE]) {
      assert.equal(createCycle(actor, 'sose-2032', iso(2200 * DAY), iso(2210 * DAY), iso(2220 * DAY)).error, 'forbidden')
    }
    const created = createCycle(BOARD, 'sose-2032', iso(2200 * DAY), iso(2210 * DAY), iso(2220 * DAY))
    assert.equal(created.ok, true, JSON.stringify(created))
    assert.equal(created.cycle.created_by, BOARD)
    assert.equal(scalar(`select relispartition from pg_class where oid = 'public.recruiting_applications_sose_2032'::regclass`), 't')
    assertLockedDown('recruiting_applications_sose_2032')
    // Editing dates: any Board Member; not the delegate or normal members.
    const updateDates = (actor, opensDay) => svc(`public.recruiting_update_cycle_dates(${actor}, 'sose-2032', ${q(iso(opensDay * DAY))}::timestamptz,
      ${q(iso(2210 * DAY))}::timestamptz, ${q(iso(2220 * DAY))}::timestamptz)`)
    for (const actor of [MEMBER, DELEGATE, INACTIVE]) assert.equal(updateDates(actor, 2201).error, 'forbidden')
    assert.equal(updateDates(BOARD, 2201).ok, true)
    assert.equal(updateDates(NO_LINK_BOARD, 2202).ok, true)
    // Reopening outcomes (recruiting_transition from e9): any Board Member; not the delegate.
    const decided = manual(BOARD).application_id
    assert.equal(transition(BOARD, decided, 'reject').ok, true)
    assert.equal(transition(DELEGATE, decided, 'reopen').error, 'forbidden')
    assert.equal(transition(BOARD, decided, 'reopen').ok, true)
    // Same privileges and security settings as before; recruiting_create_cycle is not redefined.
    assert.deepEqual(e10.match(/create or replace function public\.\w+/g), ['create or replace function public.recruiting_member_can'], 'e10 only redefines recruiting_member_can')
    for (const fn of ['recruiting_member_can(bigint,text)', 'recruiting_create_cycle(bigint,text,text,timestamptz,timestamptz,timestamptz,boolean)']) {
      assert.equal(scalar(`select string_agg(r, ',' order by r) from unnest(array['anon','authenticated','service_role']) r where has_function_privilege(r, 'public.${fn}', 'execute')`), 'service_role', fn)
      assert.equal(scalar(`select prosecdef::text || ' ' || array_to_string(proconfig, ',') from pg_proc where oid = 'public.${fn}'::regprocedure`), 'true search_path=""', fn)
    }
  }
  console.log('ok - e10 applies twice; every Board Member creates semesters, edits dates and reopens; the delegate does not')


  // --- Form editor (E11): publish an edited copy while a semester has no applications -------------
  const formEditorMigration = readFileSync('supabase/recruiting_e11_form_editor.sql', 'utf8')
  {
    sql(formEditorMigration)
    sql(formEditorMigration)
    const json = (file) => JSON.parse(readFileSync(file, 'utf8'))
    const formDefinition = load('lib/recruiting/formDefinition.ts', { './form-v1.json': { default: json('lib/recruiting/form-v1.json') }, './form-v2.json': { default: json('lib/recruiting/form-v2.json') } })
    const adapter = load('lib/recruiting/formEditorAdapter.ts', { './formDefinition': formDefinition })
    const schema = load('lib/recruiting/formSchema.ts', { './formDefinition': formDefinition })
    const v2 = formDefinition.RECRUITING_FORM_V2
    const checked = schema.validateFormDefinition(adapter.fromEditorData(editFormV2(adapter.toEditorData(v2), adapter), { version: 2 }), { base: v2 })
    assert.equal(checked.ok, true, JSON.stringify(checked.issues))
    const edited = JSON.parse(JSON.stringify(checked.definition))
    const eventKey = adapter.keyFromEditorId(NEW_EVENT_ID), sourceKey = adapter.keyFromEditorId(NEW_SOURCE_ID), detailKey = adapter.keyFromEditorId(NEW_DETAIL_ID)
    const FUTURE = 'sose-2031'
    const publish = (actor, cycle, base, definition) => svc(`public.recruiting_publish_form_version(${actor}, ${q(cycle)}, ${base}, ${j(definition)})`)
    const sqlCheck = (definition, base = v2) => JSON.parse(scalar(`select coalesce(public.recruiting_check_form_definition(${j(base)}, ${j(definition)}), 'null'::jsonb)::text`))

    // Every shipped version passes the SQL check against itself.
    for (const version of [1, 2]) {
      assert.equal(scalar(`select public.recruiting_check_form_definition(definition, definition) is null from public.recruiting_form_versions where version = ${version}`), 't')
    }
    assert.equal(sqlCheck(edited), null)

    // Rejections: the SQL agrees with validateFormDefinition on each of them.
    const change = (key, patch) => ({ ...edited, fields: edited.fields.map((field) => (field.key === key ? { ...field, ...patch } : field)) })
    const omit = (key, prop) => ({ ...edited, fields: edited.fields.map((field) => { if (field.key !== key) return field; const copy = { ...field }; delete copy[prop]; return copy }) })
    const yesNo = omit(eventKey, 'maxLength')
    yesNo.fields = yesNo.fields.map((field) => (field.key === eventKey ? { ...field, type: 'yes_no' } : field))
    const rejected = [
      [{ ...edited, fields: edited.fields.filter((field) => field.key !== 'github_url') }, 'github_url', 'core_removed'],
      [change('github_url', { required: true }), 'github_url', 'core_locked'],
      [change('hours_per_week', { max: 80 }), 'hours_per_week', 'core_locked'],
      [change('semester', { options: v2.fields.find((field) => field.key === 'semester').options.map((option, index) => (index ? option : { ...option, value: 'first' })) }), 'semester', 'core_locked'],
      [change('motivation_remote', { showIf: { field: 'in_munich', equals: true } }), 'motivation_remote', 'core_locked'],
      [change(eventKey, { maps_to: 'phone' }), eventKey, 'maps_to'],
      [yesNo, eventKey, 'type'],
      [omit(eventKey, 'maxLength'), eventKey, 'maxLength'],
      [change(eventKey, { maxLength: '1000' }), eventKey, 'maxLength'],
      [change(detailKey, { showIf: { field: sourceKey, equals: 'TikTok' } }), detailKey, 'showIf'],
      [change('stand_out', { showIf: { field: detailKey, equals: 'x' } }), 'stand_out', 'showIf'],
      [change(eventKey, { key: 'Bad Key' }), 'Bad Key', 'key'],
      [change(eventKey, { key: 'proud_projects' }), 'proud_projects', 'key'],
      [{ ...edited, steps: [...edited.steps].reverse() }, 'steps', 'fixed'],
      [{ ...edited, steps: edited.steps.map((step) => ({ ...step, title: ' ' })) }, 'steps', 'title'],
      [change('stand_out', { step: 'about_you' }), 'stand_out', 'step'],
    ]
    for (const [definition, field, reason] of rejected) {
      assert.deepEqual(sqlCheck(definition), { ok: false, error: 'invalid_payload', field, reason }, `${field} ${reason}`)
      assert.equal(schema.validateFormDefinition(definition, { base: v2 }).ok, false, `TS rejects ${field} ${reason}`)
    }

    // Permissions, concurrency and the frozen rule.
    assert.equal(publish(DELEGATE, FUTURE, 2, edited).error, 'forbidden')
    assert.equal(publish(MEMBER, FUTURE, 2, edited).error, 'forbidden')
    assert.equal(publish(BOARD, 'sose-2099', 2, edited).error, 'not_found')
    assert.deepEqual(publish(BOARD, FUTURE, 1, edited), { ok: false, error: 'conflict', field: 'base_version', form_version: 2 })
    assert.equal(publish(BOARD, OPEN, 1, edited).error, 'form_frozen')
    assert.equal(publish(BOARD, FUTURE, 2, change('github_url', { required: true })).reason, 'core_locked')
    assert.equal(scalar(`select count(*) from public.recruiting_form_versions`), '2')

    // Publish: version 100, the cycle points at it, an event records it; published rows stay as they are.
    const published = publish(BOARD, FUTURE, 2, edited)
    assert.equal(published.ok, true)
    assert.equal(published.version, 100)
    assert.equal(published.cycle.form_version, 100)
    assert.deepEqual(JSON.parse(scalar(`select definition::text from public.recruiting_form_versions where version = 100`)), { ...edited, version: 100 })
    assert.deepEqual(JSON.parse(scalar(`select definition::text from public.recruiting_form_versions where version = 2`)), v2)
    assert.equal(scalar(`select payload::text from public.recruiting_events where cycle_id = '${FUTURE}' and type = 'form_version_published'`), '{"to_version": 100, "from_version": 2}')
    assert.equal(publish(BOARD, FUTURE, 2, edited).error, 'conflict')
    const again = publish(PRESIDENT, FUTURE, 100, { ...edited, title: 'Apply again' })
    assert.equal(again.version, 101)
    // The version just published is now the base: its core questions are protected the same way.
    assert.equal(publish(PRESIDENT, FUTURE, 101, change('subject', { maxLength: 10 })).reason, 'core_locked')

    // The SQL validator accepts answers to the edited form and stores the new ones in `answers`.
    const answers = payload({ [sourceKey]: 'other', [detailKey]: ' A meetup ', [eventKey]: 'ETHMunich', own_initiative: 'not asked any more' })
    const prepared = JSON.parse(scalar(`select public.recruiting_prepare_application(${j(edited)}, ${j(answers)})::text`))
    assert.equal(prepared.ok, true)
    assert.deepEqual(prepared.row.answers, { blockchain_connection: 'Synthetic answer', proud_projects: 'Synthetic answer', stand_out: 'Synthetic answer', [eventKey]: 'ETHMunich', [sourceKey]: 'other', [detailKey]: 'A meetup' })
    assert.deepEqual(manual(BOARD, FUTURE, payload({ [sourceKey]: 'other' })), { ok: false, error: 'invalid_field', field: detailKey, reason: 'required' })
    assert.equal(manual(BOARD, FUTURE, payload({ [sourceKey]: 'TikTok' })).reason, 'option')
    const added = manual(BOARD, FUTURE, answers)
    assert.equal(added.ok, true)
    assert.deepEqual(app(added.application_id).answers, prepared.row.answers)

    // Questions are frozen once a semester has applications.
    assert.deepEqual(publish(BOARD, FUTURE, 101, edited), { ok: false, error: 'form_frozen' })
    assert.equal(scalar(`select form_version from public.recruiting_cycles where id = '${FUTURE}'`), '101')
    assert.equal(scalar(`select has_function_privilege('anon', 'public.recruiting_publish_form_version(bigint,text,integer,jsonb)', 'execute')`), 'f')
    assert.equal(scalar(`select has_function_privilege('authenticated', 'public.recruiting_check_form_definition(jsonb,jsonb)', 'execute')`), 'f')
    assert.equal(scalar(`select has_function_privilege('service_role', 'public.recruiting_publish_form_version(bigint,text,integer,jsonb)', 'execute')`), 't')
  }
  console.log('ok - form editor migration applies twice; publishes checked versions only while a semester has no applications')

  // Re-running the base migration keeps every semester; later files must be re-applied after it.
  const cyclesBefore = scalar('select count(*) from public.recruiting_cycles')
  sql(migration)
  sql(readFileSync('supabase/recruiting_e9_golive.sql', 'utf8'))
  assert.equal(can(BOARD, 'manage_cycles'), false, 're-running recruiting.sql restores President/VP only')
  sql(readFileSync('supabase/recruiting_e10_board_manage_cycles.sql', 'utf8'))
  sql(formEditorMigration)
  assert.equal(scalar('select count(*) from public.recruiting_cycles'), cyclesBefore)
  assert.equal(can(BOARD, 'manage_cycles'), true, 'e10 re-applied after recruiting.sql')
  assert.equal(can(DELEGATE, 'manage_cycles'), false, 'e10 re-applied after recruiting.sql')
  const cvFormats = readFileSync('supabase/recruiting_e12_cv_formats.sql', 'utf8')
  sql(cvFormats)
  sql(cvFormats)
  const docx = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  const insertCv = (name, mimetype, size = 123) => sql(as('anon',
    `insert into storage.objects(bucket_id, name, metadata) values ('recruiting-cvs', ${q(name)}, ${j({ mimetype, size })})`))
  insertCv('incoming/test.docx', docx)
  insertCv('incoming/swapped.pdf', docx)
  insertCv('incoming/swapped.docx', 'application/pdf')
  insertCv('incoming/large.docx', docx, 5242881)
  assert.throws(() => insertCv('incoming/test.doc', docx))
  assert.throws(() => insertCv('incoming/test.docx.exe', docx))
  assert.throws(() => insertCv('published/test.docx', docx))
  const cvError = (path) => scalar(`select coalesce(public.recruiting_check_cv(${q(path)})->>'reason','ok')`)
  assert.equal(cvError('incoming/test.docx'), 'ok')
  assert.equal(cvError('incoming/swapped.pdf'), 'format')
  assert.equal(cvError('incoming/swapped.docx'), 'format')
  assert.equal(cvError('incoming/large.docx'), 'too_large')
  assert.equal(cvError(uploadCv()), 'ok')

  // Migrate historical records and accept a cached form's former rating key.
  {
    const renamed = readFileSync('supabase/recruiting_e13_external_relations.sql', 'utf8')
    const { 'External Relations': externalRating, ...otherRatings } = ratings
    const legacyRatings = { ...otherRatings, 'External Affairs': externalRating }
    const preservedAnswers = { stand_out: 'I worked in External Affairs.' }
    sql([
      "update public.recruiting_form_versions set definition = replace(definition::text, 'External Relations', 'External Affairs')::jsonb where version = 2;",
      "update public.recruiting_applications set department_ratings = " + j(legacyRatings) + ", answers = " + j(preservedAnswers) + " where id = " + q(stored.id) + ";",
      "insert into public.recruiting_events (cycle_id, application_id, type, payload) values (" + q(OPEN) + ", " + q(stored.id) + ", 'imported_tracker_state', " + j({ most_likely_department: 'External Affairs', final_department: 'Research' }) + ");",
    ].join('\n'))
    sql(renamed)
    sql(renamed)
    assert.deepEqual(app(stored.id).department_ratings, ratings)
    assert.deepEqual(app(stored.id).answers, preservedAnswers)
    assert.equal(scalar("select payload->>'most_likely_department' from public.recruiting_events where type = 'imported_tracker_state' and application_id = " + q(stored.id)), 'External Relations')
    assert.equal(scalar("select payload->>'final_department' from public.recruiting_events where type = 'imported_tracker_state' and application_id = " + q(stored.id)), 'Research')
    assert.equal(scalar("select definition::text like '%External Affairs%' from public.recruiting_form_versions where version = 2"), 'f')
    assert.equal(scalar("select has_function_privilege('anon', 'public.recruiting_prepare_application(jsonb,jsonb)', 'execute')"), 'f')
    const cachedBody = payload({ email: 'cached-form@example.invalid', department_ratings: legacyRatings })
    const submitted = submit(cachedBody, uploadCv())
    assert.equal(submitted.ok, true, JSON.stringify(submitted))
    assert.deepEqual(JSON.parse(scalar("select department_ratings::text from public.recruiting_applications where reference = " + q(submitted.reference))), ratings)
  }
  console.log('ok - department rename preserves existing ratings and accepts cached submissions')

  console.log('PASS: recruiting database')
} finally {
  if (started) server('pg_ctl', ['-D', join(dir, 'data'), '-m', 'immediate', '-w', 'stop'])
  rmSync(dir, { recursive: true, force: true })
}
