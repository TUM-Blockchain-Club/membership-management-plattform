/** Stored portraits are square. 800px covers retina member cards and the yearbook print. */
export const PROFILE_PHOTO_MAX_EDGE = 800

/** A selection in the photo's own pixels, as reported by the cropper. */
export type CropArea = { x: number; y: number; width: number; height: number }

export function getProfileCrop(area: CropArea) {
  // The cropper rounds each side on its own, so take the shorter one to stay square.
  const size = Math.min(area.width, area.height)
  return { x: area.x, y: area.y, size, outputSize: Math.min(size, PROFILE_PHOTO_MAX_EDGE) }
}

const UNREADABLE_PHOTO = "Your browser can't read this photo format. Try a JPEG or PNG."

/** HEIC and HEIF files open with an `ftyp` box naming one of these brands. */
const HEIC_BRANDS = ['heic', 'heix', 'hevc', 'hevx', 'mif1', 'msf1']

export async function isHeicPhoto(file: Blob): Promise<boolean> {
  // Read the bytes: some systems give HEIC files no MIME type at all.
  const header = await file.slice(4, 12).text()
  return header.startsWith('ftyp') && HEIC_BRANDS.includes(header.slice(4))
}

/** Decodes a chosen file with its EXIF orientation applied, matching what the cropper shows. */
export async function decodePhoto(file: File): Promise<ImageBitmap> {
  try {
    return await createImageBitmap(file, { imageOrientation: 'from-image' })
  } catch {
    throw new Error(UNREADABLE_PHOTO)
  }
}

/**
 * Returns the chosen photo in a form this browser can display. Safari opens HEIC itself;
 * elsewhere it is converted to JPEG with libheif, which is only downloaded when needed.
 */
export async function openPhoto(file: File): Promise<File> {
  try {
    const bitmap = await decodePhoto(file)
    bitmap.close()
    return file
  } catch (error) {
    if (!(await isHeicPhoto(file))) throw error
  }

  try {
    const { heicTo } = await import('heic-to/csp')
    const jpeg = await heicTo({ blob: file, type: 'image/jpeg', quality: 0.92 })
    return new File([jpeg], 'photo.jpg', { type: 'image/jpeg' })
  } catch {
    throw new Error('Could not convert this HEIC photo. Try a JPEG or PNG.')
  }
}

/** Cuts the selection out of the photo and returns it as the JPEG that gets uploaded. */
export async function cropProfilePhoto(file: File, area: CropArea): Promise<File> {
  const bitmap = await decodePhoto(file)
  const { x, y, size, outputSize } = getProfileCrop(area)

  const canvas = document.createElement('canvas')
  canvas.width = outputSize
  canvas.height = outputSize
  const context = canvas.getContext('2d')
  if (!context) throw new Error('Could not prepare the photo.')
  // JPEG has no transparency; use white rather than black.
  context.fillStyle = '#ffffff'
  context.fillRect(0, 0, outputSize, outputSize)
  context.imageSmoothingQuality = 'high'
  context.drawImage(bitmap, x, y, size, size, 0, 0, outputSize, outputSize)
  bitmap.close()

  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.9))
  if (!blob) throw new Error('Could not prepare the photo.')
  return new File([blob], 'profile.jpg', { type: 'image/jpeg' })
}
