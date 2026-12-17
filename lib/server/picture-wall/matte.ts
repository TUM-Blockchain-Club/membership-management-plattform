import 'server-only'

/**
 * Person cut-out from the AI image alone, without an ML model.
 *
 * The AI edit puts the person on a flat, smooth wall, so the wall can be fitted from the image border
 * and the person is whatever differs from it. Two outputs, both needed by the blend:
 *  - `solid`: the person as one filled region (largest connected region, holes filled);
 *  - `coverage`: a soft 0..1 value that is partial on thin hair strands and 0 on the wall between them.
 *
 * The soft coverage matters: a solid blob over the gaps between wisps would make the blend darken the
 * wall there and leave a grey halo around the hair.
 */
import { blur, fillHoles, largestRegion, median, type Plane } from './imageMath'

type RgbPlanes = { w: number; h: number; planes: [Plane, Plane, Plane] }

const MATTE_THRESHOLD = 9
const COVERAGE_RAMP: [number, number] = [4, 12]

export function toPlanes(rgb: Uint8Array | Uint8ClampedArray, w: number, h: number): RgbPlanes {
  const n = w * h
  const planes: [Plane, Plane, Plane] = [new Float32Array(n), new Float32Array(n), new Float32Array(n)]
  for (let i = 0; i < n; i++) {
    planes[0][i] = rgb[i * 3]
    planes[1][i] = rgb[i * 3 + 1]
    planes[2][i] = rgb[i * 3 + 2]
  }
  return { w, h, planes }
}

/** Robust planar fit of the wall colour (`a + b·x + c·y` per channel) over the pixels flagged in `usable`. */
function fitWall(image: RgbPlanes, usable: Uint8Array): [Plane, Plane, Plane] {
  const { w, h, planes } = image
  const n = w * h
  // Start from the median colour: the wall is nearly flat, and hair can reach the border strip.
  const medians = planes.map((plane) => median(plane.filter((_, i) => usable[i]))) as [number, number, number]
  const keep = new Uint8Array(n)
  for (let i = 0; i < n; i++) {
    keep[i] =
      usable[i] &&
      Math.max(
        Math.abs(planes[0][i] - medians[0]),
        Math.abs(planes[1][i] - medians[1]),
        Math.abs(planes[2][i] - medians[2]),
      ) < 20
        ? 1
        : 0
  }
  const models: [Plane, Plane, Plane] = [new Float32Array(n), new Float32Array(n), new Float32Array(n)]
  for (let round = 0; round < 4; round++) {
    for (let c = 0; c < 3; c++) {
      // Normal equations for [1, x, y]; x and y are centred on the image so the system stays well conditioned.
      let s1 = 0,
        sx = 0,
        sy = 0,
        sxx = 0,
        sxy = 0,
        syy = 0,
        t = 0,
        tx = 0,
        ty = 0
      for (let y = 0; y < h; y++) {
        const yn = y / h - 0.5
        for (let x = 0; x < w; x++) {
          const p = y * w + x
          if (!keep[p]) continue
          const xn = x / w - 0.5
          const v = planes[c][p]
          s1++
          sx += xn
          sy += yn
          sxx += xn * xn
          sxy += xn * yn
          syy += yn * yn
          t += v
          tx += xn * v
          ty += yn * v
        }
      }
      const [a, b, d] = solve3([s1, sx, sy, sx, sxx, sxy, sy, sxy, syy], [t, tx, ty])
      for (let y = 0; y < h; y++) {
        const yn = y / h - 0.5
        for (let x = 0; x < w; x++) models[c][y * w + x] = a + b * (x / w - 0.5) + d * yn
      }
    }
    const residual = new Float32Array(n)
    for (let i = 0; i < n; i++) {
      residual[i] = Math.max(
        Math.abs(planes[0][i] - models[0][i]),
        Math.abs(planes[1][i] - models[1][i]),
        Math.abs(planes[2][i] - models[2][i]),
      )
    }
    const spread = median(residual.filter((_, i) => keep[i])) * 1.4826 + 1
    for (let i = 0; i < n; i++) keep[i] = usable[i] && residual[i] < 3.5 * spread ? 1 : 0
  }
  return models
}

/** Solves a 3x3 linear system (row-major matrix) by Cramer's rule. */
function solve3(m: number[], v: number[]): [number, number, number] {
  const det = (a: number[]) =>
    a[0] * (a[4] * a[8] - a[5] * a[7]) - a[1] * (a[3] * a[8] - a[5] * a[6]) + a[2] * (a[3] * a[7] - a[4] * a[6])
  const d = det(m)
  if (Math.abs(d) < 1e-9) return [v[0] / Math.max(m[0], 1), 0, 0]
  const column = (index: number) => m.map((value, i) => (i % 3 === index ? v[Math.floor(i / 3)] : value))
  return [det(column(0)) / d, det(column(1)) / d, det(column(2)) / d]
}

type Matte = { solid: Uint8Array; coverage: Plane }

export function wallMatte(image: RgbPlanes, threshold = MATTE_THRESHOLD): Matte {
  const { w, h, planes } = image
  const n = w * h
  const border = new Uint8Array(n)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const top = y < 0.07 * h
      const side = (x < 0.04 * w || x > 0.96 * w) && y < 0.7 * h
      border[y * w + x] = top || side ? 1 : 0
    }
  }
  const wall = fitWall(image, border)
  const distance = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    distance[i] = Math.max(
      Math.abs(planes[0][i] - wall[0][i]),
      Math.abs(planes[1][i] - wall[1][i]),
      Math.abs(planes[2][i] - wall[2][i]),
    )
  }
  const smooth = blur(distance, w, h, 1.2)
  const person = new Uint8Array(n)
  const coverage = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    person[i] = smooth[i] > threshold ? 1 : 0
    coverage[i] = Math.min(1, Math.max(0, (smooth[i] - COVERAGE_RAMP[0]) / (COVERAGE_RAMP[1] - COVERAGE_RAMP[0])))
  }
  return { solid: fillHoles(largestRegion(person, w, h), w, h), coverage }
}

/** The matte as 8-bit images, softened the way the blend expects (solid σ=1.0, coverage σ=0.8). */
export function matteToBytes(matte: Matte, w: number, h: number): { solid: Uint8Array; coverage: Uint8Array } {
  const solidPlane = blur(Float32Array.from(matte.solid), w, h, 1)
  const coveragePlane = blur(matte.coverage, w, h, 0.8)
  const toByte = (plane: Plane) => Uint8Array.from(plane, (v) => Math.min(255, Math.max(0, Math.floor(v * 255))))
  return { solid: toByte(solidPlane), coverage: toByte(coveragePlane) }
}
