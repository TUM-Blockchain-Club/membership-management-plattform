import 'server-only'

/**
 * Put the member in front of the shared wall.
 *
 * The AI edit supplies the new wall and the outline (hair strands, edges); the member's own pixels stay
 * untouched inside. Steps, in order:
 *  1. lock the AI wall to the shared plate colour and light, so every member has the same wall;
 *  2. the person "core" is where both cut-outs agree, eroded a little: those pixels are kept exactly;
 *  3. tone-match the AI outline to the original, so no bright or dark rim shows around the person;
 *  4. near the outline, where the two images disagree (old background between strands), take the AI wall;
 *  5. blend: original inside, AI outside, soft in between.
 * A TypeScript port of the offline script used for the first 126 pictures (see docs/architecture/member-picture-wall.md).
 */
import { averageOver, blur, extremeFilter, median, type Plane } from './imageMath'
import { resizeRaw, type RawImage } from './imaging'

type BlendInput = {
  /** The member's picture, RGB. */
  photo: RawImage
  /** The AI edit, RGB, already scaled to the photo's size. */
  ai: RawImage
  /** The shared wall, RGB, already scaled to the photo's size (only its colour and light are used). */
  plate: RawImage
  /** Person cut-out of the AI image, one byte per pixel, at the photo's size: 255 = person. */
  solid: Uint8Array
  /** Soft coverage of the AI image, same size: partial on hair strands, 0 on the wall between them. */
  coverage: Uint8Array
}

export type BlendMetrics = {
  /** Share of the picture that is person. */
  personShare: number
  /** Share of the picture that is the safe inner part of the person (where the AI must not have changed anything). */
  innerShare: number
  /** How much the AI redrew the person's inner pixels, in 8-bit levels after removing a uniform shift. */
  drift: number
  /** Share of the inner pixels where the AI's version is far from the member's (a moved or redrawn person). */
  mismatch: number
  /** Share of the inner pixels the blend changed at all. */
  innerChanged: number
  /** Share of the person's pixels kept exactly as uploaded. */
  keptExactly: number
  /** Share of the AI image's far-from-person pixels that are one flat wall colour (low if old background survived). */
  wallClean: number
}

export class BlendError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'BlendError'
  }
}

const split = (rgb: Uint8Array, n: number): [Plane, Plane, Plane] => {
  const planes: [Plane, Plane, Plane] = [new Float32Array(n), new Float32Array(n), new Float32Array(n)]
  for (let i = 0; i < n; i++) {
    planes[0][i] = rgb[i * 3]
    planes[1][i] = rgb[i * 3 + 1]
    planes[2][i] = rgb[i * 3 + 2]
  }
  return planes
}

/** A pixel of the person counts as redrawn when the AI's version differs by more than this many levels. */
const MISMATCH_LEVELS = 48

const clamp255 = (v: number) => (v < 0 ? 0 : v > 255 ? 255 : v)

export async function blendWall(input: BlendInput): Promise<{ rgb: Uint8Array; metrics: BlendMetrics }> {
  const { w, h } = input.photo
  const n = w * h
  if (input.ai.w !== w || input.ai.h !== h || input.plate.w !== w || input.plate.h !== h) {
    throw new BlendError('The photo, the AI edit and the plate must have the same size.')
  }
  const I = split(input.photo.data, n)
  const O = split(input.ai.data, n)
  const P = split(input.plate.data, n)
  const coverage = Float32Array.from(input.coverage)
  const alpha = new Float32Array(n)
  for (let i = 0; i < n; i++) alpha[i] = coverage[i] / 255

  // How far the AI redrew the person: before any colour correction, on the pixels both cut-outs trust.
  const inner = innerRegion(input, w, h)

  // 1. one wall colour for everyone
  const nearPerson = extremeFilter(coverage, w, h, 31, false)
  const away = new Float32Array(n)
  let awayCount = 0
  for (let i = 0; i < n; i++) {
    if (nearPerson[i] < 8) {
      away[i] = 1
      awayCount++
    }
  }
  if (awayCount < n * 0.02) throw new BlendError('There is no visible background in the AI edit.')
  const wallMedian = O.map((plane) => median(plane.filter((_, i) => away[i] === 1))) as [number, number, number]
  const clean = new Float32Array(n)
  let cleanCount = 0
  for (let i = 0; i < n; i++) {
    clean[i] =
      away[i] === 1 &&
      Math.max(
        Math.abs(O[0][i] - wallMedian[0]),
        Math.abs(O[1][i] - wallMedian[1]),
        Math.abs(O[2][i] - wallMedian[2]),
      ) < 14
        ? 1
        : 0
    cleanCount += clean[i]
  }
  const wallClean = cleanCount / awayCount
  const big = Math.floor(w / 12)
  for (let c = 0; c < 3; c++) {
    const target = blur(P[c], w, h, big)
    const current = averageOver(O[c], clean, w, h, big, wallMedian[c])
    for (let i = 0; i < n; i++) O[c][i] = clamp255(O[c][i] + (target[i] - current[i]) * (1 - alpha[i]))
  }

  // 2. the person core: both cut-outs agree, then a small erosion
  const hard = new Float32Array(n)
  for (let i = 0; i < n; i++) hard[i] = Math.min(input.solid[i], input.coverage[i]) > 245 ? 255 : 0
  // shoulders run off the bottom edge, where the matte fades
  if (h > 13) for (let y = h - 12; y < h; y++) hard.copyWithin(y * w, (h - 13) * w, (h - 12) * w)
  const core = extremeFilter(hard, w, h, 2 * Math.floor(w / 130) + 1, true)
  const keep = blur(core, w, h, 2.5)
  for (let i = 0; i < n; i++) keep[i] = Math.min(keep[i], hard[i]) / 255

  // 3. tone-match the AI outline to the original
  const deep = new Float32Array(n)
  for (let i = 0; i < n; i++) deep[i] = keep[i] > 0.99 ? 1 : 0
  const adjusted: [Plane, Plane, Plane] = [new Float32Array(n), new Float32Array(n), new Float32Array(n)]
  const difference = new Float32Array(n)
  for (let c = 0; c < 3; c++) {
    for (let i = 0; i < n; i++) difference[i] = I[c][i] - O[c][i] + 128
    const offset = averageOver(difference, deep, w, h, Math.floor(w / 50), 128)
    for (let i = 0; i < n; i++) {
      const shift = Math.min(40, Math.max(-40, offset[i] - 128))
      adjusted[c][i] = clamp255(O[c][i] + shift * alpha[i])
    }
  }

  // 4. near the outline, old background can show between strands: where the two images disagree, take the AI
  const smallW = Math.floor(w / 4)
  const smallH = Math.floor(h / 4)
  const hardBytes = await resizeRaw({ w, h, channels: 1, data: Uint8Array.from(hard) }, smallW, smallH, 'cubic')
  const eroded = extremeFilter(Float32Array.from(hardBytes.data), smallW, smallH, 2 * Math.floor(w / 60) + 1, true)
  const insideBytes = await resizeRaw(
    { w: smallW, h: smallH, channels: 1, data: Uint8Array.from(eroded, (v) => Math.round(v)) },
    w,
    h,
    'cubic',
  )
  const detail = Math.max(1, Math.floor(w / 300))
  const gap = new Float32Array(n)
  for (let c = 0; c < 3; c++) {
    const a = blur(I[c], w, h, detail)
    const b = blur(adjusted[c], w, h, detail)
    for (let i = 0; i < n; i++) gap[i] = Math.max(gap[i], Math.abs(a[i] - b[i]))
  }
  const disagreeRaw = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    const rim = insideBytes.data[i] < 128 ? 1 : 0
    disagreeRaw[i] = Math.min(1, Math.max(0, (gap[i] - 28) / 20)) * rim * 255
  }
  const disagree = blur(disagreeRaw, w, h, 2)
  for (let i = 0; i < n; i++) keep[i] *= 1 - disagree[i] / 255

  // 5. original inside, AI outside
  const rgb = new Uint8Array(n * 3)
  for (let i = 0; i < n; i++) {
    const k = keep[i]
    for (let c = 0; c < 3; c++) {
      rgb[i * 3 + c] = k >= 0.999 ? I[c][i] : Math.round(clamp255(k * I[c][i] + (1 - k) * adjusted[c][i]))
    }
  }

  return { rgb, metrics: { ...measure(input, I, rgb, keep, inner, n), wallClean } }
}

/** The part of the person both cut-outs trust, eroded by about a thirtieth of the width. */
function innerRegion(input: BlendInput, w: number, h: number): Uint8Array {
  const both = new Float32Array(w * h)
  for (let i = 0; i < both.length; i++) both[i] = input.solid[i] > 127 && input.coverage[i] > 127 ? 255 : 0
  const eroded = extremeFilter(both, w, h, 2 * Math.floor(w / 30) + 1, true)
  return Uint8Array.from(eroded, (v) => (v > 245 ? 1 : 0))
}

function measure(
  input: BlendInput,
  I: [Plane, Plane, Plane],
  rgb: Uint8Array,
  keep: Float32Array,
  inner: Uint8Array,
  n: number,
): Omit<BlendMetrics, 'wallClean'> {
  let person = 0
  let innerCount = 0
  let changed = 0
  let exact = 0
  const diffs: [number[], number[], number[]] = [[], [], []]
  for (let i = 0; i < n; i++) {
    const isPerson = input.solid[i] > 127
    if (isPerson) {
      person++
      if (keep[i] >= 0.999) exact++
    }
    if (!inner[i]) continue
    innerCount++
    let moved = false
    for (let c = 0; c < 3; c++) {
      diffs[c].push(input.ai.data[i * 3 + c] - I[c][i])
      if (rgb[i * 3 + c] !== I[c][i]) moved = true
    }
    if (moved) changed++
  }
  let drift = 0
  let mismatched = 0
  if (innerCount > 0) {
    const centres = diffs.map((values) => median(values))
    let total = 0
    for (let j = 0; j < innerCount; j++) {
      let worst = 0
      for (let c = 0; c < 3; c++) {
        const deviation = Math.abs(diffs[c][j] - centres[c])
        total += deviation
        worst = Math.max(worst, deviation)
      }
      if (worst > MISMATCH_LEVELS) mismatched++
    }
    drift = total / (innerCount * 3)
  }
  return {
    personShare: person / n,
    innerShare: innerCount / n,
    drift,
    mismatch: innerCount ? mismatched / innerCount : 0,
    innerChanged: innerCount ? changed / innerCount : 0,
    keptExactly: person ? exact / person : 0,
  }
}
