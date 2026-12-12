// Local Supabase API gateway. LOCAL DEVELOPMENT ONLY.
//
// One Node process (no dependencies) that answers like a Supabase project URL:
//   /rest/v1/*     proxied to PostgREST (like Kong: apikey -> Bearer when no Authorization)
//   /auth/v1/*     small GoTrue stub (settings, password sign-in for member emails, user, logout)
//   /storage/v1/*  Storage API shim for @supabase/storage-js v2
//
// Storage authorisation never happens here: every object read/write is a
// PostgREST RPC into schema `local_api` made with the CALLER's JWT, so PostgREST
// switches to anon/authenticated/service_role, sets request.jwt.claims, and the
// real storage.objects RLS policies from supabase/*.sql decide. That avoids a
// Postgres driver dependency (`pg` is not installed) and spawning psql per
// request, and it reuses exactly the role/claims handling hosted Supabase uses.
// Bytes live on disk under <LOCAL_STACK_DIR>/storage/<bucket>/<name>.
//
// Started by scripts/local-stack/stack.mjs; configured through LS_* env vars.
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { copyFile, mkdir, rename, rm, stat, unlink, writeFile } from 'node:fs/promises'
import http from 'node:http'
import { dirname, join, sep } from 'node:path'
import { ANON_KEY, LOCAL_STACK_DEV_ONLY_PASSWORD, SERVICE_ROLE_KEY, signJwt, verifyJwt } from './lib.mjs'

const PORT = Number(process.env.LS_GATEWAY_PORT)
const POSTGREST_PORT = Number(process.env.LS_POSTGREST_PORT)
const STORAGE_DIR = process.env.LS_STORAGE_DIR
const PUBLIC_URL = process.env.LS_PUBLIC_URL || `http://127.0.0.1:${PORT}`
const MAX_UPLOAD_BYTES = Number(process.env.LS_STORAGE_MAX_BYTES || 50 * 1024 * 1024)
const INTERNAL_SCHEMA = 'local_api'
const KNOWN_KEYS = new Set([ANON_KEY, SERVICE_ROLE_KEY])

if (!PORT || !POSTGREST_PORT || !STORAGE_DIR) {
  console.error('gateway: LS_GATEWAY_PORT, LS_POSTGREST_PORT and LS_STORAGE_DIR are required')
  process.exit(1)
}

// ---------------------------------------------------------------------------- helpers

const CORS_HEADERS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, PUT, PATCH, DELETE, HEAD, OPTIONS',
  'access-control-allow-headers':
    'authorization, apikey, content-type, prefer, range, accept-profile, content-profile, x-client-info, x-upsert, x-metadata, cache-control, x-supabase-api-version',
  'access-control-expose-headers': 'content-range, content-location, content-type, etag, x-supabase-api-version',
}

const sendJson = (res, status, body, headers = {}) => {
  const data = body === undefined ? '' : JSON.stringify(body)
  res.writeHead(status, { ...CORS_HEADERS, 'content-type': 'application/json', ...headers })
  res.end(data)
}

// Supabase Storage error shape.
const storageError = (res, status, error, message, code) =>
  sendJson(res, status, { statusCode: String(status), error, message, ...(code ? { code } : {}) })

// GoTrue error shape.
const authError = (res, status, errorCode, msg) => sendJson(res, status, { code: status, error_code: errorCode, msg })

const readBody = (req, limit = MAX_UPLOAD_BYTES) =>
  new Promise((resolveBody, reject) => {
    const chunks = []
    let size = 0
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > limit) {
        reject(Object.assign(new Error('Payload too large'), { tooLarge: true }))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolveBody(Buffer.concat(chunks)))
    req.on('error', reject)
  })

const readJson = async (req) => {
  const raw = await readBody(req, 5 * 1024 * 1024)
  if (raw.length === 0) return {}
  return JSON.parse(raw.toString('utf8'))
}

const bearer = (req) => {
  const header = req.headers.authorization
  if (header && /^bearer\s+/i.test(header)) return header.replace(/^bearer\s+/i, '').trim()
  return null
}

// Token used for PostgREST calls: Authorization first, apikey as a fallback (like Kong).
const callerToken = (req) => bearer(req) || (typeof req.headers.apikey === 'string' ? req.headers.apikey : null)

// Calls PostgREST. Resolves { status, body } with JSON-parsed body when possible.
function postgrest(method, path, { token, body, profile, headers = {} } = {}) {
  return new Promise((resolveCall, reject) => {
    const payload = body === undefined ? null : Buffer.from(JSON.stringify(body))
    const req = http.request(
      {
        host: '127.0.0.1',
        port: POSTGREST_PORT,
        method,
        path,
        headers: {
          accept: 'application/json',
          ...(payload ? { 'content-type': 'application/json', 'content-length': payload.length } : {}),
          ...(token ? { authorization: `Bearer ${token}` } : {}),
          ...(profile ? { 'accept-profile': profile, 'content-profile': profile } : {}),
          ...headers,
        },
      },
      (res) => {
        const chunks = []
        res.on('data', (c) => chunks.push(c))
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8')
          let parsed = text
          try { parsed = text ? JSON.parse(text) : null } catch { /* keep text */ }
          resolveCall({ status: res.statusCode, body: parsed })
        })
      }
    )
    req.on('error', reject)
    if (payload) req.write(payload)
    req.end()
  })
}

class RpcError extends Error {
  constructor(status, body) {
    super(body?.message || `PostgREST error ${status}`)
    this.status = status
    this.code = body?.code
    this.body = body
  }
}

const rpc = async (fn, args, token) => {
  const { status, body } = await postgrest('POST', `/rpc/${fn}`, { token, body: args, profile: INTERNAL_SCHEMA })
  if (status >= 400) throw new RpcError(status, body)
  return body
}

// Maps database/PostgREST failures to Storage API errors.
const sendRpcFailure = (res, error) => {
  if (!(error instanceof RpcError)) {
    console.error('gateway storage error:', error)
    return storageError(res, 500, 'internal', error?.message || 'Internal error')
  }
  if (error.code === '42501') return storageError(res, 403, 'Unauthorized', 'new row violates row-level security policy', 'AccessDenied')
  if (error.code === '23505') return storageError(res, 409, 'Duplicate', 'The resource already exists', 'ResourceAlreadyExists')
  if (error.code === 'P0002') return storageError(res, 404, 'not_found', error.message || 'Object not found', 'NoSuchKey')
  if (error.code === '23503') return storageError(res, 404, 'Bucket not found', 'Bucket not found', 'NoSuchBucket')
  if (error.status === 401 || String(error.code || '').startsWith('PGRST30')) {
    return storageError(res, 403, 'Unauthorized', error.message || 'Invalid JWT', 'InvalidJWT')
  }
  return storageError(res, 400, 'Error', error.message, error.code)
}

const safeObjectPath = (bucket, name) => {
  if (!bucket || !name || name.includes('\0')) return null
  const segments = name.split('/')
  if (segments.some((s) => s === '..' || s === '.' || s === '') || bucket.includes('/') || bucket.startsWith('.')) return null
  const full = join(STORAGE_DIR, bucket, ...segments)
  return full.startsWith(join(STORAGE_DIR, bucket) + sep) ? full : null
}

const sizeLimitBytes = (value) => {
  if (value === null || value === undefined || value === '') return null
  if (typeof value === 'number') return value
  const match = /^\s*(\d+(?:\.\d+)?)\s*(b|kb|mb|gb)?\s*$/i.exec(String(value))
  if (!match) return null
  const factor = { b: 1, kb: 1024, mb: 1024 ** 2, gb: 1024 ** 3 }[(match[2] || 'b').toLowerCase()]
  return Math.floor(Number(match[1]) * factor)
}

const mimeAllowed = (allowed, mimetype) => {
  if (!allowed || allowed.length === 0) return true
  const type = mimetype.split(';')[0].trim().toLowerCase()
  return allowed.some((pattern) => {
    const p = String(pattern).split(';')[0].trim().toLowerCase()
    return p.endsWith('/*') ? type.startsWith(p.slice(0, -1)) : p === type
  })
}

// Minimal multipart/form-data parser (Buffer in, parts out).
function parseMultipart(body, contentType) {
  const boundaryMatch = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType)
  if (!boundaryMatch) throw new Error('Missing multipart boundary')
  const delimiter = Buffer.from(`--${boundaryMatch[1] || boundaryMatch[2]}`)
  const parts = []
  let start = body.indexOf(delimiter)
  while (start !== -1) {
    start += delimiter.length
    if (body.slice(start, start + 2).toString() === '--') break
    if (body.slice(start, start + 2).toString() === '\r\n') start += 2
    const next = body.indexOf(delimiter, start)
    if (next === -1) break
    const part = body.slice(start, next - 2) // strip trailing CRLF
    const headerEnd = part.indexOf('\r\n\r\n')
    const headerText = part.slice(0, headerEnd).toString('utf8')
    const headers = {}
    for (const line of headerText.split('\r\n')) {
      const idx = line.indexOf(':')
      if (idx > 0) headers[line.slice(0, idx).trim().toLowerCase()] = line.slice(idx + 1).trim()
    }
    const disposition = headers['content-disposition'] || ''
    const name = /\bname="([^"]*)"/i.exec(disposition)?.[1] ?? ''
    const filename = /\bfilename="([^"]*)"/i.exec(disposition)?.[1]
    parts.push({ name, filename, contentType: headers['content-type'], data: part.slice(headerEnd + 4) })
    start = next
  }
  return parts
}

// Extracts bytes, mimetype and cache control from an upload request (raw body or form data).
async function readUpload(req, limitBytes) {
  const body = await readBody(req, limitBytes + 1024 * 1024)
  const contentType = req.headers['content-type'] || 'application/octet-stream'
  if (/^multipart\/form-data/i.test(contentType)) {
    const parts = parseMultipart(body, contentType)
    const file = parts.find((p) => p.filename !== undefined) || parts.find((p) => p.name === '')
    if (!file) throw Object.assign(new Error('No file found in form data'), { badRequest: true })
    const field = (name) => parts.find((p) => p.name === name && p.filename === undefined)?.data.toString('utf8')
    return {
      data: file.data,
      mimetype: file.contentType || 'application/octet-stream',
      cacheControl: field('cacheControl') ? `max-age=${field('cacheControl')}` : 'no-cache',
      userMetadata: field('metadata') ? JSON.parse(field('metadata')) : undefined,
    }
  }
  const userMetadata = req.headers['x-metadata']
    ? JSON.parse(Buffer.from(String(req.headers['x-metadata']), 'base64').toString('utf8'))
    : undefined
  return { data: body, mimetype: contentType, cacheControl: req.headers['cache-control'] || 'no-cache', userMetadata }
}

const objectMetadata = (upload) => ({
  eTag: `"${createHash('md5').update(upload.data).digest('hex')}"`,
  size: upload.data.length,
  mimetype: upload.mimetype,
  cacheControl: upload.cacheControl,
  lastModified: new Date().toUTCString(),
  contentLength: upload.data.length,
  httpStatusCode: 200,
})

const getBucket = async (bucket) => rpc('bucket_config', { p_bucket: bucket }, SERVICE_ROLE_KEY)

// --------------------------------------------------------------------------- storage

async function storeObject(res, { bucket, name, token, upsert, mode, upload }) {
  const config = await getBucket(bucket)
  if (!config) return storageError(res, 404, 'Bucket not found', 'Bucket not found', 'NoSuchBucket')
  const limit = config.file_size_limit ?? MAX_UPLOAD_BYTES
  if (upload.data.length > Math.min(limit, MAX_UPLOAD_BYTES)) {
    return storageError(res, 413, 'Payload too large', 'The object exceeded the maximum allowed size', 'EntityTooLarge')
  }
  if (!mimeAllowed(config.allowed_mime_types, upload.mimetype)) {
    return storageError(res, 415, 'invalid_mime_type', `mime type ${upload.mimetype} is not supported`, 'InvalidMimeType')
  }
  const target = safeObjectPath(bucket, name)
  if (!target) return storageError(res, 400, 'Invalid Input', 'The object name contains invalid characters', 'InvalidKey')
  const metadata = objectMetadata(upload)
  const temp = `${target}.upload-${randomUUID()}`
  await mkdir(dirname(target), { recursive: true })
  await writeFile(temp, upload.data)
  let row
  try {
    row = mode === 'update'
      ? await rpc('update_object', { p_bucket: bucket, p_name: name, p_metadata: metadata }, token)
      : await rpc('put_object', { p_bucket: bucket, p_name: name, p_metadata: metadata, p_upsert: upsert }, token)
  } catch (error) {
    await unlink(temp).catch(() => {})
    return sendRpcFailure(res, error)
  }
  await rename(temp, target)
  return sendJson(res, 200, { Id: row.id, Key: `${bucket}/${name}` })
}

async function sendObject(req, res, bucket, name, row, url) {
  const file = safeObjectPath(bucket, name)
  let info
  try { info = file && (await stat(file)) } catch { info = null }
  if (!row || !info) return storageError(res, 404, 'not_found', 'Object not found', 'NoSuchKey')
  const meta = row.metadata || {}
  const headers = {
    ...CORS_HEADERS,
    'content-type': meta.mimetype || 'application/octet-stream',
    'content-length': info.size,
    'cache-control': meta.cacheControl || 'no-cache',
    etag: meta.eTag || '',
    'last-modified': new Date(row.updated_at || info.mtime).toUTCString(),
  }
  const download = url.searchParams.get('download')
  if (download !== null) {
    const filename = download || name.split('/').pop()
    headers['content-disposition'] = `attachment; filename="${encodeURIComponent(filename)}"`
  }
  res.writeHead(200, headers)
  if (req.method === 'HEAD') return res.end()
  createReadStream(file).pipe(res)
}

const signUrlToken = (bucket, name, expiresIn) => {
  const now = Math.floor(Date.now() / 1000)
  return signJwt({ url: `${bucket}/${name}`, iat: now, exp: now + Math.max(1, Number(expiresIn) || 60) })
}

const removeFiles = async (bucket, names) => {
  for (const name of names) {
    const file = safeObjectPath(bucket, name)
    if (file) await rm(file, { force: true })
  }
}

// Splits "/bucket/a/b.png" into ["bucket", "a/b.png"].
const splitBucketPath = (rest) => {
  const segments = rest.split('/').filter((s, i) => i > 0 || s !== '')
  const [bucket, ...nameParts] = segments.map((s) => decodeURIComponent(s))
  return [bucket, nameParts.join('/')]
}

async function handleStorage(req, res, url, path) {
  const method = req.method
  const token = callerToken(req)
  const requireToken = () => {
    if (!token) {
      storageError(res, 400, 'Error', "headers must have required property 'authorization'", 'InvalidRequest')
      return false
    }
    return true
  }

  // Buckets ------------------------------------------------------------------
  if (path === '/bucket' || path === '/bucket/') {
    if (!requireToken()) return
    if (method === 'GET') return sendJson(res, 200, await rpc('list_buckets', {}, token))
    if (method === 'POST') {
      const body = await readJson(req)
      try {
        return sendJson(res, 200, await rpc('create_bucket', {
          p_id: body.id || body.name, p_name: body.name || body.id, p_public: Boolean(body.public),
          p_file_size_limit: sizeLimitBytes(body.file_size_limit), p_allowed_mime_types: body.allowed_mime_types ?? null,
        }, token))
      } catch (error) { return sendRpcFailure(res, error) }
    }
  }
  let match = /^\/bucket\/([^/]+)(\/empty)?$/.exec(path)
  if (match) {
    if (!requireToken()) return
    const id = decodeURIComponent(match[1])
    try {
      if (match[2] && method === 'POST') {
        const result = await rpc('delete_bucket', { p_id: id, p_only_empty: false }, token)
        await removeFiles(id, result.names || [])
        return sendJson(res, 200, { message: 'Successfully emptied' })
      }
      if (method === 'GET') {
        const bucket = (await rpc('list_buckets', {}, token)).find((b) => b.id === id)
        return bucket ? sendJson(res, 200, bucket) : storageError(res, 404, 'Bucket not found', 'Bucket not found', 'NoSuchBucket')
      }
      if (method === 'PUT') {
        const body = await readJson(req)
        return sendJson(res, 200, await rpc('update_bucket', {
          p_id: id, p_public: body.public ?? null, p_file_size_limit: sizeLimitBytes(body.file_size_limit),
          p_allowed_mime_types: body.allowed_mime_types ?? null,
        }, token))
      }
      if (method === 'DELETE') {
        await rpc('delete_bucket', { p_id: id, p_only_empty: true }, token)
        await rm(join(STORAGE_DIR, id), { recursive: true, force: true })
        return sendJson(res, 200, { message: 'Successfully deleted' })
      }
    } catch (error) { return sendRpcFailure(res, error) }
  }

  // Listing, move, copy ---------------------------------------------------------
  match = /^\/object\/list\/([^/]+)$/.exec(path)
  if (match && method === 'POST') {
    if (!requireToken()) return
    const body = await readJson(req)
    try {
      return sendJson(res, 200, await rpc('list_objects', {
        p_bucket: decodeURIComponent(match[1]), p_prefix: body.prefix || '', p_limit: body.limit ?? 100,
        p_offset: body.offset ?? 0, p_search: body.search || '', p_sort_column: body.sortBy?.column || 'name',
        p_sort_order: body.sortBy?.order || 'asc',
      }, token))
    } catch (error) { return sendRpcFailure(res, error) }
  }
  if ((path === '/object/move' || path === '/object/copy') && method === 'POST') {
    if (!requireToken()) return
    const body = await readJson(req)
    const destBucket = body.destinationBucket || body.bucketId
    const from = safeObjectPath(body.bucketId, body.sourceKey)
    const to = safeObjectPath(destBucket, body.destinationKey)
    if (!from || !to) return storageError(res, 400, 'Invalid Input', 'Invalid source or destination key', 'InvalidKey')
    try {
      const args = { p_bucket: body.bucketId, p_source: body.sourceKey, p_dest_bucket: destBucket, p_dest: body.destinationKey }
      await mkdir(dirname(to), { recursive: true })
      if (path === '/object/move') {
        await rpc('move_object', args, token)
        await rename(from, to)
        return sendJson(res, 200, { message: 'Successfully moved' })
      }
      const row = await rpc('copy_object', { ...args, p_upsert: req.headers['x-upsert'] === 'true' }, token)
      await copyFile(from, to)
      return sendJson(res, 200, { Id: row.id, Key: `${destBucket}/${body.destinationKey}` })
    } catch (error) { return sendRpcFailure(res, error) }
  }

  // Signed download URLs --------------------------------------------------------
  if (path.startsWith('/object/sign/')) {
    const [bucket, name] = splitBucketPath(path.slice('/object/sign'.length))
    if (method === 'GET') {
      const payload = verifyJwt(url.searchParams.get('token'))
      if (!payload || payload.url !== `${bucket}/${name}`) {
        return storageError(res, 400, 'InvalidSignature', 'The signature is invalid or has expired', 'InvalidSignature')
      }
      const row = await rpc('get_object', { p_bucket: bucket, p_name: name }, SERVICE_ROLE_KEY)
      return sendObject(req, res, bucket, name, row, url)
    }
    if (method === 'POST') {
      if (!requireToken()) return
      const body = await readJson(req)
      try {
        if (!name) {
          const paths = Array.isArray(body.paths) ? body.paths : []
          const rows = await rpc('get_objects', { p_bucket: bucket, p_names: paths }, token)
          const visible = new Set(rows.map((r) => r.name))
          return sendJson(res, 200, paths.map((p) => visible.has(p)
            ? { error: null, path: p, signedURL: `/object/sign/${bucket}/${p}?token=${signUrlToken(bucket, p, body.expiresIn)}` }
            : { error: 'Either the object does not exist or you do not have access to it', path: p, signedURL: null }))
        }
        const row = await rpc('get_object', { p_bucket: bucket, p_name: name }, token)
        if (!row) return storageError(res, 404, 'not_found', 'Object not found', 'NoSuchKey')
        return sendJson(res, 200, { signedURL: `/object/sign/${bucket}/${name}?token=${signUrlToken(bucket, name, body.expiresIn)}` })
      } catch (error) { return sendRpcFailure(res, error) }
    }
  }

  // Signed upload URLs ------------------------------------------------------------
  if (path.startsWith('/object/upload/sign/')) {
    const [bucket, name] = splitBucketPath(path.slice('/object/upload/sign'.length))
    if (method === 'POST') {
      if (!requireToken()) return
      const upsert = req.headers['x-upsert'] === 'true'
      try {
        if (!(await getBucket(bucket))) return storageError(res, 404, 'Bucket not found', 'Bucket not found', 'NoSuchBucket')
        await rpc('can_insert_object', { p_bucket: bucket, p_name: name, p_upsert: upsert }, token)
      } catch (error) { return sendRpcFailure(res, error) }
      const caller = verifyJwt(token) || {}
      const now = Math.floor(Date.now() / 1000)
      const uploadToken = signJwt({ url: `${bucket}/${name}`, owner: caller.sub ?? null, upsert, iat: now, exp: now + 7200 })
      return sendJson(res, 200, { url: `/object/upload/sign/${bucket}/${name}?token=${uploadToken}`, token: uploadToken })
    }
    if (method === 'PUT') {
      const payload = verifyJwt(url.searchParams.get('token'))
      if (!payload || payload.url !== `${bucket}/${name}`) {
        return storageError(res, 400, 'InvalidSignature', 'The signature is invalid or has expired', 'InvalidSignature')
      }
      // Like Supabase: the signed token is the authorisation; the row is written
      // with elevated rights and the owner recorded in the token.
      const now = Math.floor(Date.now() / 1000)
      const writer = signJwt({ role: 'service_role', ...(payload.owner ? { sub: payload.owner } : {}), iat: now, exp: now + 60 })
      const upload = await readUpload(req, MAX_UPLOAD_BYTES)
      return storeObject(res, { bucket, name, token: writer, upsert: Boolean(payload.upsert), mode: 'insert', upload })
    }
  }

  // Public objects, info, transforms (served untransformed) ------------------------------
  if (path.startsWith('/object/public/') || path.startsWith('/render/image/public/')) {
    const [bucket, name] = splitBucketPath(path.replace(/^\/(object|render\/image)\/public/, ''))
    const config = await getBucket(bucket)
    if (!config) return storageError(res, 404, 'Bucket not found', 'Bucket not found', 'NoSuchBucket')
    if (!config.public) return storageError(res, 400, 'Error', 'The bucket is not public', 'InvalidRequest')
    const row = await rpc('get_object', { p_bucket: bucket, p_name: name }, SERVICE_ROLE_KEY)
    return sendObject(req, res, bucket, name, row, url)
  }
  if (path.startsWith('/object/info/')) {
    if (!requireToken()) return
    const [bucket, name] = splitBucketPath(path.replace(/^\/object\/info(\/authenticated|\/public)?/, ''))
    try {
      const row = await rpc('get_object', { p_bucket: bucket, p_name: name }, token)
      if (!row) return storageError(res, 404, 'not_found', 'Object not found', 'NoSuchKey')
      const m = row.metadata || {}
      return sendJson(res, 200, {
        id: row.id, version: row.version, name: row.name, bucket_id: row.bucket_id, size: m.size,
        content_type: m.mimetype, cache_control: m.cacheControl, etag: m.eTag, metadata: m,
        last_modified: row.updated_at, created_at: row.created_at,
      })
    } catch (error) { return sendRpcFailure(res, error) }
  }

  // Object CRUD -----------------------------------------------------------------------------
  if (path.startsWith('/object/') || path.startsWith('/render/image/authenticated/')) {
    const rest = path.replace(/^\/(object|render\/image)(\/authenticated)?/, '')
    const [bucket, name] = splitBucketPath(rest)
    if (!requireToken()) return
    try {
      if (method === 'GET' || method === 'HEAD') {
        const row = await rpc('get_object', { p_bucket: bucket, p_name: name }, token)
        return sendObject(req, res, bucket, name, row, url)
      }
      if (method === 'DELETE' && !name) {
        const body = await readJson(req)
        const prefixes = Array.isArray(body.prefixes) ? body.prefixes.map((p) => (typeof p === 'string' ? p : p?.name)).filter(Boolean) : []
        const deleted = await rpc('delete_objects', { p_bucket: bucket, p_names: prefixes }, token)
        await removeFiles(bucket, deleted.map((r) => r.name))
        return sendJson(res, 200, deleted)
      }
      if (method === 'DELETE') {
        const deleted = await rpc('delete_objects', { p_bucket: bucket, p_names: [name] }, token)
        if (deleted.length === 0) return storageError(res, 404, 'not_found', 'Object not found', 'NoSuchKey')
        await removeFiles(bucket, [name])
        return sendJson(res, 200, { message: 'Successfully deleted' })
      }
      if ((method === 'POST' || method === 'PUT') && name) {
        const upload = await readUpload(req, MAX_UPLOAD_BYTES)
        const upsert = method === 'POST' && String(req.headers['x-upsert']).toLowerCase() === 'true'
        return storeObject(res, { bucket, name, token, upsert, mode: method === 'PUT' ? 'update' : 'insert', upload })
      }
    } catch (error) {
      if (error?.tooLarge) return storageError(res, 413, 'Payload too large', 'The object exceeded the maximum allowed size', 'EntityTooLarge')
      return sendRpcFailure(res, error)
    }
  }

  return storageError(res, 404, 'not_found', `Route ${method} ${path} is not implemented by the local stack`, 'NotImplemented')
}

// ------------------------------------------------------------------------------ auth

const ACCESS_TOKEN_TTL = 3600

function issueSession(user) {
  const now = Math.floor(Date.now() / 1000)
  const sessionId = randomUUID()
  const claims = {
    aud: 'authenticated', exp: now + ACCESS_TOKEN_TTL, iat: now, iss: `${PUBLIC_URL}/auth/v1`, sub: user.id,
    email: user.email, phone: '', app_metadata: user.app_metadata || { provider: 'email', providers: ['email'] },
    user_metadata: user.user_metadata || {}, role: 'authenticated', aal: 'aal1',
    amr: [{ method: 'password', timestamp: now }], session_id: sessionId, is_anonymous: false,
  }
  const refreshToken = signJwt({ typ: 'refresh', sub: user.id, email: user.email, session_id: sessionId, iat: now, exp: now + 30 * 86400 })
  return {
    access_token: signJwt(claims), token_type: 'bearer', expires_in: ACCESS_TOKEN_TTL, expires_at: now + ACCESS_TOKEN_TTL,
    refresh_token: refreshToken, user: userFromClaims(claims, user),
  }
}

function userFromClaims(claims, extra = {}) {
  const at = extra.created_at || new Date().toISOString()
  return {
    id: claims.sub, aud: 'authenticated', role: 'authenticated', email: claims.email, phone: '',
    email_confirmed_at: extra.email_confirmed_at || at, confirmed_at: extra.email_confirmed_at || at,
    last_sign_in_at: extra.last_sign_in_at || at, app_metadata: claims.app_metadata || {},
    user_metadata: claims.user_metadata || {}, identities: [], created_at: at, updated_at: extra.updated_at || at,
    is_anonymous: false,
  }
}

async function ensureUser(email) {
  if (!email) return null
  const { status, body } = await postgrest('POST', '/rpc/ensure_auth_user', {
    token: SERVICE_ROLE_KEY, body: { p_email: email }, profile: INTERNAL_SCHEMA,
  })
  if (status >= 400) throw new RpcError(status, body)
  return body
}

async function handleAuth(req, res, url, path) {
  const method = req.method
  if (path === '/health') return sendJson(res, 200, { version: 'local-stack', name: 'GoTrue (local stub)', description: 'Local development stub' })
  if (path === '/settings' && method === 'GET') {
    return sendJson(res, 200, {
      external: { email: true, phone: false, google: false, anonymous_users: false },
      disable_signup: true, mailer_autoconfirm: true, phone_autoconfirm: false, sms_provider: '', saml_enabled: false,
    })
  }
  if (path === '/user' && method === 'GET') {
    const token = bearer(req)
    if (!token) return authError(res, 401, 'no_authorization', 'This endpoint requires a valid Bearer token')
    const claims = verifyJwt(token)
    if (!claims || claims.role !== 'authenticated' || !claims.sub) {
      return authError(res, 401, 'bad_jwt', 'invalid JWT: unable to parse or verify signature, or token is not a user token')
    }
    return sendJson(res, 200, userFromClaims(claims))
  }
  if (path === '/token' && method === 'POST') {
    const grant = url.searchParams.get('grant_type')
    const body = await readJson(req).catch(() => ({}))
    if (grant === 'password') {
      if (body.password !== LOCAL_STACK_DEV_ONLY_PASSWORD) {
        return authError(res, 400, 'invalid_credentials', 'Invalid login credentials')
      }
      const user = await ensureUser(body.email)
      if (!user) return authError(res, 400, 'invalid_credentials', 'Invalid login credentials')
      return sendJson(res, 200, issueSession(user))
    }
    if (grant === 'refresh_token') {
      const payload = verifyJwt(body.refresh_token)
      if (!payload || payload.typ !== 'refresh') return authError(res, 400, 'refresh_token_not_found', 'Invalid Refresh Token: Refresh Token Not Found')
      const user = await ensureUser(payload.email)
      if (!user) return authError(res, 400, 'refresh_token_not_found', 'Invalid Refresh Token: Refresh Token Not Found')
      return sendJson(res, 200, issueSession(user))
    }
    return authError(res, 400, 'unsupported_grant_type', `grant_type ${grant} is not supported by the local stack (use password)`)
  }
  if (path === '/logout' && method === 'POST') {
    res.writeHead(204, CORS_HEADERS)
    return res.end()
  }
  if (['/otp', '/magiclink', '/signup', '/recover', '/verify', '/resend'].includes(path)) {
    return authError(res, 400, 'feature_not_available', 'Email, OTP and sign-up flows are not available in the local stack; use DEV_AUTH_BYPASS or the password grant')
  }
  if (path === '/authorize') {
    return authError(res, 400, 'provider_disabled', 'OAuth providers are not available in the local stack; use DEV_AUTH_BYPASS=true on localhost')
  }
  return authError(res, 404, 'not_found', `Auth route ${method} ${path} is not implemented by the local stack`)
}

// ------------------------------------------------------------------------------ rest

function proxyRest(req, res, url, path) {
  const profile = req.headers['accept-profile'] || req.headers['content-profile']
  if (typeof profile === 'string' && profile.trim().toLowerCase() === INTERNAL_SCHEMA) {
    return sendJson(res, 406, { code: 'PGRST106', details: null, hint: null, message: 'The schema must be one of the following: public' })
  }
  const headers = { ...req.headers }
  delete headers.host
  delete headers.connection
  if (!headers.authorization && typeof headers.apikey === 'string') headers.authorization = `Bearer ${headers.apikey}`
  const upstream = http.request(
    { host: '127.0.0.1', port: POSTGREST_PORT, method: req.method, path: (path || '/') + url.search, headers },
    (upstreamRes) => {
      res.writeHead(upstreamRes.statusCode, { ...CORS_HEADERS, ...upstreamRes.headers })
      upstreamRes.pipe(res)
    }
  )
  upstream.on('error', (error) => sendJson(res, 502, { message: `PostgREST unavailable: ${error.message}` }))
  req.pipe(upstream)
}

// Kong-like API key check for /rest and /auth.
function checkApiKey(req, res) {
  const apikey = req.headers.apikey
  if (typeof apikey === 'string') {
    if (!KNOWN_KEYS.has(apikey)) {
      sendJson(res, 401, { message: 'Invalid API key', hint: 'Use the anon or service_role key printed by `pnpm local:env`.' })
      return false
    }
    return true
  }
  if (req.headers.authorization) return true
  sendJson(res, 401, { message: 'No API key found in request', hint: 'No `apikey` request header or url param was found.' })
  return false
}

// ---------------------------------------------------------------------------- server

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, PUBLIC_URL)
  const pathname = url.pathname
  try {
    if (req.method === 'OPTIONS') {
      const requested = req.headers['access-control-request-headers']
      res.writeHead(204, { ...CORS_HEADERS, ...(requested ? { 'access-control-allow-headers': requested } : {}) })
      return res.end()
    }
    if (pathname === '/health') return sendJson(res, 200, { ok: true, service: 'local-stack-gateway' })
    if (pathname.startsWith('/rest/v1')) {
      if (!checkApiKey(req, res)) return
      return proxyRest(req, res, url, pathname.slice('/rest/v1'.length))
    }
    if (pathname.startsWith('/auth/v1')) {
      if (!checkApiKey(req, res)) return
      return await handleAuth(req, res, url, pathname.slice('/auth/v1'.length) || '/')
    }
    if (pathname.startsWith('/storage/v1')) {
      return await handleStorage(req, res, url, pathname.slice('/storage/v1'.length) || '/')
    }
    return sendJson(res, 404, { message: 'Not found. The local stack serves /rest/v1, /auth/v1 and /storage/v1.' })
  } catch (error) {
    if (res.headersSent) return res.destroy()
    if (error?.tooLarge) return storageError(res, 413, 'Payload too large', 'The object exceeded the maximum allowed size', 'EntityTooLarge')
    if (error instanceof SyntaxError || error?.badRequest) return sendJson(res, 400, { message: error.message })
    console.error('gateway error:', error)
    return sendJson(res, 500, { message: error?.message || 'Internal error' })
  }
})

server.listen(PORT, '127.0.0.1', () => {
  console.log(`local-stack gateway listening on ${PUBLIC_URL} (PostgREST on 127.0.0.1:${POSTGREST_PORT})`)
})

for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => server.close(() => process.exit(0)))
