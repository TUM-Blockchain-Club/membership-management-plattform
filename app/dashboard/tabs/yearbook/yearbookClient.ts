'use client'

import { decodePhoto, isHeicPhoto, openPhoto } from '@/lib/profile-photo'
import { YEARBOOK_MAX_UPLOAD_BYTES } from '@/lib/yearbook'

/** Sends a request to the yearbook API and throws the server's message on failure. */
export async function yearbookRequest<T = { ok: true }>(url: string, init: RequestInit): Promise<T> {
  const response = await fetch(url, { cache: 'no-store', ...init })
  const data = (await response.json().catch(() => ({}))) as T & { error?: string }
  if (!response.ok) throw new Error(data.error || 'Something went wrong. Please try again.')
  return data
}

function canvasToBlob(canvas: HTMLCanvasElement, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('Could not prepare the photo.'))), 'image/jpeg', quality)
  })
}

const SERVER_NATIVE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp'])
const UPLOAD_JPEG_QUALITIES = [0.92, 0.85, 0.78, 0.7, 0.6, 0.5] as const

/**
 * Prepares a yearbook photo for upload while preserving its exact original pixel
 * dimensions (never cropping or downscaling). Converts HEIC or oversized files to
 * JPEG at 1:1 dimensions so uploads stay within the 4 MB request limit; the server
 * applies EXIF orientation and strips metadata at the same original dimensions.
 */
export async function prepareYearbookPhoto(file: File): Promise<File> {
  const heic = await isHeicPhoto(file)
  if (!heic && !file.type.startsWith('image/') && !/\.(heic|heif)$/i.test(file.name)) {
    throw new Error('Choose an image file.')
  }

  const readable = heic ? await openPhoto(file) : file

  // Verify the browser can decode the image and read its exact original dimensions.
  const bitmap = await decodePhoto(readable)
  const originalWidth = bitmap.width
  const originalHeight = bitmap.height

  // If the file is already a server-supported format under the upload cap, send it directly
  // without an extra browser re-encode so maximum quality is preserved.
  if (!heic && SERVER_NATIVE_TYPES.has(readable.type) && readable.size <= YEARBOOK_MAX_UPLOAD_BYTES) {
    bitmap.close()
    return readable
  }

  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, originalWidth)
  canvas.height = Math.max(1, originalHeight)
  const context = canvas.getContext('2d')
  if (!context) {
    bitmap.close()
    throw new Error('Could not prepare the photo.')
  }
  // JPEG has no transparency; print on white rather than black.
  context.fillStyle = '#ffffff'
  context.fillRect(0, 0, canvas.width, canvas.height)
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  bitmap.close()

  let blob: Blob | null = null
  for (const quality of UPLOAD_JPEG_QUALITIES) {
    const candidate = await canvasToBlob(canvas, quality)
    blob = candidate
    if (candidate.size <= YEARBOOK_MAX_UPLOAD_BYTES) break
  }

  if (!blob || blob.size > YEARBOOK_MAX_UPLOAD_BYTES) {
    throw new Error('This photo is too large to upload at full resolution (max 4 MB).')
  }

  const baseName = file.name.replace(/\.[^.]+$/, '') || 'photo'
  return new File([blob], `${baseName}.jpg`, { type: 'image/jpeg' })
}

export function getInitials(name: string): string {
  return (
    name
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .map((part) => part[0])
      .join('')
      .toUpperCase() || 'TBC'
  )
}
