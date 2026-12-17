import { expect, test } from '@playwright/test'
import sharp from 'sharp'
import { averageOver, blur, extremeFilter, fillHoles, largestRegion, median } from '@/lib/server/picture-wall/imageMath'
import { PictureWallInputError, decodeRgb, type RawImage } from '@/lib/server/picture-wall/imaging'
import { toPlanes, wallMatte } from '@/lib/server/picture-wall/matte'
import {
  OpenAiError,
  OpenAiSpendLimitError,
  WALL_EDIT_ENDPOINT,
  createWallEditRequest,
  editCostUsd,
  redactSecrets,
} from '@/lib/server/picture-wall/openai'
import {
  PictureRejectedError,
  PictureSkippedError,
  QUALITY_GATES,
  checkQualityGates,
  renderWallPicture,
} from '@/lib/server/picture-wall/pipeline'
import { memberPictureObjectName, wallPictureObjectName } from '@/lib/server/picture-wall/storagePath'
import { isOnWall } from '@/lib/server/picture-wall/wallCheck'
import { WALL_PLATE_SIZE, wallPlateRgb } from '@/lib/server/picture-wall/wallPlate'

// --- synthetic portraits: no real member photo ever enters the repository -------------------------------

type Backdrop = (x: number, y: number) => [number, number, number]

/** A flat-shaded "person" (head, hair, shoulders) in front of any backdrop, optionally moved sideways. */
function portrait(size: number, backdrop: Backdrop, shift = 0): RawImage {
  const data = new Uint8Array(size * size * 3)
  const hash = (x: number, y: number) => ((x * 73856093) ^ (y * 19349663)) % 7
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = (x - shift) / size
      const v = y / size
      let colour = backdrop(x, y)
      const neck = Math.abs(u - 0.5) < 0.06 && v > 0.5 && v < 0.7
      const shoulders = ((u - 0.5) / 0.4) ** 2 + ((v - 0.97) / 0.33) ** 2 < 1
      const head = ((u - 0.5) / 0.14) ** 2 + ((v - 0.38) / 0.19) ** 2 < 1
      const hair = ((u - 0.5) / 0.16) ** 2 + ((v - 0.37) / 0.21) ** 2 < 1 && v < 0.32
      if (shoulders) colour = [70, 80, 150]
      if (neck) colour = [195, 145, 115]
      if (head) colour = [205, 155, 125]
      if (hair) colour = [45, 32, 26]
      const noise = shoulders || neck || head || hair ? hash(x, y) - 3 : 0
      for (let c = 0; c < 3; c++) data[(y * size + x) * 3 + c] = Math.max(0, Math.min(255, colour[c] + noise))
    }
  }
  return { w: size, h: size, channels: 3, data }
}

const oldRoom: Backdrop = (x, y) => [40 + (x % 5), 100 + (y % 3), 170]
const wall: Backdrop = (x) => [229 - x / 400, 233, 216]
const stripes: Backdrop = (x, y) => (((x >> 3) + (y >> 3)) % 2 ? [20, 20, 20] : [235, 235, 235])

const png = (image: RawImage) =>
  sharp(image.data, { raw: { width: image.w, height: image.h, channels: image.channels } })
    .png()
    .toBuffer()
const jpeg = (image: RawImage) =>
  sharp(image.data, { raw: { width: image.w, height: image.h, channels: image.channels } })
    .jpeg({ quality: 95 })
    .toBuffer()

const COST = 0.033
const answer = (image: RawImage) => async () => ({ png: await png(image), costUsd: COST })

// --- image maths ----------------------------------------------------------------------------------------

test.describe('image maths', () => {
  const w = 23
  const h = 17
  const random = () => {
    let seed = 7
    return Float32Array.from({ length: w * h }, () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % 256)
  }

  test('min and max filters equal a brute-force window, including at the borders', () => {
    const src = random()
    for (const size of [3, 5, 9]) {
      const half = (size - 1) / 2
      for (const takeMin of [true, false]) {
        const out = extremeFilter(src, w, h, size, takeMin)
        for (let y = 0; y < h; y++) {
          for (let x = 0; x < w; x++) {
            let expected = takeMin ? Infinity : -Infinity
            for (let dy = -half; dy <= half; dy++) {
              for (let dx = -half; dx <= half; dx++) {
                const yy = y + dy
                const xx = x + dx
                if (yy < 0 || xx < 0 || yy >= h || xx >= w) continue
                expected = takeMin ? Math.min(expected, src[yy * w + xx]) : Math.max(expected, src[yy * w + xx])
              }
            }
            expect(out[y * w + x]).toBe(expected)
          }
        }
      }
    }
  })

  test('blur keeps a constant plane constant and spreads an impulse symmetrically with unit mass', () => {
    const flat = new Float32Array(w * h).fill(100)
    for (const sigma of [1, 2.5, 8, 40]) {
      for (const value of blur(flat, w, h, sigma)) expect(value).toBeCloseTo(100, 3)
    }
    const big = 41
    const impulse = new Float32Array(big * big)
    impulse[20 * big + 20] = 1000
    const out = blur(impulse, big, big, 2)
    expect(out.reduce((a, b) => a + b, 0)).toBeCloseTo(1000, 1)
    expect(out[20 * big + 18]).toBeCloseTo(out[20 * big + 22], 4)
    expect(out[18 * big + 20]).toBeCloseTo(out[22 * big + 20], 4)
  })

  test('a wide blur (computed on a reduced copy) follows the direct blur on smooth data', () => {
    const size = 120
    const ramp = Float32Array.from({ length: size * size }, (_, i) => 100 + ((i % size) + Math.floor(i / size)) / 4)
    const wide = blur(ramp, size, size, 12)
    // inside, away from the borders, a blurred linear ramp is the ramp itself
    expect(wide[60 * size + 60]).toBeCloseTo(ramp[60 * size + 60], 0)
  })

  test('average over only counts the selected pixels and falls back where none are near', () => {
    const values = Float32Array.from({ length: w * h }, (_, i) => (i % w < 12 ? 50 : 200))
    const where = Float32Array.from({ length: w * h }, (_, i) => (i % w < 12 ? 1 : 0))
    const out = averageOver(values, where, w, h, 2, -1)
    expect(out[8 * w + 4]).toBeCloseTo(50, 1)
    expect(out[8 * w + 22]).toBe(-1)
  })

  test('median, largest region and hole filling', () => {
    expect(median([5, 1, 9, 3, 7])).toBe(5)
    const mask = new Uint8Array(10 * 10)
    const set = (x0: number, y0: number, x1: number, y1: number) => {
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) mask[y * 10 + x] = 1
    }
    set(0, 0, 5, 5) // 36 px with a hole below
    mask[2 * 10 + 2] = 0
    set(8, 8, 9, 9) // 4 px island
    const largest = largestRegion(mask, 10, 10)
    expect(largest[0]).toBe(1)
    expect(largest[9 * 10 + 9]).toBe(0)
    const filled = fillHoles(largest, 10, 10)
    expect(filled[2 * 10 + 2]).toBe(1)
    expect(filled[7 * 10 + 7]).toBe(0)
  })
})

// --- cut-out from the AI image ---------------------------------------------------------------------------

test('the wall matte finds the person on a flat wall, even when hair touches the top border', () => {
  const size = 256
  const image = portrait(size, wall)
  // a wisp of hair running into the border strip must not be taken for wall
  for (let y = 0; y < 8; y++)
    for (let x = 120; x < 124; x++) for (let c = 0; c < 3; c++) image.data[(y * size + x) * 3 + c] = 40
  const { solid, coverage } = wallMatte(toPlanes(image.data, size, size))
  const at = (x: number, y: number) => y * size + x
  expect(solid[at(128, 96)]).toBe(1) // face
  expect(solid[at(128, 245)]).toBe(1) // shoulders
  expect(solid[at(10, 10)]).toBe(0) // wall
  expect(coverage[at(10, 10)]).toBe(0)
  expect(coverage[at(128, 96)]).toBe(1)
})

// --- storage paths ---------------------------------------------------------------------------------------

test.describe('member picture object names', () => {
  const base = 'https://abc.supabase.co'
  const url = (path: string) => `${base}/storage/v1/object/public/member-pictures/${path}`

  test('accepts our own public URLs, with or without the cache buster', () => {
    expect(memberPictureObjectName(url('27.jpg?t=1796745838841'), base)).toBe('27.jpg')
    expect(memberPictureObjectName(url('185-headshot-ws2627.jpg'), `${base}/`)).toBe('185-headshot-ws2627.jpg')
  })

  test('rejects other hosts, other buckets, folders and traversal', () => {
    expect(
      memberPictureObjectName('https://evil.example/storage/v1/object/public/member-pictures/1.jpg', base),
    ).toBeNull()
    expect(memberPictureObjectName(`${base}/storage/v1/object/public/other-bucket/1.jpg`, base)).toBeNull()
    expect(memberPictureObjectName(url('folder/1.jpg'), base)).toBeNull()
    expect(memberPictureObjectName(url('..%2F..%2Fsecret.jpg'), base)).toBeNull()
    expect(memberPictureObjectName(url('a..b.jpg'), base)).toBeNull()
    expect(memberPictureObjectName(null, base)).toBeNull()
    expect(memberPictureObjectName(url('1.jpg'), undefined)).toBeNull()
  })

  test('new files get a fresh name that never reuses the upload', () => {
    expect(wallPictureObjectName(27, 1234)).toBe('27-wall-1234.jpg')
  })
})

// --- OpenAI request --------------------------------------------------------------------------------------

test.describe('OpenAI edit request', () => {
  const key = 'sk-proj-TESTKEY1234567890abcdef'
  const okBody = {
    data: [{ b64_json: Buffer.from('PNGDATA').toString('base64') }],
    usage: { output_tokens: 1000, input_tokens_details: { image_tokens: 500, text_tokens: 100 } },
  }
  const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status })

  test('sends the key as a bearer header and the fields the pipeline relies on, and prices the response', async () => {
    let seen: { url: string; init: RequestInit } | null = null
    const request = createWallEditRequest(key, {
      fetch: (async (url: string, init: RequestInit) => {
        seen = { url, init }
        return reply(200, okBody)
      }) as unknown as typeof fetch,
    })
    const result = await request(new Uint8Array([1, 2, 3]))
    expect(Buffer.from(result.png).toString()).toBe('PNGDATA')
    expect(result.costUsd).toBeCloseTo((500 * 8 + 100 * 5 + 1000 * 30) / 1e6, 8)
    expect(seen!.url).toBe(WALL_EDIT_ENDPOINT)
    expect((seen!.init.headers as Record<string, string>).Authorization).toBe(`Bearer ${key}`)
    const form = seen!.init.body as FormData
    expect(form.get('size')).toBe('1024x1024')
    expect(form.get('quality')).toBe('low')
    expect(String(form.get('prompt'))).toContain('Replace only the background')
    expect((form.get('image[]') as File).type).toBe('image/png')
    expect([...form.values()].every((value) => typeof value !== 'string' || !value.includes(key))).toBe(true)
  })

  test('retries a rate limit, then succeeds', async () => {
    let calls = 0
    const waits: number[] = []
    const request = createWallEditRequest(key, {
      fetch: (async () =>
        ++calls < 3
          ? reply(429, { error: { code: 'rate_limit_exceeded', message: 'slow down' } })
          : reply(200, okBody)) as unknown as typeof fetch,
      sleep: async (ms) => void waits.push(ms),
    })
    await request(new Uint8Array([1]))
    expect(calls).toBe(3)
    expect(waits).toHaveLength(2)
  })

  test('gives up after the retries, and says so without leaking the key', async () => {
    const request = createWallEditRequest(key, {
      fetch: (async () =>
        reply(500, { error: { code: 'server_error', message: `boom for ${key}` } })) as unknown as typeof fetch,
      sleep: async () => undefined,
      retries: 1,
    })
    const error = await request(new Uint8Array([1])).catch((e) => e)
    expect(error).toBeInstanceOf(OpenAiError)
    expect(error.message).not.toContain('TESTKEY')
  })

  test('an exhausted budget is its own error and is not retried', async () => {
    let calls = 0
    const request = createWallEditRequest(key, {
      fetch: (async () => (
        calls++,
        reply(429, { error: { code: 'insufficient_quota', message: 'You exceeded your current quota' } })
      )) as unknown as typeof fetch,
      sleep: async () => undefined,
    })
    await expect(request(new Uint8Array([1]))).rejects.toBeInstanceOf(OpenAiSpendLimitError)
    expect(calls).toBe(1)
  })

  test('cost and redaction helpers', () => {
    expect(editCostUsd(undefined)).toBe(0)
    expect(redactSecrets('bad key sk-proj-abcdef123456 here')).toBe('bad key sk-… here')
  })
})

// --- quality gates ---------------------------------------------------------------------------------------

test('quality gates pass the observed range and name the first failed check', () => {
  const good = {
    personShare: 0.45,
    innerShare: 0.34,
    drift: 5,
    mismatch: 0.01,
    innerChanged: 0.01,
    keptExactly: 0.85,
    wallClean: 1,
  }
  expect(checkQualityGates(good)).toBeNull()
  // the extremes seen in the 126 pictures processed offline
  expect(
    checkQualityGates({
      ...good,
      personShare: 0.326,
      innerShare: 0.234,
      drift: 14.8,
      mismatch: 0.095,
      innerChanged: 0.36,
      keptExactly: 0.42,
    }),
  ).toBeNull()
  expect(checkQualityGates({ ...good, personShare: 0.05 })).toBe('person-too-small')
  expect(checkQualityGates({ ...good, personShare: 0.95 })).toBe('person-too-large')
  expect(checkQualityGates({ ...good, innerShare: 0.01 })).toBe('no-inner-person')
  expect(checkQualityGates({ ...good, wallClean: 0.5 })).toBe('wall-not-flat')
  expect(checkQualityGates({ ...good, drift: QUALITY_GATES.maxDrift + 1 })).toBe('ai-changed-person')
  expect(checkQualityGates({ ...good, mismatch: QUALITY_GATES.maxMismatch + 0.01 })).toBe('ai-changed-person')
  expect(checkQualityGates({ ...good, innerChanged: 0.9 })).toBe('blend-changed-person')
  expect(checkQualityGates({ ...good, keptExactly: 0.1 })).toBe('person-mostly-replaced')
})

// --- the whole pipeline, with a fake image model -------------------------------------------------------------

test.describe('pipeline', () => {
  const size = 600

  test('puts the shared wall behind the person and leaves the person alone', async () => {
    const photo = portrait(size, oldRoom)
    expect(isOnWall(photo)).toBe(false)
    const ai = portrait(1024, wall)
    const sent: number[] = []
    const result = await renderWallPicture(await jpeg(photo), async (bytes) => {
      sent.push(bytes.length)
      return { png: await png(ai), costUsd: COST }
    })
    expect(sent).toHaveLength(1)
    expect(result.costUsd).toBe(COST)
    expect(checkQualityGates(result.metrics)).toBeNull()

    const out = await decodeRgb(result.jpeg)
    expect(out.w).toBe(size)
    expect(out.h).toBe(size)
    const px = (image: RawImage, x: number, y: number) => [0, 1, 2].map((c) => image.data[(y * image.w + x) * 3 + c])
    const near = (a: number[], b: number[], tolerance: number) => a.every((v, i) => Math.abs(v - b[i]) <= tolerance)
    // the face and the shirt are the member's own pixels (up to JPEG)
    for (const [x, y] of [
      [300, 230],
      [300, 560],
      [300, 330],
    ])
      expect(near(px(out, x, y), px(photo, x, y), 8)).toBe(true)
    // the old room is gone: the corner is the shared wall
    const plate = wallPlateRgb()
    const plateCorner = [0, 1, 2].map((c) => plate[(1 * WALL_PLATE_SIZE + 1) * 3 + c])
    expect(near(px(out, 4, 4), plateCorner, 12)).toBe(true)
    expect(isOnWall(out)).toBe(true)
  })

  test('a picture that already has the wall costs nothing', async () => {
    const onWall = portrait(size, (x, y) => {
      const plate = wallPlateRgb()
      const px = Math.min(WALL_PLATE_SIZE - 1, Math.floor((x / size) * WALL_PLATE_SIZE))
      const py = Math.min(WALL_PLATE_SIZE - 1, Math.floor((y / size) * WALL_PLATE_SIZE))
      return [0, 1, 2].map((c) => plate[(py * WALL_PLATE_SIZE + px) * 3 + c]) as [number, number, number]
    })
    let calls = 0
    const error = await renderWallPicture(
      await jpeg(onWall),
      async () => (calls++, { png: new Uint8Array(), costUsd: 1 }),
    ).catch((e) => e)
    expect(error).toBeInstanceOf(PictureSkippedError)
    expect(error.reason).toBe('already-on-wall')
    expect(calls).toBe(0)
  })

  test('rejects an edit where the model moved the person, and reports what it cost', async () => {
    const photo = portrait(size, oldRoom)
    const error = await renderWallPicture(await jpeg(photo), answer(portrait(1024, wall, 250))).catch((e) => e)
    expect(error).toBeInstanceOf(PictureRejectedError)
    expect(error.costUsd).toBe(COST)
    expect(error.reason).toBe('ai-changed-person')
    expect(checkQualityGates(error.metrics)).toBe(error.reason)
  })

  test('rejects an edit that left a busy background', async () => {
    const photo = portrait(size, oldRoom)
    const error = await renderWallPicture(await jpeg(photo), answer(portrait(1024, stripes))).catch((e) => e)
    expect(error).toBeInstanceOf(PictureRejectedError)
    expect(error.reason).toBe('no-clean-background')
    expect(error.costUsd).toBe(COST)
  })

  test('refuses files that are not pictures or are too small', async () => {
    const never = async () => ({ png: new Uint8Array(), costUsd: 0 })
    await expect(renderWallPicture(Buffer.from('not an image'), never)).rejects.toBeInstanceOf(PictureWallInputError)
    const tiny = portrait(32, oldRoom)
    await expect(renderWallPicture(await jpeg(tiny), never)).rejects.toBeInstanceOf(PictureWallInputError)
  })
})
