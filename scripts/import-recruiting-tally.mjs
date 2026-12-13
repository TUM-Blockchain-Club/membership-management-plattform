#!/usr/bin/env node
// Imports a recruiting semester from the Tally export and the board tracker.
// See docs/architecture/recruiting.md ("Importing a semester") for the procedure.
//
//   pnpm exec node scripts/import-recruiting-tally.mjs \
//     --csv imports/wise-2026-27-tally.csv --tracker imports/wise-2026-27-tracker.xlsx \
//     --owners imports/wise-2026-27-owners.local.json --cycle wise-2026-27 \
//     --name "Winter semester 2026/27" --actor 1 [--cvs-dir <dir>] [--dry-run] [--database-url <url>]
//
// Output contains counts only. `--show-rows` additionally lists Tally submission ids per warning.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { parseCliInstant } from './lib/recruiting-import/normalize.mjs'
import { createStorageUploader } from './lib/recruiting-import/cvs.mjs'
import { formatReport, runImport } from './lib/recruiting-import/run.mjs'

const USAGE = `Usage: node scripts/import-recruiting-tally.mjs --csv <path> [--tracker <path.xlsx>] [--owners <path.json>]
  --cycle <id> --name <name> [--opens-at ISO] [--closes-at ISO] [--screening-due-at ISO]
  [--actor <member id>] [--cvs-dir <dir>] [--csv-timezone UTC|Europe/Berlin] [--dry-run] [--show-rows] [--json]
  [--database-url <url>]   (default: DATABASE_URL)
CV upload (--cvs-dir) also needs NEXT_PUBLIC_SUPABASE_URL (or SUPABASE_URL) and SUPABASE_SERVICE_ROLE_KEY.`

const FLAGS = new Set(['dry-run', 'show-rows', 'json', 'help'])

function parseArgs(argv) {
  const args = {}
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (!arg.startsWith('--')) throw new Error(`Unexpected argument: ${arg}`)
    const [rawKey, inline] = arg.slice(2).split(/=(.*)/s)
    if (FLAGS.has(rawKey)) {
      args[rawKey] = true
      continue
    }
    const value = inline ?? argv[index + 1]
    if (value === undefined || (inline === undefined && value.startsWith('--'))) throw new Error(`Missing value for --${rawKey}`)
    if (inline === undefined) index += 1
    args[rawKey] = value
  }
  return args
}

function loadEnvFile(path) {
  try {
    for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
      const trimmed = line.trim()
      if (!trimmed || trimmed.startsWith('#') || !trimmed.includes('=')) continue
      const [key, ...rest] = trimmed.split('=')
      if (!process.env[key]) process.env[key] = rest.join('=').replace(/^['"]|['"]$/g, '')
    }
  } catch {
    // Optional.
  }
}

function instant(args, key) {
  if (!args[key]) return undefined
  const value = parseCliInstant(args[key])
  if (!value) throw new Error(`--${key} is not a valid date/time`)
  return value
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  if (args.help) {
    console.log(USAGE)
    return
  }
  for (const key of ['csv', 'cycle', 'name']) if (!args[key]) throw new Error(`--${key} is required\n${USAGE}`)
  if (!/^(wise|sose)-[0-9]{4}(-[0-9]{2})?$/.test(args.cycle)) throw new Error('--cycle must look like wise-2026-27 or sose-2027')
  if (args['csv-timezone'] && !['UTC', 'Europe/Berlin'].includes(args['csv-timezone'])) throw new Error('--csv-timezone must be UTC or Europe/Berlin')
  const actor = args.actor === undefined ? null : Number(args.actor)
  if (actor !== null && (!Number.isInteger(actor) || actor <= 0)) throw new Error('--actor must be a member id')

  loadEnvFile(resolve(process.cwd(), '.env.local'))
  const databaseUrl = args['database-url'] ?? process.env.DATABASE_URL ?? null

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL ?? process.env.SUPABASE_URL
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY
  const uploadCv = args['cvs-dir'] && !args['dry-run'] && supabaseUrl && serviceRoleKey
    ? await createStorageUploader({ supabaseUrl, serviceRoleKey })
    : undefined

  const report = await runImport({
    csvPath: resolve(args.csv),
    trackerPath: args.tracker ? resolve(args.tracker) : null,
    ownersPath: args.owners ? resolve(args.owners) : null,
    cvsDir: args['cvs-dir'] ? resolve(args['cvs-dir']) : null,
    cycle: {
      id: args.cycle,
      name: args.name,
      opensAt: instant(args, 'opens-at'),
      closesAt: instant(args, 'closes-at'),
      screeningDueAt: instant(args, 'screening-due-at'),
    },
    actor,
    csvTimeZone: args['csv-timezone'] ?? 'UTC',
    dryRun: Boolean(args['dry-run']),
    databaseUrl,
  }, { uploadCv })

  if (args.json) {
    const { warningRefs, ...rest } = report
    console.log(JSON.stringify(args['show-rows'] ? report : rest, null, 2))
    void warningRefs
  } else {
    console.log(formatReport(report, { showRefs: Boolean(args['show-rows']) }))
  }
}

main().catch((error) => {
  console.error(`import-recruiting-tally: ${error.message}`)
  process.exit(1)
})
