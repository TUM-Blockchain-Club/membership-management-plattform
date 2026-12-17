import 'server-only'

import type { RawImage } from './imaging'
import { WALL_PLATE_SIZE, wallPlateRgb } from './wallPlate'

/** A finished wall picture sits within 3 levels of the plate along its border; unprocessed pictures almost never do. */
const ON_WALL_MAX_MEDIAN_DISTANCE = 5

/**
 * True when the picture already has the shared wall behind it (processed earlier, or shot on the
 * onboarding wall): then there is nothing to do and no reason to spend an AI call.
 * Looks at the same border strip the cut-out trusts: the top 7% and the upper sides.
 */
export function isOnWall(photo: RawImage): boolean {
  const plate = wallPlateRgb()
  const { w, h } = photo
  const distances: number[] = []
  const step = Math.max(1, Math.floor(Math.min(w, h) / 200))
  for (let y = 0; y < h; y += step) {
    const top = y < 0.07 * h
    const upper = y < 0.7 * h
    for (let x = 0; x < w; x += step) {
      if (!(top || (upper && (x < 0.04 * w || x > 0.96 * w)))) continue
      const fx = Math.min(WALL_PLATE_SIZE - 1, Math.max(0, (x / w) * WALL_PLATE_SIZE - 0.5))
      const fy = Math.min(WALL_PLATE_SIZE - 1, Math.max(0, (y / h) * WALL_PLATE_SIZE - 0.5))
      const x0 = Math.floor(fx)
      const y0 = Math.floor(fy)
      const x1 = Math.min(WALL_PLATE_SIZE - 1, x0 + 1)
      const y1 = Math.min(WALL_PLATE_SIZE - 1, y0 + 1)
      const tx = fx - x0
      const ty = fy - y0
      let worst = 0
      for (let c = 0; c < 3; c++) {
        const at = (px: number, py: number) => plate[(py * WALL_PLATE_SIZE + px) * 3 + c]
        const expected =
          (at(x0, y0) * (1 - tx) + at(x1, y0) * tx) * (1 - ty) + (at(x0, y1) * (1 - tx) + at(x1, y1) * tx) * ty
        worst = Math.max(worst, Math.abs(photo.data[(y * w + x) * 3 + c] - expected))
      }
      distances.push(worst)
    }
  }
  if (!distances.length) return false
  distances.sort((a, b) => a - b)
  return distances[Math.floor((distances.length - 1) / 2)] <= ON_WALL_MAX_MEDIAN_DISTANCE
}
