import assert from 'node:assert/strict'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import test, { describe } from 'node:test'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const require = createRequire(import.meta.url)
const ts = require('typescript')

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

export const REPO_ROOT = path.resolve(__dirname, '../..')
export const PROVISIONING_ROOT = path.join(
  REPO_ROOT,
  'lib/server/access-provisioning',
)

const VALID_MODES = new Set(['automated', 'hybrid', 'manual'])
const VALID_IDENTITY_KEYS = new Set(['email', 'externalHandle'])
const VALID_STATUSES = new Set(['active', 'pending_invite', 'inactive'])
const ADAPTER_ID_REGEX = /^[a-z0-9][a-z0-9-]{1,63}$/
const SECRET_NAME_REGEX = /^[a-z0-9][a-z0-9._-]{1,127}$/

const RESOLVE_EXTENSIONS = ['.ts', '.mts', '.tsx', '.js', '.mjs', '.cjs', '.json']

function isFile(filePath) {
  try {
    return existsSync(filePath) && statSync(filePath).isFile()
  } catch {
    return false
  }
}

function resolveCandidateFile(basePath) {
  if (isFile(basePath)) {
    return basePath
  }
  for (const ext of RESOLVE_EXTENSIONS) {
    const candidate = `${basePath}${ext}`
    if (isFile(candidate)) {
      return candidate
    }
  }
  for (const ext of RESOLVE_EXTENSIONS) {
    const indexCandidate = path.join(basePath, `index${ext}`)
    if (isFile(indexCandidate)) {
      return indexCandidate
    }
  }
  return null
}

function resolveEntryPath(relPath) {
  if (path.isAbsolute(relPath)) {
    const resolved = resolveCandidateFile(relPath)
    if (resolved) return resolved
  }

  const fromProvisioningRoot = resolveCandidateFile(
    path.resolve(PROVISIONING_ROOT, relPath),
  )
  if (fromProvisioningRoot) {
    return fromProvisioningRoot
  }

  const fromRepoRoot = resolveCandidateFile(path.resolve(REPO_ROOT, relPath))
  if (fromRepoRoot) {
    return fromRepoRoot
  }

  throw new Error(
    `Unable to locate provisioning module "${relPath}" under ${PROVISIONING_ROOT} or ${REPO_ROOT}`,
  )
}

function lookupExtraDep(extraDeps, keys) {
  for (const key of keys) {
    if (key && Object.prototype.hasOwnProperty.call(extraDeps, key)) {
      return { found: true, value: extraDeps[key] }
    }
  }
  return { found: false, value: undefined }
}

/**
 * Transpile and execute a TypeScript module under `lib/server/access-provisioning/`
 * (or relative to the repo root), resolving internal relative `./` and `../`
 * TypeScript imports recursively within an isolated per-call module graph.
 *
 * `extraDeps` may contain:
 * - Module mocks keyed by specifier (e.g. `'../supabaseAdmin'`, `'@/lib/server/supabaseAdmin'`,
 *   or repo-relative path `'lib/server/supabaseAdmin.ts'`)
 * - Optional `fetch` function to inject as the module-scoped `fetch`
 * - Optional `globals` object to inject extra module-scoped globals
 */
export function loadProvisioningModule(relPath, extraDeps = {}) {
  const entryFile = resolveEntryPath(relPath)
  const moduleCache = new Map()

  const injectedGlobals = {
    ...(extraDeps && typeof extraDeps.globals === 'object' && extraDeps.globals
      ? extraDeps.globals
      : {}),
  }
  if (typeof extraDeps.fetch === 'function' && !('fetch' in injectedGlobals)) {
    injectedGlobals.fetch = extraDeps.fetch
  }

  const extraGlobalNames = Object.keys(injectedGlobals)
  const extraGlobalValues = extraGlobalNames.map((name) => injectedGlobals[name])

  function loadFile(absFilePath) {
    const normalizedPath = path.resolve(absFilePath)
    if (moduleCache.has(normalizedPath)) {
      return moduleCache.get(normalizedPath).exports
    }

    if (normalizedPath.endsWith('.json')) {
      const parsed = JSON.parse(readFileSync(normalizedPath, 'utf8'))
      moduleCache.set(normalizedPath, { exports: parsed })
      return parsed
    }

    const source = readFileSync(normalizedPath, 'utf8')
    const transpiled = ts.transpileModule(source, {
      fileName: normalizedPath,
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        esModuleInterop: true,
      },
    }).outputText

    const moduleObj = { exports: {} }
    moduleCache.set(normalizedPath, moduleObj)

    const localRequire = (specifier) => {
      const directMock = lookupExtraDep(extraDeps, [specifier])
      if (directMock.found) {
        return directMock.value
      }

      const isAlias = specifier.startsWith('@/')
      const isRelative =
        specifier.startsWith('./') || specifier.startsWith('../')

      if (isAlias || isRelative) {
        const basePath = isAlias
          ? path.resolve(REPO_ROOT, specifier.slice(2))
          : path.resolve(path.dirname(normalizedPath), specifier)
        const resolved = resolveCandidateFile(basePath)

        const candidateMockKeys = []
        if (resolved) {
          const repoRel = path
            .relative(REPO_ROOT, resolved)
            .split(path.sep)
            .join('/')
          const repoRelNoExt = repoRel.replace(/\.[^.]+$/, '')
          const provRel = path
            .relative(PROVISIONING_ROOT, resolved)
            .split(path.sep)
            .join('/')
          candidateMockKeys.push(
            resolved,
            repoRel,
            repoRelNoExt,
            `@/${repoRel}`,
            `@/${repoRelNoExt}`,
            provRel,
          )
        }

        const resolvedMock = lookupExtraDep(extraDeps, candidateMockKeys)
        if (resolvedMock.found) {
          return resolvedMock.value
        }

        if (!resolved) {
          throw new Error(
            `Cannot resolve module "${specifier}" imported from "${normalizedPath}"`,
          )
        }

        return loadFile(resolved)
      }

      // lib/server modules import 'server-only', which throws outside a Next.js server build.
      if (specifier === 'server-only') return {}
      return require(specifier)
    }

    const paramList = [
      'exports',
      'require',
      'module',
      '__filename',
      '__dirname',
      ...extraGlobalNames,
    ].join(', ')

    const wrapper = `(function(${paramList}) {\n${transpiled}\n})`
    const compiledFn = vm.runInThisContext(wrapper, {
      filename: normalizedPath,
    })

    compiledFn(
      moduleObj.exports,
      localRequire,
      moduleObj,
      normalizedPath,
      path.dirname(normalizedPath),
      ...extraGlobalValues,
    )

    return moduleObj.exports
  }

  return loadFile(entryFile)
}

function assertValidActualAccessRecord(record, index) {
  assert.equal(
    typeof record,
    'object',
    `ActualAccessRecord[${index}] must be an object`,
  )
  assert.notEqual(record, null, `ActualAccessRecord[${index}] must not be null`)
  assert.equal(
    typeof record.externalId,
    'string',
    `ActualAccessRecord[${index}].externalId must be a string`,
  )
  assert.ok(
    record.externalId.trim().length > 0,
    `ActualAccessRecord[${index}].externalId must be non-empty`,
  )
  assert.equal(
    typeof record.role,
    'string',
    `ActualAccessRecord[${index}].role must be a string`,
  )
  assert.ok(
    record.role.trim().length > 0,
    `ActualAccessRecord[${index}].role must be non-empty`,
  )
  assert.ok(
    VALID_STATUSES.has(record.status),
    `ActualAccessRecord[${index}].status "${record.status}" must be active | pending_invite | inactive`,
  )
  if (record.email !== undefined) {
    assert.equal(
      typeof record.email,
      'string',
      `ActualAccessRecord[${index}].email must be a string when defined`,
    )
  }
  if (record.externalHandle !== undefined) {
    assert.equal(
      typeof record.externalHandle,
      'string',
      `ActualAccessRecord[${index}].externalHandle must be a string when defined`,
    )
  }
}

function assertValidDiffItems(items, expectedAction, bucketName) {
  assert.ok(Array.isArray(items), `diff.${bucketName} must be an array`)
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i]
    assert.equal(
      item.action,
      expectedAction,
      `diff.${bucketName}[${i}].action must be "${expectedAction}"`,
    )
    assert.equal(
      typeof item.identifier,
      'string',
      `diff.${bucketName}[${i}].identifier must be a string`,
    )
    assert.ok(
      item.identifier.trim().length > 0,
      `diff.${bucketName}[${i}].identifier must be non-empty`,
    )
    assert.equal(
      typeof item.reason,
      'string',
      `diff.${bucketName}[${i}].reason must be a string`,
    )
    assert.ok(
      item.reason.trim().length > 0,
      `diff.${bucketName}[${i}].reason must be non-empty`,
    )
  }
}

function assertValidAccessDiff(diff, expectedAdapterId) {
  assert.equal(typeof diff, 'object', 'AccessDiff must be an object')
  assert.notEqual(diff, null, 'AccessDiff must not be null')
  assert.equal(diff.adapterId, expectedAdapterId)
  assert.equal(typeof diff.generatedAt, 'string')
  assert.ok(
    !Number.isNaN(Date.parse(diff.generatedAt)),
    `diff.generatedAt "${diff.generatedAt}" must be a valid ISO timestamp`,
  )
  assertValidDiffItems(diff.toGrant, 'grant', 'toGrant')
  assertValidDiffItems(diff.toRevoke, 'revoke', 'toRevoke')
  assertValidDiffItems(diff.toUpdate, 'update', 'toUpdate')
  assertValidDiffItems(diff.manualTasks, 'manual_task', 'manualTasks')
  assert.equal(typeof diff.unchangedCount, 'number')
  assert.ok(diff.unchangedCount >= 0, 'diff.unchangedCount must be >= 0')
  assert.ok(
    Array.isArray(diff.unmappedIdentities),
    'diff.unmappedIdentities must be an array',
  )
  assert.ok(
    Array.isArray(diff.protectedSkipped),
    'diff.protectedSkipped must be an array',
  )
}

function buildMatchingDesired(actualRecords, identityKey) {
  const seen = new Set()
  const matching = []

  for (const record of actualRecords) {
    if (record.status === 'inactive') {
      continue
    }
    const rawId =
      identityKey === 'email'
        ? (record.email ?? record.externalId)
        : (record.externalHandle ?? record.externalId)
    const normalized = String(rawId ?? '').trim().toLowerCase()
    if (!normalized || seen.has(normalized)) {
      continue
    }
    seen.add(normalized)

    matching.push({
      memberId: matching.length + 1,
      email: record.email ?? `${record.externalId}@example.invalid`,
      ...(identityKey === 'externalHandle'
        ? { externalHandle: record.externalHandle ?? record.externalId }
        : record.externalHandle
          ? { externalHandle: record.externalHandle }
          : {}),
      targetRole: record.role,
    })
  }

  return matching
}

/**
 * Reusable `node:test` contract suite that any AccessAdapter test file can invoke
 * with a single function call to verify metadata, read-only listing, dry-run diff
 * shape & non-mutation, idempotency, and empty-batch safety.
 */
export function runAdapterContractTests({
  name,
  createAdapter,
  createContext,
  sampleDesired = [],
  sampleActual = [],
  expectManualOnly = false,
  assertNoMutations,
}) {
  assert.equal(typeof name, 'string', 'name must be a string')
  assert.equal(
    typeof createAdapter,
    'function',
    'createAdapter must be a function',
  )
  assert.equal(
    typeof createContext,
    'function',
    'createContext must be a function',
  )

  describe(`${name} — AccessAdapter contract`, () => {
    test('exposes valid metadata, slug id, mode, identityKey, secrets, and capabilities', async () => {
      const adapter = await createAdapter()

      assert.equal(typeof adapter.id, 'string')
      assert.ok(
        ADAPTER_ID_REGEX.test(adapter.id),
        `adapter.id "${adapter.id}" must match ${ADAPTER_ID_REGEX.source}`,
      )
      assert.equal(typeof adapter.displayName, 'string')
      assert.ok(
        adapter.displayName.trim().length > 0,
        'adapter.displayName must be non-empty',
      )
      assert.ok(
        VALID_MODES.has(adapter.mode),
        `adapter.mode "${adapter.mode}" must be automated | hybrid | manual`,
      )
      assert.ok(
        VALID_IDENTITY_KEYS.has(adapter.identityKey),
        `adapter.identityKey "${adapter.identityKey}" must be email | externalHandle`,
      )

      assert.ok(
        Array.isArray(adapter.requiredSecrets),
        'adapter.requiredSecrets must be an array',
      )
      for (const secret of adapter.requiredSecrets) {
        assert.ok(
          SECRET_NAME_REGEX.test(secret.name),
          `requiredSecret.name "${secret.name}" must match ${SECRET_NAME_REGEX.source}`,
        )
        assert.equal(typeof secret.description, 'string')
        assert.ok(secret.description.trim().length > 0)
      }

      assert.equal(typeof adapter.capabilities, 'object')
      assert.notEqual(adapter.capabilities, null)
      for (const flag of [
        'canList',
        'canGrant',
        'canRevoke',
        'canUpdateRole',
        'supportsDryRun',
      ]) {
        assert.equal(
          typeof adapter.capabilities[flag],
          'boolean',
          `adapter.capabilities.${flag} must be a boolean`,
        )
      }
      assert.equal(
        adapter.capabilities.supportsDryRun,
        true,
        'all adapters must support dryRun',
      )

      assert.ok(Array.isArray(adapter.roles), 'adapter.roles must be an array')
      const roleIds = new Set()
      for (const role of adapter.roles) {
        assert.equal(typeof role.id, 'string')
        assert.ok(role.id.trim() === role.id && role.id.length > 0, 'role.id must be trimmed and non-empty')
        assert.equal(typeof role.label, 'string')
        assert.ok(role.label.trim().length > 0, 'role.label must be non-empty')
        assert.equal(typeof role.privileged, 'boolean', 'role.privileged must be a boolean')
        assert.ok(!roleIds.has(role.id.toLowerCase()), `duplicate role "${role.id}"`)
        roleIds.add(role.id.toLowerCase())
      }

      if (expectManualOnly) {
        assert.equal(adapter.capabilities.canGrant, false)
        assert.equal(adapter.capabilities.canRevoke, false)
        assert.notEqual(adapter.mode, 'automated')
      }

      assert.equal(typeof adapter.listAccess, 'function')
      assert.equal(typeof adapter.dryRunDiff, 'function')
      assert.equal(typeof adapter.grantAccess, 'function')
      assert.equal(typeof adapter.revokeAccess, 'function')
      if (adapter.healthCheck !== undefined) {
        assert.equal(typeof adapter.healthCheck, 'function')
      }
    })

    test('listAccess(ctx) resolves to an array of valid ActualAccessRecord objects', async () => {
      const adapter = await createAdapter()
      const ctx = await createContext({ actual: sampleActual, dryRun: true })
      const records = await adapter.listAccess(ctx)

      assert.ok(Array.isArray(records), 'listAccess must resolve to an array')
      records.forEach((record, index) =>
        assertValidActualAccessRecord(record, index),
      )

      if (adapter.capabilities.canList && Array.isArray(sampleActual)) {
        assert.equal(records.length, sampleActual.length)
      }
    })

    test('dryRunDiff(sampleDesired, ctx) returns a well-formed AccessDiff without mutating external state', async () => {
      const adapter = await createAdapter()
      const ctx = await createContext({ actual: sampleActual, dryRun: true })

      const before = await adapter.listAccess(ctx)
      const diff = await adapter.dryRunDiff(sampleDesired, ctx)
      const after = await adapter.listAccess(ctx)

      assertValidAccessDiff(diff, adapter.id)
      assert.deepEqual(
        after,
        before,
        'dryRunDiff must not mutate external state observable via listAccess',
      )

      if (expectManualOnly) {
        assert.equal(diff.toGrant.length, 0)
        assert.equal(diff.toRevoke.length, 0)
        assert.equal(diff.toUpdate.length, 0)
      }

      if (typeof assertNoMutations === 'function') {
        await assertNoMutations()
      }
    })

    test('dryRunDiff is idempotent when desired matches actual', async () => {
      const adapter = await createAdapter()
      const ctx = await createContext({ actual: sampleActual, dryRun: true })
      const currentActual = await adapter.listAccess(ctx)
      const matchingDesired = buildMatchingDesired(
        currentActual,
        adapter.identityKey,
      )

      const diff = await adapter.dryRunDiff(matchingDesired, ctx)

      assertValidAccessDiff(diff, adapter.id)
      assert.deepEqual(diff.toGrant, [])
      assert.deepEqual(diff.toRevoke, [])
      assert.deepEqual(diff.toUpdate, [])
      assert.deepEqual(diff.manualTasks, [])
      assert.equal(diff.unchangedCount, matchingDesired.length)
    })

    test('grantAccess([], ctx) and revokeAccess([], ctx) handle empty batches cleanly', async () => {
      const adapter = await createAdapter()
      const ctx = await createContext({ actual: sampleActual, dryRun: false })

      const before = await adapter.listAccess(ctx)
      const grantResults = await adapter.grantAccess([], ctx)
      const revokeResults = await adapter.revokeAccess([], ctx)
      const after = await adapter.listAccess(ctx)

      assert.deepEqual(grantResults, [])
      assert.deepEqual(revokeResults, [])
      assert.deepEqual(after, before)
    })
  })
}
