#!/usr/bin/env node
// Local Supabase stand-in: Postgres + PostgREST + a Node gateway (REST/auth/storage).
// LOCAL DEVELOPMENT ONLY. See docs/maintenance/local-stack.md.
//
//   node scripts/local-stack/stack.mjs <start|stop|status|reset|env|psql|apply|session> [args]
//
// Config: LOCAL_STACK_DIR (default <repo>/.local-stack), LOCAL_STACK_PORT_BASE
// (default 54320: gateway +1, Postgres +2, PostgREST +3), PG_BIN.
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chownSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import { join, relative } from 'node:path'
import {
  LOCAL_STACK_DEV_ONLY_PASSWORD, REPO_ROOT, SEEDED_PRESIDENT_EMAIL, loadConfig, platformEnv, toEnvFile, websiteEnv,
} from './lib.mjs'

const MARKER = '.local-stack-instance'
const IS_ROOT = typeof process.getuid === 'function' && process.getuid() === 0

// Repo migrations in the order production received them (see the docs). Each is
// applied once per database; later edits are reported, not re-applied.
const REPO_MIGRATIONS = [
  'events_external_metadata.sql',
  'event_interest.sql',
  'lectures.sql',
  'attendance_secure_check_in.sql',
  'nft_requests.sql',
  'nft_publication_consent.sql',
  'newsletter_projects.sql',
  'coffee_chats.sql',
  'admin_access.sql',
  'event_grants.sql',
  'yearbook.sql',
  'members_board_access.sql',
  'members_default_role.sql',
  'members_passive_ex_core.sql',
  'public_members.sql',
  'cms_external_relations.sql',
  'link_redirect_assets.sql',
  'member_picture_wall.sql',
  'member_pictures_limits.sql',
]

const config = loadConfig()
const log = (...args) => console.log('[local-stack]', ...args)
const fail = (message) => {
  console.error(`[local-stack] ${message}`)
  process.exit(1)
}

// ------------------------------------------------------------------------ helpers

const pgBinary = (name) => {
  if (!config.pgBin) fail('No PostgreSQL binaries found. Set PG_BIN (e.g. /usr/lib/postgresql/16/bin).')
  return join(config.pgBin, name)
}

// initdb/pg_ctl refuse to run as root; run them as the postgres OS user then.
const asPostgresUser = (command, args) => (IS_ROOT ? ['runuser', ['-u', 'postgres', '--', command, ...args]] : [command, args])

const chownToPostgres = (path) => {
  if (!IS_ROOT) return
  const uid = Number(execFileSync('id', ['-u', 'postgres'], { encoding: 'utf8' }).trim())
  const gid = Number(execFileSync('id', ['-g', 'postgres'], { encoding: 'utf8' }).trim())
  chownSync(path, uid, gid)
}

const psqlArgs = (extra = []) => ['-X', '-h', '127.0.0.1', '-p', String(config.ports.postgres), '-U', 'postgres', '-d', 'postgres', ...extra]

const sql = (query) =>
  execFileSync(pgBinary('psql'), psqlArgs(['-qAt', '-v', 'ON_ERROR_STOP=1']), { input: query, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim()

const runSqlFile = (file) => {
  const result = spawnSync(pgBinary('psql'), psqlArgs(['-q', '-v', 'ON_ERROR_STOP=1', '-f', file]), {
    encoding: 'utf8',
    env: { ...process.env, PGOPTIONS: '-c client_min_messages=warning' },
  })
  if (result.status !== 0) {
    throw new Error(`Applying ${relative(REPO_ROOT, file)} failed:\n${result.stderr || result.stdout}`)
  }
}

const portInUse = (port) =>
  new Promise((resolvePort) => {
    const socket = net.connect({ host: '127.0.0.1', port })
    socket.once('connect', () => { socket.destroy(); resolvePort(true) })
    socket.once('error', () => resolvePort(false))
  })

const waitFor = async (check, what, timeoutMs = 20000) => {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await check()) return
    await new Promise((r) => setTimeout(r, 150))
  }
  throw new Error(`Timed out waiting for ${what}. See logs in ${config.logDir}`)
}

const httpOk = async (url) => {
  try {
    const res = await fetch(url)
    return res.status < 500
  } catch {
    return false
  }
}

const pidFile = (name) => join(config.runDir, `${name}.pid`)

// A pid counts only if it is alive and still runs our command line.
const runningPid = (name, cmdlineNeedle) => {
  const file = pidFile(name)
  if (!existsSync(file)) return null
  const pid = Number(readFileSync(file, 'utf8').trim())
  if (!pid) return null
  try {
    const cmdline = process.platform === 'darwin'
      ? execFileSync('ps', ['-ww', '-p', String(pid), '-o', 'command='], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
      : readFileSync(`/proc/${pid}/cmdline`, 'utf8').replaceAll('\0', ' ')
    return cmdline.includes(cmdlineNeedle) ? pid : null
  } catch {
    return null
  }
}

const postgresRunning = () => {
  if (!existsSync(join(config.dataDir, 'PG_VERSION'))) return false
  const [cmd, args] = asPostgresUser(pgBinary('pg_ctl'), ['-D', config.dataDir, 'status'])
  return spawnSync(cmd, args, { stdio: 'ignore' }).status === 0
}

const POSTGREST_CONF = () => join(config.runDir, 'postgrest.conf')
const GATEWAY_SCRIPT = join(REPO_ROOT, 'scripts', 'local-stack', 'gateway.mjs')

const ensureDirs = () => {
  if (existsSync(config.dir) && readdirSync(config.dir).length > 0 && !existsSync(join(config.dir, MARKER))) {
    fail(`${config.dir} exists, is not empty and is not a local-stack directory. Choose another LOCAL_STACK_DIR.`)
  }
  for (const dir of [config.dir, config.logDir, config.runDir, config.storageDir]) mkdirSync(dir, { recursive: true })
  writeFileSync(join(config.dir, MARKER), `Local Supabase stand-in (dev only). Port base ${config.base}.\n`)
}

const writeEnvFiles = () => {
  writeFileSync(join(config.dir, 'platform.env'), toEnvFile(platformEnv(config)))
  writeFileSync(join(config.dir, 'website.env'), toEnvFile(websiteEnv(config)))
}

const spawnDetached = (name, command, args, env = {}) => {
  const out = openSync(join(config.logDir, `${name}.log`), 'a')
  const child = spawn(command, args, { detached: true, stdio: ['ignore', out, out], env: { ...process.env, ...env } })
  child.unref()
  writeFileSync(pidFile(name), String(child.pid))
  return child.pid
}

// ----------------------------------------------------------------------- postgres

async function startPostgres() {
  if (!existsSync(join(config.dataDir, 'PG_VERSION'))) {
    log(`initialising Postgres cluster in ${config.dataDir}`)
    mkdirSync(config.dataDir, { recursive: true, mode: 0o700 })
    chownToPostgres(config.dataDir)
    const [cmd, args] = asPostgresUser(pgBinary('initdb'), ['-D', config.dataDir, '-U', 'postgres', '-A', 'trust', '-E', 'UTF8', '--no-locale'])
    const result = spawnSync(cmd, args, { encoding: 'utf8' })
    if (result.status !== 0) fail(`initdb failed:\n${result.stderr}`)
  }
  if (postgresRunning()) return false
  if (await portInUse(config.ports.postgres)) fail(`Port ${config.ports.postgres} is in use. Choose another LOCAL_STACK_PORT_BASE.`)
  const logFile = join(config.logDir, 'postgres.log')
  writeFileSync(logFile, '', { flag: 'a' })
  chownToPostgres(logFile)
  const options = [
    `-c listen_addresses=127.0.0.1`, `-c port=${config.ports.postgres}`, `-c unix_socket_directories=''`,
    '-c fsync=off', '-c synchronous_commit=off', '-c full_page_writes=off', '-c max_connections=60',
    '-c shared_buffers=32MB', `-c timezone=UTC`,
  ].join(' ')
  const [cmd, args] = asPostgresUser(pgBinary('pg_ctl'), ['-D', config.dataDir, '-l', logFile, '-o', options, '-w', '-t', '30', 'start'])
  const result = spawnSync(cmd, args, { encoding: 'utf8' })
  if (result.status !== 0) fail(`Postgres failed to start:\n${result.stderr}\nSee ${logFile}`)
  return true
}

function stopPostgres() {
  if (!postgresRunning()) return false
  const [cmd, args] = asPostgresUser(pgBinary('pg_ctl'), ['-D', config.dataDir, '-m', 'fast', '-w', 'stop'])
  spawnSync(cmd, args, { stdio: 'ignore' })
  return true
}

// ---------------------------------------------------------------------------- apply

const sha256 = (file) => createHash('sha256').update(readFileSync(file)).digest('hex')

function migrationPlan() {
  const supabaseDir = join(REPO_ROOT, 'supabase')
  const localDir = join(supabaseDir, 'local')
  const present = new Set(readdirSync(supabaseDir).filter((f) => f.endsWith('.sql')))
  const recruiting = [...present].filter((f) => /^recruiting_e.*\.sql$/.test(f)).sort()
  const plan = [
    { file: join(localDir, '00_supabase_stubs.sql'), mode: 'always' },
    { file: join(localDir, '10_base_schema.sql'), mode: 'once' },
    ...REPO_MIGRATIONS.filter((f) => present.has(f)).map((f) => ({ file: join(supabaseDir, f), mode: 'once' })),
    ...(present.has('recruiting.sql') ? [{ file: join(supabaseDir, 'recruiting.sql'), mode: 'on-change' }] : []),
    ...recruiting.map((f) => ({ file: join(supabaseDir, f), mode: 'on-change' })),
    { file: join(localDir, '90_seed.sql'), mode: 'always' },
  ]
  const known = new Set([...REPO_MIGRATIONS, 'recruiting.sql', ...recruiting])
  const unknown = [...present].filter((f) => !known.has(f)).sort()
  return { plan, unknown }
}

function apply({ force = false } = {}) {
  sql(`create schema if not exists local_stack;
    create table if not exists local_stack.applied_files (file text primary key, sha256 text not null, applied_at timestamptz not null default now());`)
  const applied = new Map(
    sql('select file, sha256 from local_stack.applied_files').split('\n').filter(Boolean).map((line) => line.split('|'))
  )
  const { plan, unknown } = migrationPlan()
  for (const { file, mode } of plan) {
    const name = relative(REPO_ROOT, file)
    const hash = sha256(file)
    const previous = applied.get(name)
    if (previous && mode === 'once') {
      if (previous !== hash) log(`WARNING ${name} changed since it was applied; not re-applied (run local:reset to rebuild).`)
      continue
    }
    if (previous === hash && mode === 'on-change' && !force) continue
    log(`applying ${name}`)
    runSqlFile(file)
    sql(`insert into local_stack.applied_files (file, sha256) values ('${name.replaceAll("'", "''")}', '${hash}')
      on conflict (file) do update set sha256 = excluded.sha256, applied_at = now();`)
  }
  for (const file of unknown) log(`WARNING supabase/${file} is not in the local-stack migration order and was skipped (see docs/maintenance/local-stack.md).`)
  sql(`notify pgrst, 'reload schema';`)
}

// ----------------------------------------------------------------------- services

async function startPostgrest() {
  if (runningPid('postgrest', POSTGREST_CONF())) return false
  if (await portInUse(config.ports.postgrest)) fail(`Port ${config.ports.postgrest} is in use. Choose another LOCAL_STACK_PORT_BASE.`)
  writeFileSync(POSTGREST_CONF(), [
    `db-uri = "postgres://authenticator@127.0.0.1:${config.ports.postgres}/postgres"`,
    'db-schemas = "public,local_api"',
    'db-anon-role = "anon"',
    'db-extra-search-path = "public,extensions"',
    'db-pool = 10',
    'db-max-rows = 1000',
    'db-channel-enabled = true',
    `jwt-secret = "${config.jwtSecret}"`,
    'jwt-secret-is-base64 = false',
    'server-host = "127.0.0.1"',
    `server-port = ${config.ports.postgrest}`,
    'log-level = "warn"',
    '',
  ].join('\n'))
  spawnDetached('postgrest', 'postgrest', [POSTGREST_CONF()])
  await waitFor(() => httpOk(`http://127.0.0.1:${config.ports.postgrest}/`), 'PostgREST')
  return true
}

async function startGateway() {
  if (runningPid('gateway', GATEWAY_SCRIPT)) return false
  if (await portInUse(config.ports.gateway)) fail(`Port ${config.ports.gateway} is in use. Choose another LOCAL_STACK_PORT_BASE.`)
  spawnDetached('gateway', process.execPath, [GATEWAY_SCRIPT], {
    LS_GATEWAY_PORT: String(config.ports.gateway),
    LS_POSTGREST_PORT: String(config.ports.postgrest),
    LS_STORAGE_DIR: config.storageDir,
    LS_PUBLIC_URL: config.apiUrl,
  })
  await waitFor(() => httpOk(`${config.apiUrl}/health`), 'gateway')
  return true
}

const stopPid = async (name, needle) => {
  const pid = runningPid(name, needle)
  if (!pid) {
    rmSync(pidFile(name), { force: true })
    return false
  }
  process.kill(pid, 'SIGTERM')
  await waitFor(() => runningPid(name, needle) === null, `${name} to stop`, 10000).catch(() => process.kill(pid, 'SIGKILL'))
  rmSync(pidFile(name), { force: true })
  return true
}

// ----------------------------------------------------------------------- commands

async function start() {
  ensureDirs()
  await startPostgres()
  // A database counts as set up once the seed (the last step of apply) went through.
  const fresh = sql(`select to_regclass('local_stack.applied_files') is null`) === 't' ||
    sql(`select count(*) from local_stack.applied_files where file = 'supabase/local/90_seed.sql'`) === '0'
  if (fresh) apply()
  await startPostgrest()
  await startGateway()
  writeEnvFiles()
  log(`ready (${fresh ? 'new database' : 'existing database'})`)
  printStatus()
}

async function stop() {
  const stopped = []
  if (existsSync(config.runDir)) {
    if (await stopPid('gateway', GATEWAY_SCRIPT)) stopped.push('gateway')
    if (await stopPid('postgrest', POSTGREST_CONF())) stopped.push('postgrest')
  }
  if (existsSync(config.dataDir) && stopPostgres()) stopped.push('postgres')
  log(stopped.length ? `stopped ${stopped.join(', ')}` : 'nothing was running')
}

function printStatus() {
  const pg = existsSync(config.dataDir) && postgresRunning()
  const rest = Boolean(existsSync(config.runDir) && runningPid('postgrest', POSTGREST_CONF()))
  const gw = Boolean(existsSync(config.runDir) && runningPid('gateway', GATEWAY_SCRIPT))
  console.log([
    `dir:        ${config.dir}`,
    `gateway:    ${gw ? 'running' : 'stopped'}  ${config.apiUrl}  (/rest/v1, /auth/v1, /storage/v1)`,
    `postgres:   ${pg ? 'running' : 'stopped'}  ${config.databaseUrl}`,
    `postgrest:  ${rest ? 'running' : 'stopped'}  http://127.0.0.1:${config.ports.postgrest}`,
    `env files:  ${join(config.dir, 'platform.env')}, ${join(config.dir, 'website.env')}`,
    `logs:       ${config.logDir}`,
  ].join('\n'))
  return pg && rest && gw
}

function printEnv() {
  if (existsSync(join(config.dir, MARKER))) writeEnvFiles()
  console.log('# Platform (.env.local or shell). LOCAL DEVELOPMENT ONLY.')
  process.stdout.write(toEnvFile(platformEnv(config)))
  console.log('\n# Website (/home/user/website)')
  process.stdout.write(toEnvFile(websiteEnv(config)))
}

// Prints a Cookie header value with a real (local) Supabase session for a member,
// in the @supabase/ssr cookie format, e.g. for pages that need auth.getUser().
async function session(email = SEEDED_PRESIDENT_EMAIL) {
  const res = await fetch(`${config.apiUrl}/auth/v1/token?grant_type=password`, {
    method: 'POST',
    headers: { apikey: config.anonKey, 'content-type': 'application/json' },
    body: JSON.stringify({ email, password: LOCAL_STACK_DEV_ONLY_PASSWORD }),
  }).catch((error) => fail(`Gateway not reachable at ${config.apiUrl}: ${error.message}`))
  const body = await res.json()
  if (!res.ok) fail(`Sign-in for ${email} failed: ${body.msg || res.status}`)
  const name = `sb-${new URL(config.apiUrl).hostname.split('.')[0]}-auth-token`
  const value = `base64-${Buffer.from(JSON.stringify(body)).toString('base64url')}`
  const chunkSize = 3180 // @supabase/ssr MAX_CHUNK_SIZE
  const cookies = value.length <= chunkSize
    ? [`${name}=${value}`]
    : Array.from({ length: Math.ceil(value.length / chunkSize) }, (_, i) => `${name}.${i}=${value.slice(i * chunkSize, (i + 1) * chunkSize)}`)
  console.log(cookies.join('; '))
}

async function reset() {
  await stop()
  if (existsSync(config.dir)) {
    if (!existsSync(join(config.dir, MARKER))) fail(`${config.dir} is not a local-stack directory; refusing to delete it.`)
    rmSync(config.dir, { recursive: true, force: true })
    log(`removed ${config.dir}`)
  }
  await start()
}

const [command = 'status', ...rest] = process.argv.slice(2)
try {
  switch (command) {
    case 'start': await start(); break
    case 'stop': await stop(); break
    case 'status': process.exitCode = printStatus() ? 0 : 3; break
    case 'reset': await reset(); break
    case 'env': printEnv(); break
    case 'apply':
      if (!postgresRunning()) fail('Postgres is not running; run `pnpm local:start` first.')
      apply({ force: rest.includes('--force') })
      break
    case 'session': await session(rest[0]); break
    case 'psql': {
      const result = spawnSync(pgBinary('psql'), psqlArgs(rest), { stdio: 'inherit' })
      process.exitCode = result.status ?? 1
      break
    }
    default:
      fail(`Unknown command "${command}". Use start, stop, status, reset, env, psql, apply or session.`)
  }
} catch (error) {
  fail(error.message)
}
