// Tests for scripts/import-recruiting-tally.mjs. Generates a synthetic Tally CSV and tracker XLSX
// (same headers as the real exports, fake people) in a temp dir, and imports them into a throwaway
// PostgreSQL cluster that listens on a Unix socket only. No real applicant data, no network.
//
//   pnpm test:recruiting:import
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chownSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import ExcelJS from 'exceljs'
import { parseCsv, parseCsvTable } from '../scripts/lib/recruiting-import/csv.mjs'
import { databaseUrlToEnv } from '../scripts/lib/recruiting-import/db.mjs'
import {
  normalizeDegree, normalizeFinalDepartment, normalizeHours, normalizeSemester, normalizeUniversity, parseCliInstant, parseLocalDateTime, url,
} from '../scripts/lib/recruiting-import/normalize.mjs'
import { buildImportPlan } from '../scripts/lib/recruiting-import/plan.mjs'
import { formatReport, runImport } from '../scripts/lib/recruiting-import/run.mjs'
import { mapTrackerEntry, parseOwnerMapping, readTrackerXlsx, resolveOwners } from '../scripts/lib/recruiting-import/tracker.mjs'
import { load } from './helpers/load-ts-module.mjs'

const knockouts = load('lib/recruiting/knockouts.ts')

// --- Synthetic files --------------------------------------------------------------------------------

const TALLY_HEADERS = [
  'Submission ID', 'Respondent ID', 'Submitted at', 'What is your full name?\n', 'What is your email?', 'What is your Linkedin?',
  'What is your Github? (if you have one)', 'Are you located in Munich for the upcoming semester?',
  'We are a club located in Munich, with our activities primarily in-person. Knowing that, what is you motivation for applying to the club?',
  'Which university are you enrolled in?', 'University Name', 'What subject do you study?', 'Which degree are you currently pursuing?',
  'Please Specify', 'Which semester are you in currently?', 'What’s your connection to blockchain?', 'What projects are you most proud of? ',
  'What makes you stand out or unique? ', 'Please Upload your CV here so we can get a better idea of your story',
  'Have you ever taken part in a Hackathon or something similar before?',
  'What was your experience like? What project did you make? (Feel free to link it as well so we can take a look!)', 'Own Initiative!',
  'Marketing', 'Legal & Finance', 'Industry', 'IT & Development', 'Web3 Talents', 'External Affairs', 'Research',
  'How many hours per week can you commit?', 'Onboarding Availability',
  'Onboarding Availability (I am available for the onboarding weekend: Friday 27th - Sunday 29th November 2026)',
  'Untitled checkboxes field',
  'Untitled checkboxes field (I understand the the information provided by me is subject to the Privacy Policy and that my answers and personal data is stored for the application process. )',
]

const CONSENT = 'I understand the the information provided by me is subject to the Privacy Policy and that my answers and personal data is stored for the application process. '
const ONBOARDING = 'I am available for the onboarding weekend: Friday 27th - Sunday 29th November 2026'

// Fake applicants. `t` = tracker state.
const PEOPLE = [
  { id: 'syn0001', name: 'Ada Synthetic', semester: '3', hours: '10', t: { stage: 'New', decision: 'Pending' } },
  { id: 'syn0002', name: 'Ben Fake', semester: '3rd semester', hours: '6.7', t: { stage: 'Assigned', owner: 'Olli', decision: 'Pending' } },
  { id: 'syn0003', name: 'Cleo Example', semester: '1st Mastersemester', degree: 'Masters', hours: '15',
    t: { stage: 'Contacted', owner: 'Olli/Pia', contactedBy: 'Olli', contactedOn: new Date(Date.UTC(2026, 10, 12)), decision: 'Pending' } },
  { id: 'syn0004', name: 'Dan Placeholder', semester: 'Completed ', degree: 'Other', degreeOther: 'Gap year', hours: '-56',
    t: { stage: 'Interview scheduled', owner: 'Pia', contactedOn: new Date(Date.UTC(2026, 10, 13)), interviewDate: new Date(Date.UTC(2026, 10, 20)), decision: 'Pending' } },
  { id: 'syn0005', name: 'Eva Dummy', semester: 'N/A', university: 'Other', universityOther: 'Example University', hours: '12',
    t: { stage: 'Interviewed', owner: 'Quinn', interviewDate: new Date(Date.UTC(2026, 10, 18)), done: true, decision: 'Pending', notes: 'Synthetic note.' } },
  { id: 'syn0006', name: 'Finn Test', semester: 'I am an exchange student for one semester', hours: '20',
    t: { stage: 'Accepted', owner: 'Olli', contactedBy: 'Olli', contactedOn: new Date(Date.UTC(2026, 10, 12)), interviewDate: new Date(Date.UTC(2026, 10, 19)), done: true,
      decision: 'Accepted', finalDepartment: 'Research', decisionSent: true, interviewedFor: 'Research', mostLikely: 'Research' } },
  { id: 'syn0007', name: 'Gina Mock', semester: '8th', hours: '8',
    t: { stage: 'Rejected', owner: 'Unknown Person', contactedOn: new Date(Date.UTC(2026, 10, 14)), decision: 'Rejected' } },
  { id: 'syn0008', name: 'Hugo Sample', semester: 'Final', hours: '12.5', inMunich: 'No', motivation: 'Synthetic motivation.',
    t: { stage: 'Withdrawn', decision: 'Withdrawn' } },
  { id: 'syn0009', name: 'Ines Fiction', semester: '5', hours: '10', t: { stage: 'Waitlist', owner: 'Pia', interviewDate: new Date(Date.UTC(2026, 10, 21)), done: true, decision: 'Waitlist' } },
  // Same email as syn0001 (different case): skipped.
  { id: 'syn0010', name: 'Ada Synthetic', email: 'ADA.SYNTHETIC@example.invalid', semester: '3', hours: '10', t: { stage: 'New', decision: 'Pending' } },
]

const emailOf = (person) => person.email ?? `${person.name.toLowerCase().replace(/\s+/g, '.')}@example.invalid`
const csvField = (value) => `"${String(value ?? '').replace(/"/g, '""')}"`

function syntheticCsv(people) {
  const rows = people.map((person, index) => [
    person.id, `resp${index}`, `2026-10-${String(21 + index).padStart(2, '0')} 10:0${index % 10}:15`, person.name, emailOf(person),
    index % 3 === 0 ? `linkedin.com/in/fake-${index}` : index % 3 === 1 ? `https://www.linkedin.com/in/fake-${index}` : '',
    index % 2 ? `github.com/fake${index}` : '', person.inMunich ?? 'Yes', person.motivation ?? '',
    person.university ?? 'TUM', person.universityOther ?? '', 'Informatics', person.degree ?? 'Bachelors', person.degreeOther ?? '',
    person.semester, 'Synthetic, "quoted" answer,\nwith a line break.', 'Synthetic projects.', 'Synthetic.',
    'https://storage.example.invalid/cv.pdf', index % 2 ? 'Yes' : 'No', index % 2 ? 'Synthetic hackathon.' : '', '',
    '0', '1', '2', '3', '4', '5', String(index % 6), person.hours,
    index === 4 ? '' : ONBOARDING, index === 4 ? 'false' : 'true', CONSENT, 'true',
  ])
  return `﻿${[TALLY_HEADERS, ...rows].map((row) => row.map(csvField).join(',')).join('\n')}\n`
}

const TRACKER_HEADERS = ['Tally ID', 'Submitted', 'Full name', 'Email', 'Stage', 'Duplicate check', 'Top interest', 'Interview owner',
  'Department interviewed for', 'Contacted by', 'Contacted on', 'Interview date', 'Interview done', 'Most likely department', 'Decision',
  'Final department', 'Decision sent', 'Notes', 'Marketing', 'Legal & Finance', 'Industry', 'IT & Development', 'Web3 Talents',
  'External Affairs', 'Research', 'Hours per week']

async function syntheticTracker(path, people, { mutate } = {}) {
  const workbook = new ExcelJS.Workbook()
  workbook.addWorksheet('Overview').getCell('A1').value = 'Recruiting (synthetic)'
  const sheet = workbook.addWorksheet('Applicants')
  sheet.addRow(TRACKER_HEADERS)
  // Header as an array formula with cached value, like the Google Sheets export.
  sheet.getCell('E1').value = { formula: '{"Stage"; MAP(A2:A999, LAMBDA(id, id))}', result: 'Stage' }
  for (const person of people) {
    const t = mutate ? mutate(person) : person.t
    sheet.addRow([person.id, new Date(), person.name, emailOf(person), null, 'OK', null, t.owner ?? null, t.interviewedFor ?? null,
      t.contactedBy ?? null, t.contactedOn ?? null, t.interviewDate ?? null, Boolean(t.done), t.mostLikely ?? null, t.decision ?? null,
      t.finalDepartment ?? null, Boolean(t.decisionSent), t.notes ?? null, 1, 2, 3, 4, 5, 0, 1, 10])
    // Stage is a formula in the sheet; only the cached result is read.
    sheet.getCell(sheet.rowCount, 5).value = { formula: 'IF(TRUE,"x")', result: t.stage }
  }
  workbook.addWorksheet('Lists').getCell('A1').value = 'Department / role'
  await workbook.xlsx.writeFile(path)
}

const OWNERS = { Olli: 2, Pia: 3, Quinn: 4, _comment: 'synthetic' }

// --- Pure units -----------------------------------------------------------------------------------

describe('normalisation', () => {
  test('semester free text → form option', () => {
    const cases = {
      '3': '3', '3rd semester': '3', '1st Mastersemester': '1', '8th': '8', '4 – but I will be studying longer': '4', '12': '11+',
      'Completed ': 'not_enrolled', 'N/A': 'not_enrolled', 'graduated': 'not_enrolled', 'second': '2',
    }
    for (const [input, expected] of Object.entries(cases)) assert.equal(normalizeSemester(input).value, expected, input)
    for (const input of ['Final', 'Last', 'I’m an exchange student in TUM for one semester']) {
      assert.deepEqual(normalizeSemester(input), { value: null, changed: true, warning: 'semester_unmapped' }, input)
    }
    assert.equal(normalizeSemester('3').changed, false)
    // Mapped "not enrolled" answers trigger the "possibly not a student" warning in the platform.
    assert.equal(knockouts.looksLikeNotAStudent({ degree: 'Bachelor', semester: normalizeSemester('Completed').value }), true)
  })

  test('hours, university, degree, links', () => {
    assert.deepEqual(normalizeHours('10'), { value: 10, changed: false })
    assert.deepEqual(normalizeHours('6.7'), { value: 7, changed: true, warning: 'hours_rounded' })
    assert.deepEqual(normalizeHours('-56'), { value: null, changed: true, warning: 'hours_out_of_range' })
    assert.deepEqual(normalizeHours('41'), { value: null, changed: true, warning: 'hours_out_of_range' })
    assert.equal(normalizeHours('ten').warning, 'hours_invalid')
    assert.deepEqual(normalizeUniversity('TUM', ''), { value: 'TUM', other: null, changed: false })
    assert.deepEqual(normalizeUniversity('Other', 'Example University'), { value: 'Other', other: 'Example University', changed: false, warning: undefined })
    assert.equal(normalizeUniversity('Uni Example', '').other, 'Uni Example')
    assert.deepEqual(normalizeDegree('Bachelors', ''), { value: 'Bachelor', other: null, changed: false })
    assert.deepEqual(normalizeDegree('Masters', ''), { value: 'Master', other: null, changed: false })
    assert.deepEqual(normalizeDegree('Other', 'Gap year'), { value: 'Other', other: 'Gap year', changed: false, warning: undefined })
    assert.equal(normalizeDegree('Diplom', '').other, 'Diplom')
    assert.equal(url('linkedin.com/in/x').value, 'https://linkedin.com/in/x')
    assert.equal(url('').value, null)
  })

  test('final department uses the member-side spelling', () => {
    assert.equal(normalizeFinalDepartment('External Affairs'), 'External Relations')
    assert.equal(normalizeFinalDepartment(' external relations '), 'External Relations')
    assert.equal(normalizeFinalDepartment('Research'), 'Research')
    assert.equal(normalizeFinalDepartment('Sales'), null)
  })

  test('time zones', () => {
    assert.equal(parseLocalDateTime('2026-10-21 10:22:15', 'UTC'), '2026-10-21T10:22:15.000Z')
    assert.equal(parseLocalDateTime('2026-10-21 12:22:15', 'Europe/Berlin'), '2026-10-21T10:22:15.000Z') // CEST
    assert.equal(parseLocalDateTime('2026-11-21 16:23:00', 'Europe/Berlin'), '2026-11-21T15:23:00.000Z') // CET
    assert.equal(parseCliInstant('2026-11-15T23:59'), '2026-11-15T22:59:00.000Z')
    assert.equal(parseCliInstant('2026-11-15T23:59:00+01:00'), '2026-11-15T22:59:00.000Z')
  })

  test('CSV parser handles quotes, commas and line breaks', () => {
    assert.deepEqual(parseCsv('a,"b,""c""\nd"\r\n1,2\n'), [['a', 'b,"c"\nd'], ['1', '2']])
    assert.throws(() => parseCsvTable('a,b\n1\n'), /expected 2/)
  })

  test('database URL becomes libpq environment, not an argument', () => {
    assert.deepEqual(databaseUrlToEnv('postgresql://user:p%40ss@db.example.invalid:6543/postgres?sslmode=require'), {
      PGHOST: 'db.example.invalid', PGPORT: '6543', PGUSER: 'user', PGPASSWORD: 'p@ss', PGDATABASE: 'postgres', PGSSLMODE: 'require', PGAPPNAME: 'recruiting-import',
    })
    assert.equal(databaseUrlToEnv('postgresql://postgres@/postgres?host=/tmp/sock&port=5432').PGHOST, '/tmp/sock')
  })
})

describe('tracker mapping', () => {
  const owners = parseOwnerMapping(OWNERS)
  test('owner pairs and unknown names', () => {
    assert.deepEqual(resolveOwners('Olli/Pia', owners), { owner: 2, coInterviewers: [3], unknown: [], names: ['Olli', 'Pia'] })
    assert.deepEqual(resolveOwners('olli & Quinn', owners).coInterviewers, [4])
    assert.deepEqual(resolveOwners('Nobody/Pia', owners), { owner: null, coInterviewers: [3], unknown: ['Nobody'], names: ['Nobody', 'Pia'] })
    assert.throws(() => parseOwnerMapping({ Olli: 'two' }), /positive integer/)
  })

  test('stage and outcome rules', () => {
    const base = { contactedOn: null, interviewDate: null, interviewDone: false, contactedBy: null, interviewOwner: null }
    const map = (entry) => mapTrackerEntry({ ...base, ...entry }, owners, { submittedAt: '2026-10-21T10:00:00.000Z' })
    assert.equal(map({ stage: 'New', decision: 'Pending' }).pipeline.stage, 'applied')
    assert.equal(map({ stage: 'Assigned' }).pipeline.stage, 'applied')
    assert.equal(map({ stage: 'Contacted' }).pipeline.stage, 'invited')
    assert.equal(map({ stage: 'Interview scheduled', interviewDate: { date: '2026-11-20', time: null } }).pipeline.interview_at, '2026-11-20T11:00:00.000Z')
    assert.equal(map({ stage: 'Contacted', interviewDone: true }).pipeline.stage, 'interviewed')
    const accepted = map({ stage: 'Accepted', decision: 'Accepted', interviewDone: true, finalDepartment: 'research',
      contactedOn: { date: '2026-11-12', time: null }, interviewDate: { date: '2026-11-19', time: '15:30' } })
    assert.equal(accepted.pipeline.stage, 'interviewed')
    assert.equal(accepted.pipeline.outcome, 'accepted')
    assert.equal(accepted.pipeline.final_department, 'Research')
    assert.equal(accepted.pipeline.interview_at, '2026-11-19T14:30:00.000Z')
    assert.equal(accepted.pipeline.outcome_at, '2026-11-19T14:30:00.000Z')
    assert.equal(accepted.pipeline.last_outbound_at, '2026-11-12T11:00:00.000Z')
    assert.equal(map({ stage: 'Rejected', decision: 'Rejected', contactedBy: 'Olli' }).pipeline.stage, 'invited')
    const waitlist = map({ stage: 'Waitlist', decision: 'Waitlist' })
    assert.equal(waitlist.pipeline.outcome, null)
    assert.ok(waitlist.warnings.includes('tracker_waitlist_kept_active'))
    assert.ok(map({ decision: 'Maybe' }).warnings.includes('tracker_decision_unknown'))
  })
})

// --- Files and database ----------------------------------------------------------------------------

const bin = process.env.PG_BIN || ['/usr/lib/postgresql/17/bin', '/usr/lib/postgresql/16/bin'].find((dir) => existsSync(join(dir, 'initdb')))
const dir = mkdtempSync(join(tmpdir(), 'recruiting-import-'))
const files = { csv: join(dir, 'tally.csv'), tracker: join(dir, 'tracker.xlsx'), owners: join(dir, 'owners.json'), cvs: join(dir, 'cvs') }
const asRoot = process.getuid?.() === 0
const server = (command, args) => (asRoot
  ? execFileSync('runuser', ['-u', 'postgres', '--', join(bin, command), ...args], { stdio: 'ignore' })
  : execFileSync(join(bin, command), args, { stdio: 'ignore' }))
const databaseUrl = `postgresql://postgres@/postgres?host=${encodeURIComponent(dir)}&port=5432`
const sql = (query) => execFileSync(join(bin, 'psql'), ['-h', dir, '-p', '5432', '-U', 'postgres', '-d', 'postgres', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1'],
  { input: query, encoding: 'utf8' }).trim()
let started = false

const STUBS = `
create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
grant usage on schema public to anon, authenticated, service_role;
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
create schema auth;
create function auth.jwt() returns jsonb language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb $$;
create function auth.uid() returns uuid language sql stable as $$ select nullif(auth.jwt()->>'sub','')::uuid $$;
grant usage on schema auth to anon, authenticated, service_role;
create schema storage;
create table storage.buckets(id text primary key, name text not null, public boolean default false, file_size_limit bigint, allowed_mime_types text[]);
create table storage.objects(id uuid primary key default gen_random_uuid(), bucket_id text references storage.buckets(id), name text not null, metadata jsonb, created_at timestamptz default now(), unique (bucket_id, name));
alter table storage.objects enable row level security;
create table public.members_main(id bigint primary key, created_at timestamptz not null default now(), "Name" text not null, "TBC Email" text, "Role" text, "Status" text, "Department" text);
create function public.current_member_id() returns bigint language sql stable security definer set search_path='' as $$ select id from public.members_main where lower("TBC Email")=lower(auth.jwt()->>'email') $$;
create function public.check_email_has_special_access(check_email text) returns boolean language sql stable as $$ select false $$;
insert into public.members_main(id, "Name", "TBC Email", "Role", "Status", "Department") values
  (1, 'Pat President', 'member1@example.invalid', 'Board Member', 'Active', 'President'),
  (2, 'Olli Owner', 'member2@example.invalid', 'Board Member', 'Active', 'Research'),
  (3, 'Pia Pair', 'member3@example.invalid', 'Board Member', 'Active', 'Industry'),
  (4, 'Quinn Quick', 'member4@example.invalid', 'Board Member', 'Active', 'Marketing');
`

const cycle = { id: 'wise-2026-27', name: 'Winter semester 2026/27' }
const options = (extra = {}) => ({
  csvPath: files.csv, trackerPath: files.tracker, ownersPath: files.owners, cycle, actor: 1, databaseUrl, ...extra,
})
const fingerprint = () => sql(`select md5(coalesce(string_agg(to_jsonb(a)::text, '' order by id), '')) || '/' ||
  (select count(*) from public.recruiting_events) || '/' || (select count(*) from public.recruiting_notes)
  from public.recruiting_applications a`)
const scalar = (query) => sql(query)

describe('import against PostgreSQL', { skip: !bin && 'PostgreSQL binaries not found' }, () => {
  before(async () => {
    writeFileSync(files.csv, syntheticCsv(PEOPLE))
    await syntheticTracker(files.tracker, PEOPLE)
    writeFileSync(files.owners, JSON.stringify(OWNERS))
    mkdirSync(files.cvs)
    if (asRoot) {
      const id = (flag) => Number(execFileSync('id', [flag, 'postgres'], { encoding: 'utf8' }).trim())
      chownSync(dir, id('-u'), id('-g'))
    }
    server('initdb', ['-D', join(dir, 'data'), '-A', 'trust', '--no-locale', '-U', 'postgres'])
    server('pg_ctl', ['-D', join(dir, 'data'), '-l', join(dir, 'log'), '-o', `-F -k ${dir} -p 5432 -h ''`, '-w', 'start'])
    started = true
    sql(STUBS)
    sql(readFileSync('supabase/admin_access.sql', 'utf8'))
    sql(readFileSync('supabase/recruiting.sql', 'utf8'))
  })

  after(() => {
    if (started) server('pg_ctl', ['-D', join(dir, 'data'), '-m', 'immediate', '-w', 'stop'])
    rmSync(dir, { recursive: true, force: true })
  })

  test('plan: parsing, normalisation, tracker join', async () => {
    const tracker = await readTrackerXlsx(files.tracker)
    assert.equal(tracker.rows, PEOPLE.length)
    assert.deepEqual(tracker.missingColumns, [])
    const plan = buildImportPlan({ csvText: readFileSync(files.csv, 'utf8'), tracker, owners: parseOwnerMapping(OWNERS), cycle, actor: 1 })
    assert.equal(plan.csvRows, 10)
    assert.equal(plan.applications.length, 9)
    const codes = plan.warnings.map((warning) => warning.code)
    for (const code of ['duplicate_email_skipped', 'semester_unmapped', 'hours_rounded', 'hours_out_of_range', 'owner_name_unknown',
      'tracker_waitlist_kept_active', 'linkedin_missing']) assert.ok(codes.includes(code), code)
    const byRef = Object.fromEntries(plan.applications.map((item) => [item.ref, item]))
    const ada = byRef.syn0001
    assert.equal(ada.columns.submitted_at, '2026-10-21T10:00:15.000Z')
    assert.equal(ada.columns.privacy_consent_at, ada.columns.submitted_at)
    assert.equal(ada.columns.linkedin_url, 'https://linkedin.com/in/fake-0')
    assert.equal(ada.columns.degree, 'Bachelor')
    assert.equal(ada.answers.blockchain_connection, 'Synthetic, "quoted" answer,\nwith a line break.')
    assert.equal(ada.answers.tally_submission_id, 'syn0001')
    assert.deepEqual(ada.department_ratings, { Marketing: 0, 'Legal & Finance': 1, Industry: 2, 'IT & Development': 3, 'Web3 Talents': 4, 'External Affairs': 5, Research: 0 })
    assert.equal(byRef.syn0002.columns.semester, '3')
    assert.equal(byRef.syn0002.answers.semester_raw, '3rd semester')
    assert.equal(byRef.syn0002.columns.hours_per_week, 7)
    assert.equal(byRef.syn0003.pipeline.owner_member_id, 2)
    assert.deepEqual(byRef.syn0003.pipeline.co_interviewer_member_ids, [3])
    assert.equal(byRef.syn0004.columns.semester, 'not_enrolled')
    assert.equal(byRef.syn0004.columns.hours_per_week, null)
    assert.equal(byRef.syn0004.answers.hours_per_week_raw, '-56')
    assert.equal(byRef.syn0004.columns.degree_other, 'Gap year')
    assert.equal(byRef.syn0005.columns.university_other, 'Example University')
    assert.equal(byRef.syn0005.columns.onboarding_available, false)
    assert.equal(byRef.syn0006.columns.semester, null)
    assert.equal(byRef.syn0007.pipeline.owner_member_id, null)
    assert.equal(byRef.syn0008.columns.in_munich, false)
    assert.equal(byRef.syn0008.columns.motivation_remote, 'Synthetic motivation.')
    // Cycle defaults: opens the day before the first submission (00:00 Berlin), closes 15 Nov 23:59 Berlin, screening +14 days.
    assert.deepEqual(plan.cycle, { ...cycle, opens_at: '2026-10-19T22:00:00.000Z', closes_at: '2026-11-15T22:59:00.000Z', screening_due_at: '2026-11-29T22:59:00.000Z' })
  })

  test('dry run without a database writes nothing and reports counts only', async () => {
    const report = await runImport(options({ dryRun: true, databaseUrl: null }))
    assert.equal(report.planned.applications, 9)
    assert.deepEqual(report.planned.outcome, { active: 6, accepted: 1, rejected: 1, withdrawn: 1 })
    const text = formatReport(report)
    for (const person of PEOPLE) {
      assert.ok(!text.includes(person.name) && !text.includes(emailOf(person)), 'no personal data in output')
    }
  })

  test('dry run with a database rolls everything back', async () => {
    const report = await runImport(options({ dryRun: true }))
    assert.deepEqual(report.database.actions, { inserted: 9 })
    assert.equal(report.database.rolledBack, true)
    assert.equal(scalar('select count(*) from public.recruiting_cycles'), '0')
    assert.equal(scalar("select to_regclass('public.recruiting_applications_wise_2026_27') is null"), 't')
  })

  test('import creates the cycle without automation and maps the tracker', async () => {
    const report = await runImport(options())
    assert.equal(report.database.cycle_created, true)
    assert.deepEqual(report.database.actions, { inserted: 9 })
    assert.equal(scalar("select automation_enabled from public.recruiting_cycles where id = 'wise-2026-27'"), 'f')
    assert.equal(scalar('select count(*) from public.recruiting_applications_wise_2026_27'), '9')
    assert.equal(scalar('select count(*) from public.recruiting_messages'), '0')
    const stages = scalar(`select string_agg(answers->>'tally_submission_id' || ':' || stage || ':' || coalesce(outcome, '-'), ',' order by answers->>'tally_submission_id')
      from public.recruiting_applications`)
    assert.equal(stages, 'syn0001:applied:-,syn0002:applied:-,syn0003:invited:-,syn0004:scheduled:-,syn0005:interviewed:-,'
      + 'syn0006:interviewed:accepted,syn0007:invited:rejected,syn0008:applied:withdrawn,syn0009:interviewed:-')
    assert.equal(scalar("select owner_member_id || ':' || co_interviewer_member_ids::text from public.recruiting_applications where answers->>'tally_submission_id' = 'syn0003'"), '2:{3}')
    assert.equal(scalar("select final_department from public.recruiting_applications where outcome = 'accepted'"), 'Research')
    assert.equal(scalar("select count(*) from public.recruiting_applications where source = 'import' and cv_status = 'missing' and reference like 'TBC-W26-%'"), '9')
    assert.equal(scalar("select interview_at from public.recruiting_applications where answers->>'tally_submission_id' = 'syn0004'"), '2026-11-20 11:00:00+00')
    assert.equal(scalar('select count(*) from public.recruiting_notes where author_member_id = 1'), '1')
    assert.equal(scalar("select count(*) from public.recruiting_events where type = 'imported_tracker_state'"), '9')
    assert.equal(scalar("select payload->>'decision_sent' from public.recruiting_events where type = 'imported_tracker_state' and payload->>'decision' = 'Accepted'"), 'true')
    assert.equal(scalar("select count(*) from public.recruiting_events where type = 'submitted' and payload->>'source' = 'import'"), '9')
  })

  test('re-running changes nothing', async () => {
    const before = fingerprint()
    const report = await runImport(options())
    assert.deepEqual(report.database.actions, { unchanged: 9 })
    assert.equal(report.database.events_added, 0)
    assert.equal(fingerprint(), before)
  })

  test('a changed tracker updates in place and logs the new state once', async () => {
    await syntheticTracker(files.tracker, PEOPLE, {
      mutate: (person) => (person.id === 'syn0001' ? { stage: 'Rejected', decision: 'Rejected', notes: 'Second synthetic note.' } : person.t),
    })
    const report = await runImport(options())
    assert.deepEqual(report.database.actions, { unchanged: 8, updated: 1 })
    assert.equal(report.database.notes_added, 1)
    assert.equal(scalar("select outcome from public.recruiting_applications where answers->>'tally_submission_id' = 'syn0001'"), 'rejected')
    assert.equal(scalar('select count(*) from public.recruiting_applications'), '9')
    assert.equal(scalar("select count(*) from public.recruiting_events where type = 'imported_tracker_state'"), '10')
    const again = await runImport(options())
    assert.deepEqual(again.database.actions, { unchanged: 9 })
  })

  test('pipeline changes made in the platform are kept', async () => {
    sql(`insert into public.recruiting_events(cycle_id, application_id, actor_member_id, type, payload)
      select cycle_id, id, 2, 'reopened', '{}'::jsonb from public.recruiting_applications where answers->>'tally_submission_id' = 'syn0001';
      update public.recruiting_applications set outcome = null, outcome_at = null where answers->>'tally_submission_id' = 'syn0001';`)
    const report = await runImport(options())
    assert.equal(report.database.pipeline_locked, 1)
    assert.equal(report.warnings.pipeline_changed_in_platform_kept, 1)
    assert.equal(scalar("select coalesce(outcome, 'active') from public.recruiting_applications where answers->>'tally_submission_id' = 'syn0001'"), 'active')
  })

  test('CV follow-up uploads matching PDFs once', async () => {
    writeFileSync(join(files.cvs, 'syn0002.pdf'), '%PDF-1.4\n% synthetic\n')
    writeFileSync(join(files.cvs, `${emailOf(PEOPLE[2])}.pdf`), '%PDF-1.4\n% synthetic\n')
    writeFileSync(join(files.cvs, 'syn0004.pdf'), 'not a pdf')
    const uploads = []
    const uploadCv = async (path, bytes) => uploads.push([path, bytes.length])
    const report = await runImport(options({ cvsDir: files.cvs }), { uploadCv })
    assert.equal(uploads.length, 2)
    assert.match(uploads[0][0], /^wise-2026-27\/[0-9a-f-]{36}\.pdf$/)
    assert.equal(report.warnings.cv_not_pdf, 1)
    assert.equal(report.warnings.cv_file_not_found, 6)
    assert.equal(scalar("select count(*) from public.recruiting_applications where cv_status = 'ok' and cv_path = cycle_id || '/' || id || '.pdf'"), '2')
    const second = await runImport(options({ cvsDir: files.cvs }), { uploadCv })
    assert.equal(uploads.length, 2)
    assert.equal(second.database.cvs_uploaded, 0)
    // A run without --cvs-dir keeps the uploaded CVs.
    await runImport(options())
    assert.equal(scalar("select count(*) from public.recruiting_applications where cv_status = 'ok'"), '2')
  })

  test('refuses cycles with automation enabled', async () => {
    sql("update public.recruiting_cycles set automation_enabled = true where id = 'wise-2026-27'")
    await assert.rejects(runImport(options()), /automation_enabled = true/)
    sql("update public.recruiting_cycles set automation_enabled = false where id = 'wise-2026-27'")
    assert.equal(scalar('select count(*) from public.recruiting_messages'), '0')
  })
})
