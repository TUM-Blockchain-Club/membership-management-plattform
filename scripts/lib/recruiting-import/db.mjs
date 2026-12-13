// Runs the import SQL through psql. The connection URL is passed as libpq environment variables (so
// the password never appears in the process list) and the data goes in as one base64 line on stdin,
// read by `\copy ... from pstdin`. No value is ever concatenated into SQL text.
import { spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
export const IMPORT_SQL_PATH = join(here, 'import.sql')
export const CV_SQL_PATH = join(here, 'cv.sql')

export function findPsql() {
  const candidates = [
    process.env.PG_BIN && join(process.env.PG_BIN, 'psql'),
    '/usr/lib/postgresql/17/bin/psql',
    '/usr/lib/postgresql/16/bin/psql',
    '/usr/bin/psql',
  ].filter(Boolean)
  return candidates.find((path) => existsSync(path)) ?? 'psql'
}

/** postgresql://user:pass@host:port/db?sslmode=require&host=/socket/dir → libpq env vars. */
export function databaseUrlToEnv(databaseUrl) {
  let parsed
  // libpq allows an empty host (Unix socket, `?host=/dir`); WHATWG URL does not, so use a placeholder.
  const placeholder = 'unix-socket.invalid'
  const source = String(databaseUrl).replace(/^(postgres(?:ql)?:\/\/(?:[^/@]*@)?)(?=[/?]|$)/, `$1${placeholder}`)
  try {
    parsed = new URL(source)
  } catch {
    throw new Error('DATABASE_URL is not a valid postgresql:// URL')
  }
  if (!['postgres:', 'postgresql:'].includes(parsed.protocol)) throw new Error('DATABASE_URL must start with postgresql://')
  const env = {}
  if (parsed.hostname && parsed.hostname !== placeholder) env.PGHOST = decodeURIComponent(parsed.hostname)
  if (parsed.port) env.PGPORT = parsed.port
  if (parsed.username) env.PGUSER = decodeURIComponent(parsed.username)
  if (parsed.password) env.PGPASSWORD = decodeURIComponent(parsed.password)
  const database = decodeURIComponent(parsed.pathname.replace(/^\//, ''))
  if (database) env.PGDATABASE = database
  const params = {
    host: 'PGHOST', port: 'PGPORT', user: 'PGUSER', password: 'PGPASSWORD', dbname: 'PGDATABASE',
    sslmode: 'PGSSLMODE', sslrootcert: 'PGSSLROOTCERT', application_name: 'PGAPPNAME', options: 'PGOPTIONS',
  }
  for (const [key, value] of parsed.searchParams) {
    if (params[key]) env[params[key]] = value
  }
  env.PGAPPNAME ??= 'recruiting-import'
  return env
}

/** Runs a psql script file with `payload` (any JSON value) on stdin; returns the last output line parsed as JSON. */
export function runPsqlJson({ databaseUrl, scriptPath, payload, variables = {} }) {
  const args = ['-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-f', scriptPath]
  for (const [name, value] of Object.entries(variables)) args.push('-v', `${name}=${value}`)
  const env = { ...process.env, ...databaseUrlToEnv(databaseUrl) }
  delete env.DATABASE_URL
  return new Promise((resolve, reject) => {
    const child = spawn(findPsql(), args, { env, stdio: ['pipe', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk) => { stdout += chunk })
    child.stderr.on('data', (chunk) => { stderr += chunk })
    child.on('error', reject)
    child.on('close', (code) => {
      if (code !== 0) {
        reject(new Error(`psql failed (exit ${code}): ${stderr.trim().split('\n').slice(-3).join(' | ')}`))
        return
      }
      const line = stdout.trim().split('\n').filter(Boolean).at(-1)
      try {
        resolve(JSON.parse(line))
      } catch {
        reject(new Error(`Unexpected psql output: ${stderr.trim().slice(0, 300)}`))
      }
    })
    child.stdin.end(`${Buffer.from(JSON.stringify(payload), 'utf8').toString('base64')}\n`)
  })
}

export function readSql(path) {
  return readFileSync(path, 'utf8')
}
