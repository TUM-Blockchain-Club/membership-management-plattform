import { expect, test } from '@playwright/test'
import { getProfileCrop, isHeicPhoto, openPhoto, PROFILE_PHOTO_MAX_EDGE } from '../lib/profilePhoto'

test('a large selection is scaled down to the stored portrait size', () => {
  expect(getProfileCrop({ x: 400, y: 120, width: 2400, height: 2400 })).toEqual({
    x: 400,
    y: 120,
    size: 2400,
    outputSize: PROFILE_PHOTO_MAX_EDGE,
  })
})

test('a small selection is never upscaled', () => {
  expect(getProfileCrop({ x: 0, y: 0, width: 320, height: 320 }).outputSize).toBe(320)
})

test('the stored portrait stays square when the cropper rounds the sides differently', () => {
  expect(getProfileCrop({ x: 10, y: 20, width: 501, height: 500 }).size).toBe(500)
})

// The first bytes of an ISO media file: box length, `ftyp`, then the major brand.
const header = (brand: string) => new File([`\0\0\0\x18ftyp${brand}\0\0\0\0`], 'IMG_0001.HEIC')

test('HEIC files are recognised by their contents', async () => {
  expect(await isHeicPhoto(header('heic'))).toBe(true)
  expect(await isHeicPhoto(header('mif1'))).toBe(true)
  expect(await isHeicPhoto(header('mp42'))).toBe(false)
  expect(await isHeicPhoto(new File(['not an image'], 'renamed.heic'))).toBe(false)
})

test('a photo the browser can open is used as it is', async () => {
  const photo = header('heic')
  globalThis.createImageBitmap = (async () => ({ close() {} })) as unknown as typeof createImageBitmap
  expect(await openPhoto(photo)).toBe(photo)
})

test('an unreadable file that is not HEIC is rejected', async () => {
  globalThis.createImageBitmap = (async () => {
    throw new Error('decode')
  }) as unknown as typeof createImageBitmap
  await expect(openPhoto(new File(['nope'], 'notes.jpg'))).rejects.toThrow("can't read this photo format")
})
