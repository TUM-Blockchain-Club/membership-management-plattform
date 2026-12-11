/**
 * Member picture -> the same picture in front of the shared wall. Pure image work: the OpenAI call is
 * injected, so tests (and a dry run) never spend money. See docs/architecture/member-picture-wall.md.
 */
import { BlendError, blendWall, type BlendMetrics } from './blend'
import { decodeRgb, encodeJpeg, encodePng, resizeRaw, type RawImage } from './imaging'
import { matteToBytes, toPlanes, wallMatte } from './matte'
import { isOnWall } from './wall-check'
import { WALL_PLATE_SIZE, wallPlateRgb } from './wall-plate'

/** The AI edit is requested and returned at this size, whatever the picture's shape. */
export const AI_EDIT_SIZE = 1024

export type WallEditResult = { png: Uint8Array; costUsd: number }
/** Sends the square picture (PNG) to the image model and returns the edited PNG. */
export type WallEditRequest = (png: Uint8Array) => Promise<WallEditResult>

/**
 * Checks on the finished picture, calibrated on the 126 pictures first processed offline. All of them pass
 * with room to spare (observed: person share 0.33-0.70, inner share 0.23-0.59, drift 2.5-14.8, redrawn
 * inner pixels 0-9.5%, changed inner pixels 0-36%, kept exactly 42-93%, flat wall 100%).
 * Sensitivity, measured by shifting real AI results sideways: a 1% shift gives drift 8-23 and 1-14%
 * redrawn, 2% gives drift 10-28 and 4-21%, 4% is rejected for most. So the limits catch an edit that
 * moved or resized the person by about 2% or more. A picture that fails keeps the member's own upload.
 */
export const QUALITY_GATES = {
  /** The cut-out must find a person of plausible size. */
  personShare: { min: 0.12, max: 0.85 },
  /** The safe inner part of the person must be large enough to judge. */
  minInnerShare: 0.05,
  /** If the AI redrew the person (moved, resized, other face), this explodes. */
  maxDrift: 25,
  /** Share of the person's inner pixels that the AI redrew by more than a few levels. */
  maxMismatch: 0.15,
  /** The blend may only touch part of the inner pixels. */
  maxInnerChanged: 0.6,
  /** Most of the person must still be the member's own pixels. */
  minKeptExactly: 0.25,
  /** The AI wall must be flat: old background that survived the edit shows up here. */
  minWallClean: 0.9,
} as const

export class PictureRejectedError extends Error {
  constructor(
    public reason: string,
    public metrics: BlendMetrics | null,
    public costUsd = 0,
  ) {
    super(`Picture rejected: ${reason}`)
    this.name = 'PictureRejectedError'
  }
}

/** The first failed check, or null when the picture is good. */
/** Nothing to do for this picture; not an error. */
export class PictureSkippedError extends Error {
  constructor(public reason: string) {
    super(`Picture skipped: ${reason}`)
    this.name = 'PictureSkippedError'
  }
}

export function checkQualityGates(metrics: BlendMetrics): string | null {
  const g = QUALITY_GATES
  if (metrics.personShare < g.personShare.min) return 'person-too-small'
  if (metrics.personShare > g.personShare.max) return 'person-too-large'
  if (metrics.innerShare < g.minInnerShare) return 'no-inner-person'
  if (metrics.wallClean < g.minWallClean) return 'wall-not-flat'
  if (metrics.drift > g.maxDrift || metrics.mismatch > g.maxMismatch) return 'ai-changed-person'
  if (metrics.innerChanged > g.maxInnerChanged) return 'blend-changed-person'
  if (metrics.keptExactly < g.minKeptExactly) return 'person-mostly-replaced'
  return null
}

export type WallPicture = { rgb: RawImage; metrics: BlendMetrics }

/** Everything after the AI call: cut out the person from the AI image, blend, check. */
export async function blendWithAiImage(photo: RawImage, aiImage: RawImage): Promise<WallPicture> {
  const { w, h } = photo
  const matte = wallMatte(toPlanes(aiImage.data, aiImage.w, aiImage.h))
  const bytes = matteToBytes(matte, aiImage.w, aiImage.h)
  const fit = (data: Uint8Array, channels: 1 | 3, width: number, height: number, kernel: 'lanczos3' | 'cubic') =>
    resizeRaw({ w: width, h: height, channels, data }, w, h, kernel)
  const [ai, solid, coverage, plate] = await Promise.all([
    fit(aiImage.data, 3, aiImage.w, aiImage.h, 'lanczos3'),
    fit(bytes.solid, 1, aiImage.w, aiImage.h, 'cubic'),
    fit(bytes.coverage, 1, aiImage.w, aiImage.h, 'cubic'),
    fit(wallPlateRgb(), 3, WALL_PLATE_SIZE, WALL_PLATE_SIZE, 'lanczos3'),
  ])
  const { rgb, metrics } = await blendWall({ photo, ai, plate, solid: solid.data, coverage: coverage.data })
  return { rgb: { w, h, channels: 3, data: rgb }, metrics }
}

export type RenderedPicture = {
  jpeg: Buffer
  width: number
  height: number
  metrics: BlendMetrics
  costUsd: number
}

export async function renderWallPicture(source: Uint8Array, requestEdit: WallEditRequest): Promise<RenderedPicture> {
  const photo = await decodeRgb(source)
  if (isOnWall(photo)) throw new PictureSkippedError('already-on-wall')
  const square = await resizeRaw(photo, AI_EDIT_SIZE, AI_EDIT_SIZE, 'lanczos3')
  const edit = await requestEdit(await encodePng(square))
  const aiImage = await decodeRgb(edit.png)
  let blended: WallPicture
  try {
    blended = await blendWithAiImage(photo, aiImage)
  } catch (error) {
    // an edit with no recognisable wall (busy or missing background) is a bad edit, not a server fault
    if (error instanceof BlendError) throw new PictureRejectedError('no-clean-background', null, edit.costUsd)
    throw error
  }
  const { rgb, metrics } = blended
  const rejection = checkQualityGates(metrics)
  if (rejection) throw new PictureRejectedError(rejection, metrics, edit.costUsd)
  return { jpeg: await encodeJpeg(rgb), width: rgb.w, height: rgb.h, metrics, costUsd: edit.costUsd }
}
