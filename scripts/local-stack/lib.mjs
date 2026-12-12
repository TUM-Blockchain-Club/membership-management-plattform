// Shared configuration and helpers for the local Supabase stand-in.
// LOCAL DEVELOPMENT ONLY: the secret and keys below are public and must never
// be used for anything but a throwaway local stack.
import { createHmac, timingSafeEqual } from 'node:crypto'
import { existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')

// Fixed, published, local-only HS256 secret. Same value in every instance so the
// anon/service keys are stable; it protects nothing.
export const LOCAL_STACK_DEV_ONLY_JWT_SECRET = 'local-stack-dev-only-jwt-secret-never-use-in-production'
// Password accepted by the auth stub's password grant for any member email.
export const LOCAL_STACK_DEV_ONLY_PASSWORD = 'local-stack-password'
export const SEEDED_PRESIDENT_MEMBER_ID = 1
export const SEEDED_PRESIDENT_EMAIL = 'alex.example@tum-blockchain.example'

const b64url = (input) => Buffer.from(input).toString('base64url')

export function signJwt(payload, secret = LOCAL_STACK_DEV_ONLY_JWT_SECRET) {
  const head = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))
  const body = b64url(JSON.stringify(payload))
  const sig = createHmac('sha256', secret).update(`${head}.${body}`).digest('base64url')
  return `${head}.${body}.${sig}`
}

// Returns the payload of a valid, unexpired HS256 token, otherwise null.
export function verifyJwt(token, secret = LOCAL_STACK_DEV_ONLY_JWT_SECRET) {
  if (typeof token !== 'string') return null
  const parts = token.split('.')
  if (parts.length !== 3) return null
  try {
    const header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'))
    if (header.alg !== 'HS256') return null
    const expected = createHmac('sha256', secret).update(`${parts[0]}.${parts[1]}`).digest()
    const actual = Buffer.from(parts[2], 'base64url')
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'))
    if (typeof payload.exp === 'number' && payload.exp < Math.floor(Date.now() / 1000)) return null
    return payload
  } catch {
    return null
  }
}

// Long-lived, deterministic API keys (iat 2023-11-14, exp 2100-01-01).
const apiKey = (role) => signJwt({ iss: 'supabase-local-stack', ref: 'local', role, iat: 1700000000, exp: 4102444800 })
export const ANON_KEY = apiKey('anon')
export const SERVICE_ROLE_KEY = apiKey('service_role')

const detectPgBin = () => {
  for (const version of ['17', '16']) {
    const dir = `/usr/lib/postgresql/${version}/bin`
    if (existsSync(join(dir, 'postgres'))) return dir
  }
  return null
}

export function loadConfig(env = process.env) {
  const dir = resolve(env.LOCAL_STACK_DIR?.trim() || join(REPO_ROOT, '.local-stack'))
  const base = Number(env.LOCAL_STACK_PORT_BASE?.trim() || 54320)
  if (!Number.isInteger(base) || base < 1024 || base > 65000) {
    throw new Error(`LOCAL_STACK_PORT_BASE must be an integer between 1024 and 65000 (got ${env.LOCAL_STACK_PORT_BASE})`)
  }
  const pgBin = env.PG_BIN?.trim() || detectPgBin()
  const ports = { gateway: base + 1, postgres: base + 2, postgrest: base + 3 }
  const apiUrl = `http://127.0.0.1:${ports.gateway}`
  return {
    dir,
    base,
    ports,
    pgBin,
    apiUrl,
    dataDir: join(dir, 'pgdata'),
    logDir: join(dir, 'logs'),
    runDir: join(dir, 'run'),
    storageDir: join(dir, 'storage'),
    databaseUrl: `postgresql://postgres:postgres@127.0.0.1:${ports.postgres}/postgres`,
    anonKey: ANON_KEY,
    serviceRoleKey: SERVICE_ROLE_KEY,
    jwtSecret: LOCAL_STACK_DEV_ONLY_JWT_SECRET,
  }
}

export function platformEnv(config, memberId = SEEDED_PRESIDENT_MEMBER_ID) {
  return {
    NEXT_PUBLIC_SUPABASE_URL: config.apiUrl,
    NEXT_PUBLIC_SUPABASE_ANON_KEY: config.anonKey,
    SUPABASE_SERVICE_ROLE_KEY: config.serviceRoleKey,
    DATABASE_URL: config.databaseUrl,
    DEV_AUTH_BYPASS: 'true',
    DEV_AUTH_BYPASS_MEMBER_ID: String(memberId),
  }
}

export function websiteEnv(config) {
  return { SUPABASE_URL: config.apiUrl, SUPABASE_ANON_KEY: config.anonKey }
}

export const toEnvFile = (vars) => Object.entries(vars).map(([k, v]) => `${k}=${v}`).join('\n') + '\n'
