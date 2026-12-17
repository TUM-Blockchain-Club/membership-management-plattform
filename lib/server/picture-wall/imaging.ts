import 'server-only'

import sharp from 'sharp'

/** An 8-bit image as raw, row-major, interleaved bytes. */
export type RawImage = { w: number; h: number; channels: 1 | 3; data: Uint8Array }

export class PictureWallInputError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'PictureWallInputError'
  }
}

/** Longest side processed. Pictures are shown small, and the blend is memory-heavy beyond this. */
const MAX_EDGE = 1200
const MAX_INPUT_PIXELS = 64_000_000
const MIN_EDGE = 64

/** Decode any browser image: EXIF rotation applied, transparency on white, sRGB, shrunk to `MAX_EDGE`. */
export async function decodeRgb(bytes: Uint8Array): Promise<RawImage> {
  try {
    const { data, info } = await sharp(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength), {
      limitInputPixels: MAX_INPUT_PIXELS,
      failOn: 'error',
    })
      .rotate()
      .flatten({ background: '#ffffff' })
      .toColourspace('srgb')
      .resize({ width: MAX_EDGE, height: MAX_EDGE, fit: 'inside', withoutEnlargement: true })
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true })
    if (info.channels !== 3) throw new Error(`unexpected channel count ${info.channels}`)
    if (info.width < MIN_EDGE || info.height < MIN_EDGE) {
      throw new PictureWallInputError('The picture is too small to process.')
    }
    return {
      w: info.width,
      h: info.height,
      channels: 3,
      data: new Uint8Array(data.buffer, data.byteOffset, data.length),
    }
  } catch (error) {
    if (error instanceof PictureWallInputError) throw error
    console.warn('[picture-wall] could not decode an image:', error instanceof Error ? error.message : 'unknown')
    throw new PictureWallInputError('The picture could not be read as an image.')
  }
}

export async function resizeRaw(
  image: RawImage,
  w: number,
  h: number,
  kernel: 'lanczos3' | 'cubic',
): Promise<RawImage> {
  if (image.w === w && image.h === h) return image
  let pipeline = sharp(image.data, { raw: { width: image.w, height: image.h, channels: image.channels } }).resize(
    w,
    h,
    {
      fit: 'fill',
      kernel,
    },
  )
  // sharp expands a one-channel image to three on raw output unless told otherwise
  if (image.channels === 1) pipeline = pipeline.toColourspace('b-w')
  const { data, info } = await pipeline.raw().toBuffer({ resolveWithObject: true })
  if (info.channels !== image.channels || info.width !== w || info.height !== h) {
    throw new Error(`Unexpected resize output: ${info.width}x${info.height}x${info.channels}`)
  }
  return { w, h, channels: image.channels, data: new Uint8Array(data.buffer, data.byteOffset, data.length) }
}

export async function encodePng(image: RawImage): Promise<Buffer> {
  return sharp(image.data, { raw: { width: image.w, height: image.h, channels: image.channels } })
    .png()
    .toBuffer()
}

/** Full-quality JPEG: no chroma subsampling, so hair and clothing edges stay crisp. */
export async function encodeJpeg(image: RawImage): Promise<Buffer> {
  return sharp(image.data, { raw: { width: image.w, height: image.h, channels: image.channels } })
    .jpeg({ quality: 92, chromaSubsampling: '4:4:4' })
    .toBuffer()
}
