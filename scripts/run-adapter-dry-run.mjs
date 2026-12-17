#!/usr/bin/env node
/**
 * Local read-only dry-run CLI for TBC's Central Access Provisioning Engine.
 *
 * Lets any contributor inspect registered adapters and execute `dryRunDiff`
 * locally without running the Next.js admin UI. Never calls `grantAccess`
 * or `revokeAccess`.
 */

import { existsSync, readFileSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const require = createRequire(import.meta.url)
const ts = require('typescript')

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const REPO_ROOT = path.resolve(__dirname, '..')
const PROVISIONING_INDEX = path.join(
  REPO_ROOT,
  'lib/server/access-provisioning/index.ts',
)

const RESOLVE_EXTENSIONS = ['.ts', '.mts', '.tsx', '.js', '.mjs', '.cjs', '.json']

function isFile(filePath) {
  try {
    return existsSync(filePath) && statSync(filePath).isFile()
  } catch {
    return false
  }
}

function resolveCandidateFile(basePath) {
  if (isFile(basePath)) return basePath
  for (const ext of RESOLVE_EXTENSIONS) {
    const candidate = `${basePath}${ext}`
    if (isFile(candidate)) return candidate
  }
  for (const ext of RESOLVE_EXTENSIONS) {
    const indexCandidate = path.join(basePath, `index${ext}`)
    if (isFile(indexCandidate)) return indexCandidate
  }
  return null
}

function loadTsModule(entryFile) {
  const cache = new Map()

  function loadFile(absFilePath) {
    const normalized = path.resolve(absFilePath)
    if (cache.has(normalized)) {
      return cache.get(normalized).exports
    }

    if (normalized.endsWith('.json')) {
      const parsed = JSON.parse(readFileSync(normalized, 'utf8'))
      cache.set(normalized, { exports: parsed })
      return parsed
    }

    const source = readFileSync(normalized, 'utf8')
    const transpiled = ts.transpileModule(source, {
      fileName: normalized,
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        esModuleInterop: true,
      },
    }).outputText

    const moduleObj = { exports: {} }
    cache.set(normalized, moduleObj)

    const localRequire = (specifier) => {
      const isAlias = specifier.startsWith('@/')
      const isRelative =
        specifier.startsWith('./') || specifier.startsWith('../')

      if (isAlias || isRelative) {
        const basePath = isAlias
          ? path.resolve(REPO_ROOT, specifier.slice(2))
          : path.resolve(path.dirname(normalized), specifier)
        const resolved = resolveCandidateFile(basePath)
        if (!resolved) {
          throw new Error(
            `Cannot resolve module "${specifier}" imported from "${normalized}"`,
          )
        }
        return loadFile(resolved)
      }

      // lib/server modules import 'server-only', which throws outside a Next.js server build.
      if (specifier === 'server-only') return {}
      return require(specifier)
    }

    const wrapper = `(function(exports, require, module, __filename, __dirname) {\n${transpiled}\n})`
    const compiledFn = vm.runInThisContext(wrapper, { filename: normalized })
    compiledFn(
      moduleObj.exports,
      localRequire,
      moduleObj,
      normalized,
      path.dirname(normalized),
    )

    return moduleObj.exports
  }

  return loadFile(entryFile)
}

function printHelp(stream = process.stdout) {
  stream.write(
    [
      'Usage: node scripts/run-adapter-dry-run.mjs [options]',
      '',
      'Read-only dry-run runner for TBC Central Access Provisioning adapters.',
      'Never calls grantAccess() or revokeAccess().',
      '',
      'Options:',
      '  --list                 List all registered adapters (id, displayName, mode, requiredSecrets)',
      '  --adapter=<id>         Run dryRunDiff() for the specified registered adapter',
      '  --desired=<json-file>  Path to a JSON file containing DesiredEntitlement[] (defaults to [])',
      '  --json                 With --list, output adapter metadata as JSON',
      '  -h, --help             Show this help message',
      '',
      'Examples:',
      '  node scripts/run-adapter-dry-run.mjs --list',
      '  node scripts/run-adapter-dry-run.mjs --adapter=manual-task',
      '  node scripts/run-adapter-dry-run.mjs --adapter=manual-task --desired=desired.json',
      '',
    ].join('\n'),
  )
}

function parseArgs(argv) {
  const parsed = {
    help: false,
    list: false,
    json: false,
    adapter: null,
    desired: null,
  }

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--help' || arg === '-h') {
      parsed.help = true
    } else if (arg === '--list') {
      parsed.list = true
    } else if (arg === '--json') {
      parsed.json = true
    } else if (arg.startsWith('--adapter=')) {
      parsed.adapter = arg.slice('--adapter='.length).trim()
    } else if (arg === '--adapter') {
      const next = argv[i + 1]
      if (!next || next.startsWith('-')) {
        throw new Error('Missing value for --adapter')
      }
      parsed.adapter = next.trim()
      i += 1
    } else if (arg.startsWith('--desired=')) {
      parsed.desired = arg.slice('--desired='.length).trim()
    } else if (arg === '--desired') {
      const next = argv[i + 1]
      if (!next || next.startsWith('-')) {
        throw new Error('Missing value for --desired')
      }
      parsed.desired = next.trim()
      i += 1
    } else {
      throw new Error(`Unknown option: ${arg}`)
    }
  }

  return parsed
}

function loadDesiredFile(filePath) {
  if (!filePath) {
    return []
  }

  const resolvedPath = path.resolve(process.cwd(), filePath)
  if (!isFile(resolvedPath)) {
    throw new Error(`Desired entitlements file not found: ${resolvedPath}`)
  }

  const raw = readFileSync(resolvedPath, 'utf8')
  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch (err) {
    throw new Error(
      `Failed to parse JSON in ${resolvedPath}: ${err instanceof Error ? err.message : String(err)}`,
    )
  }

  if (!Array.isArray(parsed)) {
    throw new Error(
      `Expected ${resolvedPath} to contain a JSON array of DesiredEntitlement objects`,
    )
  }

  return parsed
}

function formatSecretList(requiredSecrets) {
  if (!requiredSecrets || requiredSecrets.length === 0) {
    return 'none'
  }
  return requiredSecrets
    .map((s) => {
      const envHint = s.envVar ? ` (${s.envVar})` : ''
      const optionalTag = s.required === false ? ' [optional]' : ''
      return `${s.name}${envHint}${optionalTag}`
    })
    .join(', ')
}

async function main() {
  let args
  try {
    args = parseArgs(process.argv.slice(2))
  } catch (err) {
    process.stderr.write(
      `Error: ${err instanceof Error ? err.message : String(err)}\n\n`,
    )
    printHelp(process.stderr)
    process.exitCode = 1
    return
  }

  if (args.help) {
    printHelp(process.stdout)
    return
  }

  if (!args.list && !args.adapter) {
    process.stderr.write('Error: Specify --list or --adapter=<id>.\n\n')
    printHelp(process.stderr)
    process.exitCode = 1
    return
  }

  const provisioning = loadTsModule(PROVISIONING_INDEX)
  const {
    defaultAdapterRegistry,
    createSupabaseVaultSecretProvider,
    validateAdapterSecrets,
    secretNameToEnvVar,
  } = provisioning

  if (args.list) {
    const adapters = defaultAdapterRegistry.listMetadata()
    if (args.json) {
      process.stdout.write(`${JSON.stringify(adapters, null, 2)}\n`)
      return
    }

    process.stdout.write(
      `Registered access provisioning adapters (${adapters.length}):\n`,
    )
    for (const adapter of adapters) {
      process.stdout.write(
        `- ${adapter.id} | ${adapter.displayName} | mode=${adapter.mode} | requiredSecrets=${formatSecretList(adapter.requiredSecrets)}\n`,
      )
    }
    return
  }

  const adapter = defaultAdapterRegistry.get(args.adapter)
  if (!adapter) {
    const available = defaultAdapterRegistry
      .listMetadata()
      .map((a) => a.id)
      .join(', ')
    process.stderr.write(
      `Error: Unknown adapter "${args.adapter}". Available adapters: ${available || 'none'}\n`,
    )
    process.exitCode = 1
    return
  }

  let desired
  try {
    desired = loadDesiredFile(args.desired)
  } catch (err) {
    process.stderr.write(
      `Error: ${err instanceof Error ? err.message : String(err)}\n`,
    )
    process.exitCode = 1
    return
  }

  const secrets = createSupabaseVaultSecretProvider()
  const validation = await validateAdapterSecrets(adapter, secrets)
  if (!validation.ok) {
    process.stderr.write(
      `Error: Missing required secrets for adapter "${adapter.id}":\n`,
    )
    for (const secret of validation.missing) {
      const envHint = secret.envVar ?? secretNameToEnvVar(secret.name)
      process.stderr.write(
        `  - ${secret.name} (env: ${envHint}): ${secret.description}\n`,
      )
    }
    process.exitCode = 1
    return
  }

  const logger = {
    info: (msg, meta) =>
      process.stderr.write(
        `[info] ${msg}${meta ? ` ${JSON.stringify(meta)}` : ''}\n`,
      ),
    warn: (msg, meta) =>
      process.stderr.write(
        `[warn] ${msg}${meta ? ` ${JSON.stringify(meta)}` : ''}\n`,
      ),
    error: (msg, meta) =>
      process.stderr.write(
        `[error] ${msg}${meta ? ` ${JSON.stringify(meta)}` : ''}\n`,
      ),
  }

  // Strictly read-only: only dryRunDiff() is ever invoked.
  const diff = await adapter.dryRunDiff(desired, {
    secrets,
    dryRun: true,
    logger,
  })

  process.stdout.write(`${JSON.stringify(diff, null, 2)}\n`)
}

main().catch((err) => {
  process.stderr.write(
    `Error: ${err instanceof Error ? err.message : String(err)}\n`,
  )
  process.exitCode = 1
})
