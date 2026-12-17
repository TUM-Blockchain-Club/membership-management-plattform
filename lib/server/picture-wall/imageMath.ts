import 'server-only'

/**
 * Float32 image maths for the picture-wall pipeline. Pure functions, no I/O.
 *
 * Planes are row-major `Float32Array`s of `w * h` values. Gaussian blurs run in floating point on
 * purpose: rounding to 8 bits between steps leaves visible ripples on a smooth wall.
 */

export type Plane = Float32Array

const reflectIndex = (index: number, size: number) => {
  // Same border rule as scipy's default "reflect": d c b a | a b c d | d c b a.
  while (index < 0 || index >= size) index = index < 0 ? -index - 1 : 2 * size - index - 1
  return index
}

function gaussianKernel(sigma: number): Float32Array {
  const radius = Math.max(1, Math.floor(4 * sigma + 0.5))
  const kernel = new Float32Array(2 * radius + 1)
  let sum = 0
  for (let i = -radius; i <= radius; i++) {
    const weight = Math.exp(-0.5 * (i / sigma) ** 2)
    kernel[i + radius] = weight
    sum += weight
  }
  for (let i = 0; i < kernel.length; i++) kernel[i] /= sum
  return kernel
}

function blurDirect(src: Plane, w: number, h: number, sigma: number): Plane {
  const kernel = gaussianKernel(sigma)
  const radius = (kernel.length - 1) / 2
  const tmp = new Float32Array(w * h)
  const padded = new Float32Array(w + 2 * radius)
  for (let y = 0; y < h; y++) {
    const row = y * w
    for (let i = 0; i < padded.length; i++) padded[i] = src[row + reflectIndex(i - radius, w)]
    for (let x = 0; x < w; x++) {
      let acc = 0
      for (let k = 0; k < kernel.length; k++) acc += kernel[k] * padded[x + k]
      tmp[row + x] = acc
    }
  }
  const out = new Float32Array(w * h)
  for (let k = 0; k < kernel.length; k++) {
    const weight = kernel[k]
    for (let y = 0; y < h; y++) {
      const from = reflectIndex(y + k - radius, h) * w
      const to = y * w
      for (let x = 0; x < w; x++) out[to + x] += weight * tmp[from + x]
    }
  }
  return out
}

function downscale(src: Plane, w: number, h: number, factor: number): { data: Plane; w: number; h: number } {
  const w2 = Math.ceil(w / factor)
  const h2 = Math.ceil(h / factor)
  const data = new Float32Array(w2 * h2)
  for (let y2 = 0; y2 < h2; y2++) {
    const y0 = y2 * factor
    const y1 = Math.min(h, y0 + factor)
    for (let x2 = 0; x2 < w2; x2++) {
      const x0 = x2 * factor
      const x1 = Math.min(w, x0 + factor)
      let sum = 0
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) sum += src[y * w + x]
      data[y2 * w2 + x2] = sum / ((y1 - y0) * (x1 - x0))
    }
  }
  return { data, w: w2, h: h2 }
}

function upscaleBilinear(src: Plane, w2: number, h2: number, w: number, h: number): Plane {
  const out = new Float32Array(w * h)
  const sx = w2 / w
  const sy = h2 / h
  for (let y = 0; y < h; y++) {
    const fy = Math.min(Math.max((y + 0.5) * sy - 0.5, 0), h2 - 1)
    const y0 = Math.floor(fy)
    const y1 = Math.min(y0 + 1, h2 - 1)
    const ty = fy - y0
    for (let x = 0; x < w; x++) {
      const fx = Math.min(Math.max((x + 0.5) * sx - 0.5, 0), w2 - 1)
      const x0 = Math.floor(fx)
      const x1 = Math.min(x0 + 1, w2 - 1)
      const tx = fx - x0
      const top = src[y0 * w2 + x0] * (1 - tx) + src[y0 * w2 + x1] * tx
      const bottom = src[y1 * w2 + x0] * (1 - tx) + src[y1 * w2 + x1] * tx
      out[y * w + x] = top * (1 - ty) + bottom * ty
    }
  }
  return out
}

/** Gaussian blur. Wide blurs are computed on a reduced copy: the result is smooth, so nothing is lost. */
export function blur(src: Plane, w: number, h: number, sigma: number): Plane {
  if (sigma <= 0.05) return Float32Array.from(src)
  if (sigma <= 6) return blurDirect(src, w, h, sigma)
  const factor = Math.max(2, Math.floor(sigma / 3))
  const small = downscale(src, w, h, factor)
  return upscaleBilinear(blurDirect(small.data, small.w, small.h, sigma / factor), small.w, small.h, w, h)
}

function slidingExtreme(
  line: Float32Array,
  out: Float32Array,
  size: number,
  half: number,
  takeMin: boolean,
  queue: Int32Array,
) {
  // Monotonic deque: O(n) whatever the window. Windows are clamped at the edges (outside pixels are ignored).
  let head = 0
  let tail = 0
  let next = 0
  for (let i = 0; i < size; i++) {
    const last = Math.min(size - 1, i + half)
    while (next <= last) {
      const value = line[next]
      while (tail > head && (takeMin ? line[queue[tail - 1]] >= value : line[queue[tail - 1]] <= value)) tail--
      queue[tail++] = next++
    }
    while (queue[head] < i - half) head++
    out[i] = line[queue[head]]
  }
}

/** Square min/max filter of odd `size` (the equivalent of Pillow's MinFilter/MaxFilter). */
export function extremeFilter(src: Plane, w: number, h: number, size: number, takeMin: boolean): Plane {
  const half = (size - 1) / 2
  const queue = new Int32Array(Math.max(w, h) + 1)
  const rows = new Float32Array(w * h)
  const line = new Float32Array(Math.max(w, h))
  const result = new Float32Array(Math.max(w, h))
  for (let y = 0; y < h; y++) {
    line.set(src.subarray(y * w, y * w + w))
    slidingExtreme(line, result, w, half, takeMin, queue)
    rows.set(result.subarray(0, w), y * w)
  }
  const out = new Float32Array(w * h)
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) line[y] = rows[y * w + x]
    slidingExtreme(line, result, h, half, takeMin, queue)
    for (let y = 0; y < h; y++) out[y * w + x] = result[y]
  }
  return out
}

/** Median of the values (the lower middle value for an even count; fine for 8-bit image data). */
export function median(values: ArrayLike<number>): number {
  const sorted = Float32Array.from(values as ArrayLike<number>).sort()
  return sorted.length ? sorted[Math.floor((sorted.length - 1) / 2)] : 0
}

/** Smooth `values` using only the pixels where `where` is 1; `fallback` where there is no such pixel nearby. */
export function averageOver(values: Plane, where: Plane, w: number, h: number, sigma: number, fallback: number): Plane {
  const n = w * h
  const weighted = new Float32Array(n)
  for (let i = 0; i < n; i++) weighted[i] = values[i] * where[i]
  const cover = blur(where, w, h, sigma)
  const mean = blur(weighted, w, h, sigma)
  const out = new Float32Array(n)
  for (let i = 0; i < n; i++) out[i] = cover[i] < 0.03 ? fallback : mean[i] / Math.max(cover[i], 1e-3)
  return out
}

/** Pixels of a mask that are part of its largest 4-connected region. */
export function largestRegion(mask: Uint8Array, w: number, h: number): Uint8Array {
  const labels = new Int32Array(w * h)
  const queue = new Int32Array(w * h)
  let best = 0
  let bestSize = 0
  let label = 0
  for (let start = 0; start < mask.length; start++) {
    if (!mask[start] || labels[start]) continue
    label++
    let head = 0
    let tail = 0
    const push = (p: number) => {
      if (mask[p] && !labels[p]) {
        labels[p] = label
        queue[tail++] = p
      }
    }
    push(start)
    while (head < tail) {
      const p = queue[head++]
      const x = p % w
      const y = (p - x) / w
      if (x > 0) push(p - 1)
      if (x < w - 1) push(p + 1)
      if (y > 0) push(p - w)
      if (y < h - 1) push(p + w)
    }
    if (tail > bestSize) {
      bestSize = tail
      best = label
    }
  }
  const out = new Uint8Array(w * h)
  if (best) for (let i = 0; i < out.length; i++) out[i] = labels[i] === best ? 1 : 0
  return out
}

/** Fill every region of 0s that does not touch the image border. */
export function fillHoles(mask: Uint8Array, w: number, h: number): Uint8Array {
  const outside = new Uint8Array(w * h)
  const queue = new Int32Array(w * h)
  let head = 0
  let tail = 0
  const seed = (p: number) => {
    if (!mask[p] && !outside[p]) {
      outside[p] = 1
      queue[tail++] = p
    }
  }
  for (let x = 0; x < w; x++) {
    seed(x)
    seed((h - 1) * w + x)
  }
  for (let y = 0; y < h; y++) {
    seed(y * w)
    seed(y * w + w - 1)
  }
  while (head < tail) {
    const p = queue[head++]
    const x = p % w
    const y = (p - x) / w
    if (x > 0) seed(p - 1)
    if (x < w - 1) seed(p + 1)
    if (y > 0) seed(p - w)
    if (y < h - 1) seed(p + w)
  }
  const out = new Uint8Array(w * h)
  for (let i = 0; i < out.length; i++) out[i] = outside[i] ? 0 : 1
  return out
}
