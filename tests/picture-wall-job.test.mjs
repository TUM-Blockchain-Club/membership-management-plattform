import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'
import { load } from './helpers/load-ts-module.mjs'

// The job module runs for real. Only its boundaries are replaced: Supabase (an in-memory fake), the image
// pipeline and the OpenAI client (the pipeline itself is covered by tests/picture-wall.spec.ts).

// Objects built inside the module's vm context have another Object.prototype: compare them as plain data.
const same = (actual, expected) => assert.deepStrictEqual(JSON.parse(JSON.stringify(actual)), expected)

const SUPABASE = 'https://x.supabase.co'
const publicUrl = (name) => `${SUPABASE}/storage/v1/object/public/member-pictures/${name}`
const hex = (text) => '\\x' + Buffer.from(text).toString('hex')
const decodeHex = (value) =>
  typeof value === 'string' && value.startsWith('\\x') ? Buffer.from(value.slice(2), 'hex').toString() : value

class PictureRejectedError extends Error {
  constructor(reason, metrics, costUsd = 0) {
    super(reason)
    this.reason = reason
    this.metrics = metrics
    this.costUsd = costUsd
  }
}
class PictureSkippedError extends Error {
  constructor(reason) {
    super(reason)
    this.reason = reason
  }
}
class PictureWallInputError extends Error {}
class OpenAiSpendLimitError extends Error {}

/** A tiny query builder over arrays of rows: just what the job uses. */
function createFakeAdmin({ members, files }) {
  const tables = { members_main: members, member_picture_jobs: [] }
  const uploads = []
  const removed = []
  let jobCounter = 0

  const query = (tableName) => {
    const rows = tables[tableName]
    const filters = []
    let action = 'select'
    let patch
    let inserted
    let head = false
    let wantCount = false
    let limit = Infinity
    let wantSelect = false
    const matches = (row) => filters.every((f) => f(row))
    const api = {
      select(_columns, options = {}) {
        wantSelect = true
        head = Boolean(options.head)
        wantCount = options.count === 'exact'
        return api
      },
      update(value) {
        action = 'update'
        patch = value
        return api
      },
      insert(value) {
        action = 'insert'
        inserted = value
        return api
      },
      eq(key, value) {
        filters.push((row) => row[key] === value)
        return api
      },
      neq(key, value) {
        filters.push((row) => row[key] !== value)
        return api
      },
      gte(key, value) {
        filters.push((row) => row[key] >= value)
        return api
      },
      lt(key, value) {
        filters.push((row) => row[key] < value)
        return api
      },
      limit(n) {
        limit = n
        return api
      },
      async maybeSingle() {
        const out = await api.then((r) => r)
        return { data: out.data?.[0] ?? null, error: out.error }
      },
      async single() {
        const out = await api.then((r) => r)
        return { data: out.data?.[0] ?? null, error: out.error }
      },
      then(resolve, reject) {
        try {
          if (action === 'insert') {
            if (
              tableName === 'member_picture_jobs' &&
              rows.some((r) => r.member_id === inserted.member_id && r.status === 'processing')
            ) {
              return Promise.resolve({ data: null, error: { code: '23505', message: 'duplicate key' } }).then(
                resolve,
                reject,
              )
            }
            const row = { id: `job-${++jobCounter}`, created_at: new Date().toISOString(), cost_usd: 0, ...inserted }
            rows.push(row)
            return Promise.resolve({ data: [row], error: null }).then(resolve, reject)
          }
          const hit = rows.filter(matches)
          if (action === 'update') {
            for (const row of hit) Object.assign(row, patch)
            return Promise.resolve({ data: wantSelect ? hit.map((r) => ({ id: r.id })) : null, error: null }).then(
              resolve,
              reject,
            )
          }
          const data = head ? null : hit.slice(0, limit).map((r) => ({ ...r }))
          return Promise.resolve({ data, count: wantCount ? hit.length : null, error: null }).then(resolve, reject)
        } catch (error) {
          return Promise.reject(error).catch(reject)
        }
      },
    }
    return api
  }

  return {
    tables,
    uploads,
    removed,
    from: query,
    storage: {
      from: () => ({
        download: async (name) =>
          files[name]
            ? {
                data: {
                  arrayBuffer: async () =>
                    files[name].buffer.slice(files[name].byteOffset, files[name].byteOffset + files[name].byteLength),
                },
                error: null,
              }
            : { data: null, error: { message: 'not found' } },
        upload: async (name, bytes, options) => {
          uploads.push({ name, bytes, options })
          return { error: null }
        },
        getPublicUrl: (name) => ({ data: { publicUrl: publicUrl(name) } }),
        remove: async (names) => {
          removed.push(...names)
          return { error: null }
        },
      }),
    },
  }
}

function setup({ pictureName = '7.jpg', render } = {}) {
  process.env.OPENAI_API_KEY = 'sk-proj-TESTONLY1234567890'
  process.env.NEXT_PUBLIC_SUPABASE_URL = SUPABASE
  delete process.env.PICTURE_WALL_ENABLED
  const original = Buffer.from('original-bytes')
  const admin = createFakeAdmin({
    members: [{ id: 7, Picture: hex(publicUrl(`${pictureName}?t=1`)) }],
    files: { [pictureName]: original },
  })
  const calls = { render: 0 }
  const storagePath = load('lib/server/picture-wall/storagePath.ts', {})
  const job = load('lib/server/picture-wall/job.ts', {
    'server-only': {},
    'node:crypto': { createHash },
    '@supabase/supabase-js': {},
    '@/lib/memberUtils': { getPictureUrl: decodeHex },
    './imaging': { PictureWallInputError },
    './openai': {
      OpenAiSpendLimitError,
      createWallEditRequest: () => async () => ({ png: new Uint8Array(), costUsd: 0.033 }),
      redactSecrets: (text) => text.replace(/sk-[A-Za-z0-9_-]+/g, 'sk-…'),
    },
    './pipeline': {
      PictureRejectedError,
      PictureSkippedError,
      renderWallPicture: async (bytes, edit) => {
        calls.render++
        return (
          render ??
          (async () => {
            await edit(new Uint8Array())
            return {
              jpeg: Buffer.from('wall-jpeg'),
              width: 600,
              height: 600,
              metrics: { personShare: 0.4, drift: 5 },
              costUsd: 0.033,
            }
          })
        )(bytes, edit, admin)
      },
    },
    './storagePath': storagePath,
  })
  return { admin, job, calls, original }
}

const claim = async (job, admin, memberId = 7) => job.claimPictureWallJob(admin, memberId)
const jobRow = (admin, index = 0) => admin.tables.member_picture_jobs[index]

test('without an OpenAI key (or when switched off) nothing is claimed', async () => {
  const { admin, job } = setup()
  delete process.env.OPENAI_API_KEY
  same(await claim(job, admin), { blocked: 'disabled' })
  process.env.OPENAI_API_KEY = 'sk-test'
  process.env.PICTURE_WALL_ENABLED = 'false'
  same(await claim(job, admin), { blocked: 'disabled' })
  assert.equal(admin.tables.member_picture_jobs.length, 0)
})

test('only one run per member at a time, and a crashed run stops blocking after ten minutes', async () => {
  const { admin, job } = setup()
  const first = await claim(job, admin)
  assert.ok(first.jobId)
  same(await claim(job, admin), { blocked: 'busy' })
  jobRow(admin).created_at = new Date(Date.now() - 11 * 60_000).toISOString()
  const again = await claim(job, admin)
  assert.ok(again.jobId)
  assert.equal(jobRow(admin).status, 'failed')
  assert.equal(jobRow(admin).reason, 'timed-out')
})

test('limits per member and per day, but skipped runs do not count', async () => {
  const { admin, job } = setup()
  const finished = (memberId, status) => ({
    id: `old-${Math.random()}`,
    member_id: memberId,
    status,
    created_at: new Date().toISOString(),
  })
  admin.tables.member_picture_jobs.push(
    finished(7, 'skipped'),
    finished(7, 'skipped'),
    finished(7, 'skipped'),
    finished(7, 'skipped'),
  )
  assert.ok((await claim(job, admin)).jobId)
  admin.tables.member_picture_jobs.length = 0
  admin.tables.member_picture_jobs.push(finished(7, 'done'), finished(7, 'rejected'), finished(7, 'failed'))
  same(await claim(job, admin), { blocked: 'member-limit' })
  admin.tables.member_picture_jobs.length = 0
  for (let i = 0; i < 60; i++) admin.tables.member_picture_jobs.push(finished(1000 + i, 'done'))
  same(await claim(job, admin), { blocked: 'daily-limit' })
})

test('after the OpenAI budget ran out, no run starts for a while', async () => {
  const { admin, job } = setup({
    render: async () => {
      throw new OpenAiSpendLimitError('You exceeded your current quota')
    },
  })
  const { jobId } = await claim(job, admin)
  const outcome = await job.runPictureWallJob(admin, jobId, 7)
  same(outcome, { status: 'failed', reason: 'spend-limit' })
  same(await claim(job, admin, 8), { blocked: 'cooldown' })
})

test('a good picture is uploaded under a new name and replaces the old one, which stays in storage', async () => {
  const { admin, job, original } = setup()
  const { jobId } = await claim(job, admin)
  const outcome = await job.runPictureWallJob(admin, jobId, 7)
  assert.equal(outcome.status, 'done')
  assert.equal(admin.uploads.length, 1)
  assert.match(admin.uploads[0].name, /^7-wall-\d+\.jpg$/)
  assert.equal(admin.uploads[0].options.upsert, false)
  assert.equal(admin.uploads[0].options.contentType, 'image/jpeg')
  assert.equal(admin.tables.members_main[0].Picture, publicUrl(admin.uploads[0].name))
  same(admin.removed, [])
  const row = jobRow(admin)
  assert.equal(row.status, 'done')
  assert.equal(row.cost_usd, 0.033)
  assert.equal(row.source_sha256, createHash('sha256').update(original).digest('hex'))
  assert.equal(row.result_sha256, createHash('sha256').update('wall-jpeg').digest('hex'))
  assert.equal(row.source_url, publicUrl('7.jpg?t=1'))
  assert.equal(row.metrics.personShare, 0.4)
})

test('if the member uploads another picture meanwhile, the result is thrown away', async () => {
  const { admin, job } = setup({
    render: async (_bytes, edit, client) => {
      await edit(new Uint8Array())
      client.tables.members_main[0].Picture = hex(publicUrl('7.jpg?t=2'))
      return { jpeg: Buffer.from('wall-jpeg'), width: 600, height: 600, metrics: { personShare: 0.4 }, costUsd: 0.033 }
    },
  })
  const { jobId } = await claim(job, admin)
  const outcome = await job.runPictureWallJob(admin, jobId, 7)
  same(outcome, { status: 'skipped', reason: 'picture-changed' })
  assert.equal(admin.tables.members_main[0].Picture, hex(publicUrl('7.jpg?t=2')))
  same(admin.removed, [admin.uploads[0].name])
  assert.equal(jobRow(admin).cost_usd, 0.033)
})

test('a rejected picture keeps the upload, records why and what it cost, and is not retried with the same bytes', async () => {
  const { admin, job, calls } = setup({
    render: async (_bytes, edit) => {
      await edit(new Uint8Array())
      throw new PictureRejectedError('ai-changed-person', { drift: 40 }, 0.033)
    },
  })
  const { jobId } = await claim(job, admin)
  same(await job.runPictureWallJob(admin, jobId, 7), { status: 'rejected', reason: 'ai-changed-person' })
  assert.equal(admin.uploads.length, 0)
  assert.equal(admin.tables.members_main[0].Picture, hex(publicUrl('7.jpg?t=1')))
  assert.equal(jobRow(admin).cost_usd, 0.033)
  assert.equal(jobRow(admin).metrics.drift, 40)

  const second = await claim(job, admin)
  same(await job.runPictureWallJob(admin, second.jobId, 7), { status: 'skipped', reason: 'already-rejected' })
  assert.equal(calls.render, 1)
})

test('a picture that is already on the wall, or cannot be read, is skipped without cost', async () => {
  for (const [error, reason] of [
    [new PictureSkippedError('already-on-wall'), 'already-on-wall'],
    [new PictureWallInputError('bad'), 'unreadable-image'],
  ]) {
    const { admin, job } = setup({
      render: async () => {
        throw error
      },
    })
    const { jobId } = await claim(job, admin)
    same(await job.runPictureWallJob(admin, jobId, 7), { status: 'skipped', reason })
    assert.equal(jobRow(admin).cost_usd, 0)
  }
})

test('only our own storage files are ever read', async () => {
  const { admin, job, calls } = setup()
  admin.tables.members_main[0].Picture = hex('https://evil.example/storage/v1/object/public/member-pictures/7.jpg')
  const { jobId } = await claim(job, admin)
  same(await job.runPictureWallJob(admin, jobId, 7), { status: 'skipped', reason: 'no-stored-picture' })
  admin.tables.members_main[0].Picture = null
  const next = await claim(job, admin)
  same(await job.runPictureWallJob(admin, next.jobId, 7), { status: 'skipped', reason: 'no-stored-picture' })
  assert.equal(calls.render, 0)
})

test('an unexpected error is recorded without the API key and never throws', async () => {
  const { admin, job } = setup({
    render: async () => {
      throw new Error('boom sk-proj-TESTONLY1234567890 boom')
    },
  })
  const { jobId } = await claim(job, admin)
  const outcome = await job.runPictureWallJob(admin, jobId, 7)
  assert.equal(outcome.status, 'failed')
  assert.ok(!outcome.reason.includes('TESTONLY'))
  assert.ok(!JSON.stringify(admin.tables.member_picture_jobs).includes('TESTONLY'))
  assert.equal(admin.tables.members_main[0].Picture, hex(publicUrl('7.jpg?t=1')))
})
