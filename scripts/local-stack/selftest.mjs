#!/usr/bin/env node
// Self-test for the local Supabase stand-in. Starts an isolated instance on a
// non-default port base in a temporary directory, exercises REST, auth and
// storage through @supabase/supabase-js, then stops and deletes the instance.
//
//   pnpm local:selftest
//   LOCAL_STACK_SELFTEST_PORT_BASE=55000 pnpm local:selftest
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createClient } from '@supabase/supabase-js'
import { LOCAL_STACK_DEV_ONLY_PASSWORD, REPO_ROOT, SEEDED_PRESIDENT_EMAIL, loadConfig } from './lib.mjs'

const base = process.env.LOCAL_STACK_SELFTEST_PORT_BASE || '54960'
// The directory must be reachable by the postgres OS user when running as root.
const dir = mkdtempSync(join(tmpdir(), 'local-stack-selftest-'))
chmodSync(dir, 0o755)
const env = { ...process.env, LOCAL_STACK_DIR: dir, LOCAL_STACK_PORT_BASE: base }
const config = loadConfig(env)
const stack = (command) => {
  const result = spawnSync(process.execPath, [join(REPO_ROOT, 'scripts/local-stack/stack.mjs'), command], { env, encoding: 'utf8' })
  if (result.status !== 0) throw new Error(`stack ${command} failed:\n${result.stdout}\n${result.stderr}`)
  return result.stdout
}
const psql = (query) =>
  execFileSync(join(config.pgBin, 'psql'), ['-X', '-qAt', '-v', 'ON_ERROR_STOP=1', config.databaseUrl], { input: query, encoding: 'utf8' }).trim()

const clientOptions = { auth: { persistSession: false, autoRefreshToken: false } }
let passed = 0
const step = async (name, fn) => {
  await fn()
  passed++
  console.log(`  ok  ${name}`)
}

try {
  console.log(`local-stack selftest: instance in ${dir}, port base ${base}`)
  stack('start')
  const anon = createClient(config.apiUrl, config.anonKey, clientOptions)
  const service = createClient(config.apiUrl, config.serviceRoleKey, clientOptions)
  const member = createClient(config.apiUrl, config.anonKey, clientOptions)

  await step('service role reads members_main', async () => {
    const { data, error } = await service.from('members_main').select('id, Name, Role').order('id')
    assert.equal(error, null)
    assert.ok(data.length >= 12)
    assert.equal(data[0].Role, 'Board Member')
  })

  await step('anon cannot read members_main but reads public_members and cms_departments', async () => {
    const denied = await anon.from('members_main').select('id')
    assert.equal(denied.data, null)
    assert.equal(denied.error?.code, '42501')
    const { data, error } = await anon.from('public_members').select('name, group, title')
    assert.equal(error, null)
    assert.equal(data.length, 11) // the passive member is not public
    assert.ok(data.some((m) => m.title === 'President'))
    const departments = await anon.from('cms_departments').select('name').eq('published', true)
    assert.equal(departments.data.length, 7)
  })

  await step('internal gateway schema is not reachable through /rest/v1', async () => {
    const res = await fetch(`${config.apiUrl}/rest/v1/rpc/ensure_auth_user`, {
      method: 'POST', headers: { apikey: config.anonKey, 'content-profile': 'local_api', 'content-type': 'application/json' },
      body: JSON.stringify({ p_email: SEEDED_PRESIDENT_EMAIL }),
    })
    assert.equal(res.status, 406)
    const badKey = await fetch(`${config.apiUrl}/rest/v1/public_members`, { headers: { apikey: 'not-a-key' } })
    assert.equal(badKey.status, 401)
  })

  let uid
  await step('auth stub: no user without a session, password sign-in for a seeded member', async () => {
    const res = await fetch(`${config.apiUrl}/auth/v1/user`, { headers: { apikey: config.anonKey } })
    assert.equal(res.status, 401)
    const wrong = await member.auth.signInWithPassword({ email: SEEDED_PRESIDENT_EMAIL, password: 'wrong' })
    assert.equal(wrong.error?.status, 400)
    const { data, error } = await member.auth.signInWithPassword({ email: SEEDED_PRESIDENT_EMAIL, password: LOCAL_STACK_DEV_ONLY_PASSWORD })
    assert.equal(error, null)
    uid = data.user.id
    const user = await member.auth.getUser()
    assert.equal(user.data.user?.email, SEEDED_PRESIDENT_EMAIL)
    const own = await member.rpc('current_member_id')
    assert.equal(own.data, 1)
    const board = await member.rpc('can_manage_admin_access')
    assert.equal(board.data, true)
  })

  await step('create test buckets and RLS policies', async () => {
    const denied = await anon.storage.createBucket('selftest-anon', { public: false })
    assert.ok(denied.error, 'anon must not create buckets')
    const created = await service.storage.createBucket('selftest-files', {
      public: false, fileSizeLimit: 1024, allowedMimeTypes: ['text/plain', 'image/png'],
    })
    assert.equal(created.error, null)
    assert.equal((await service.storage.createBucket('selftest-public', { public: true })).error, null)
    const bucket = await service.storage.getBucket('selftest-files')
    assert.equal(bucket.data?.file_size_limit, 1024)
    psql(`
      create policy "selftest own folder" on storage.objects for all to authenticated
        using (bucket_id = 'selftest-files' and (storage.foldername(name))[1] = auth.uid()::text)
        with check (bucket_id = 'selftest-files' and (storage.foldername(name))[1] = auth.uid()::text);
      create policy "selftest anon drop" on storage.objects for insert to anon
        with check (bucket_id = 'selftest-files' and (storage.foldername(name))[1] = 'drop');`)
  })

  const files = () => member.storage.from('selftest-files')
  const text = (s) => new Blob([s], { type: 'text/plain' })

  await step('storage round trip: upload, download, info, exists, list', async () => {
    const up = await files().upload(`${uid}/hello.txt`, text('hello local stack'))
    assert.equal(up.error, null)
    assert.equal(up.data.fullPath, `selftest-files/${uid}/hello.txt`)
    const dup = await files().upload(`${uid}/hello.txt`, text('again'))
    assert.equal(dup.error?.status, 409)
    const upsert = await files().upload(`${uid}/hello.txt`, text('hello local stack!'), { upsert: true })
    assert.equal(upsert.error, null)
    const down = await files().download(`${uid}/hello.txt`)
    assert.equal(await down.data.text(), 'hello local stack!')
    const info = await files().info(`${uid}/hello.txt`)
    assert.equal(info.data?.size, 18)
    assert.equal((await files().exists(`${uid}/hello.txt`)).data, true)
    assert.equal((await files().exists(`${uid}/missing.txt`)).data, false)
    const root = await files().list()
    assert.deepEqual(root.data.map((e) => [e.name, e.id]), [[uid, null]])
    const listed = await files().list(uid)
    assert.deepEqual(listed.data.map((e) => e.name), ['hello.txt'])
    const raw = await files().upload(`${uid}/raw.txt`, Buffer.from('raw body'), { contentType: 'text/plain' })
    assert.equal(raw.error, null)
    const updated = await files().update(`${uid}/raw.txt`, Buffer.from('raw body 2'), { contentType: 'text/plain' })
    assert.equal(updated.error, null)
    assert.equal(await (await files().download(`${uid}/raw.txt`)).data.text(), 'raw body 2')
  })

  await step('signed URLs (single, batch, tampered)', async () => {
    const { data, error } = await files().createSignedUrl(`${uid}/hello.txt`, 60)
    assert.equal(error, null)
    const res = await fetch(data.signedUrl)
    assert.equal(res.status, 200)
    assert.equal(await res.text(), 'hello local stack!')
    const tampered = await fetch(data.signedUrl.replace(/token=[^&]+/, (t) => t.slice(0, -2) + 'xx'))
    assert.equal(tampered.status, 400)
    const batch = await files().createSignedUrls([`${uid}/hello.txt`, `${uid}/nope.txt`], 60)
    assert.equal(batch.data[0].error, null)
    assert.ok(batch.data[1].error)
    assert.equal((await fetch(batch.data[0].signedUrl)).status, 200)
    const anonSign = await anon.storage.from('selftest-files').createSignedUrl(`${uid}/hello.txt`, 60)
    assert.ok(anonSign.error, 'anon must not sign objects it cannot read')
  })

  await step('signed upload URL + uploadToSignedUrl', async () => {
    const { data, error } = await files().createSignedUploadUrl(`${uid}/signed.txt`)
    assert.equal(error, null)
    const up = await anon.storage.from('selftest-files').uploadToSignedUrl(`${uid}/signed.txt`, data.token, text('via signed url'))
    assert.equal(up.error, null)
    assert.equal(await (await files().download(`${uid}/signed.txt`)).data.text(), 'via signed url')
    const owner = psql(`select owner from storage.objects where bucket_id = 'selftest-files' and name = '${uid}/signed.txt'`)
    assert.equal(owner, uid)
    const outside = await anon.storage.from('selftest-files').createSignedUploadUrl('someone/else.txt')
    assert.ok(outside.error, 'anon must not get a signed upload URL outside its policy')
  })

  await step('move, copy and remove', async () => {
    assert.equal((await files().move(`${uid}/hello.txt`, `${uid}/moved.txt`)).error, null)
    assert.equal((await files().download(`${uid}/hello.txt`)).error?.status, 404)
    assert.equal(await (await files().download(`${uid}/moved.txt`)).data.text(), 'hello local stack!')
    const copied = await files().copy(`${uid}/moved.txt`, `${uid}/copy.txt`)
    assert.equal(copied.error, null)
    assert.equal(copied.data.path, `selftest-files/${uid}/copy.txt`)
    const outside = await files().move(`${uid}/moved.txt`, 'someone/stolen.txt')
    assert.equal(outside.error?.status, 403)
    const removed = await files().remove([`${uid}/moved.txt`, `${uid}/copy.txt`, `${uid}/signed.txt`, `${uid}/raw.txt`])
    assert.equal(removed.error, null)
    assert.equal(removed.data.length, 4)
    assert.equal((await files().list(uid)).data.length, 0)
    assert.equal(existsSync(join(dir, 'storage', 'selftest-files', uid, 'moved.txt')), false)
  })

  await step('bucket size and mime limits', async () => {
    const big = await files().upload(`${uid}/big.txt`, text('x'.repeat(2048)))
    assert.equal(big.error?.status, 413)
    assert.equal(big.error?.statusCode, '413')
    const gif = await files().upload(`${uid}/pic.gif`, new Blob(['GIF89a'], { type: 'image/gif' }))
    assert.equal(gif.error?.status, 415)
    const png = await files().upload(`${uid}/pic.png`, new Blob([Buffer.from('89504e47', 'hex')], { type: 'image/png' }))
    assert.equal(png.error, null)
  })

  await step('RLS decides anon and cross-user writes', async () => {
    const bucket = anon.storage.from('selftest-files')
    const denied = await bucket.upload('someone/x.txt', text('nope'))
    assert.equal(denied.error?.status, 403)
    const allowed = await bucket.upload('drop/x.txt', text('anonymous drop'))
    assert.equal(allowed.error, null)
    assert.equal((await bucket.download('drop/x.txt')).error?.status, 404, 'anon has no select policy')
    const foreign = await files().upload('00000000-0000-4000-8000-000000000999/x.txt', text('nope'))
    assert.equal(foreign.error?.status, 403)
    assert.equal(psql(`select count(*) from storage.objects where bucket_id = 'selftest-files' and name like 'someone/%'`), '0')
  })

  await step('public bucket URLs', async () => {
    const pub = service.storage.from('selftest-public')
    assert.equal((await pub.upload('logo.png', new Blob([Buffer.from('89504e47', 'hex')], { type: 'image/png' }))).error, null)
    const res = await fetch(pub.getPublicUrl('logo.png').data.publicUrl)
    assert.equal(res.status, 200)
    assert.equal(res.headers.get('content-type'), 'image/png')
    const priv = await fetch(service.storage.from('selftest-files').getPublicUrl(`${uid}/pic.png`).data.publicUrl)
    assert.equal(priv.status, 400)
    const buckets = await service.storage.listBuckets()
    assert.ok(buckets.data.some((b) => b.id === 'member-pictures'))
    assert.deepEqual((await anon.storage.listBuckets()).data, [])
  })

  console.log(`local-stack selftest: ${passed} checks passed`)
} catch (error) {
  console.error('local-stack selftest FAILED:', error)
  process.exitCode = 1
} finally {
  try { stack('stop') } catch (error) { console.error(error.message) }
  if (process.exitCode && process.env.LOCAL_STACK_SELFTEST_KEEP === 'true') {
    console.error(`kept ${dir} for inspection (logs in ${join(dir, 'logs')})`)
  } else {
    rmSync(dir, { recursive: true, force: true })
  }
}
