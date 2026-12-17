import 'server-only'

import { deflateRawSync } from 'node:zlib'

export type ZipEntry = {
  /** Forward-slash relative path inside the archive (e.g. `pages/anna-1/portrait.jpg`). */
  name: string
  data: Uint8Array
  modifiedAt?: Date
  /** Deflate text files; leave false for already-compressed images (JPEG/PNG/WebP). */
  compress?: boolean
}

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let i = 0; i < 256; i++) {
    let crc = i
    for (let bit = 0; bit < 8; bit++) {
      crc = (crc & 1) !== 0 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1
    }
    table[i] = crc >>> 0
  }
  return table
})()

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8)
  }
  return (crc ^ 0xffffffff) >>> 0
}

function toDosDateTime(date: Date): { dosTime: number; dosDate: number } {
  const year = Math.min(2107, Math.max(1980, date.getUTCFullYear()))
  const month = date.getUTCMonth() + 1
  const day = date.getUTCDate()
  const hours = date.getUTCHours()
  const minutes = date.getUTCMinutes()
  const seconds = Math.floor(date.getUTCSeconds() / 2)
  return {
    dosTime: (hours << 11) | (minutes << 5) | seconds,
    dosDate: ((year - 1980) << 9) | (month << 5) | day,
  }
}

function sanitizeZipEntryName(name: string): string {
  return name
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .replace(/\/{2,}/g, '/')
}

const UTF8_FLAG = 0x0800
const METHOD_STORE = 0
const METHOD_DEFLATE = 8
const UNIX_FILE_MODE = 0o100644 << 16

/**
 * Streams a standard PKWARE ZIP archive as entries arrive, keeping only the
 * compact central directory in memory so large photo exports never exceed
 * serverless memory or non-streaming response limits.
 */
export function createZipStream(entries: AsyncIterable<ZipEntry> | Iterable<ZipEntry>): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder()

  return new ReadableStream<Uint8Array>({
    async start(controller) {
      const centralRecords: Buffer[] = []
      let offset = 0

      try {
        for await (const entry of entries) {
          const safeName = sanitizeZipEntryName(entry.name)
          if (!safeName) continue

          const nameBytes = encoder.encode(safeName)
          const uncompressed = entry.data
          const checksum = crc32(uncompressed)

          let method = METHOD_STORE
          let payload: Uint8Array = uncompressed
          if (entry.compress && uncompressed.byteLength > 0) {
            const deflated = deflateRawSync(uncompressed)
            if (deflated.byteLength < uncompressed.byteLength) {
              method = METHOD_DEFLATE
              payload = deflated
            }
          }

          const { dosTime, dosDate } = toDosDateTime(entry.modifiedAt ?? new Date())

          // Local file header (30 bytes + filename)
          const localHeader = Buffer.allocUnsafe(30 + nameBytes.byteLength)
          localHeader.writeUInt32LE(0x04034b50, 0)
          localHeader.writeUInt16LE(20, 4) // version needed: 2.0
          localHeader.writeUInt16LE(UTF8_FLAG, 6)
          localHeader.writeUInt16LE(method, 8)
          localHeader.writeUInt16LE(dosTime, 10)
          localHeader.writeUInt16LE(dosDate, 12)
          localHeader.writeUInt32LE(checksum, 14)
          localHeader.writeUInt32LE(payload.byteLength >>> 0, 18)
          localHeader.writeUInt32LE(uncompressed.byteLength >>> 0, 22)
          localHeader.writeUInt16LE(nameBytes.byteLength, 26)
          localHeader.writeUInt16LE(0, 28) // extra field length
          localHeader.set(nameBytes, 30)

          controller.enqueue(new Uint8Array(localHeader.buffer, localHeader.byteOffset, localHeader.byteLength))
          if (payload.byteLength > 0) {
            controller.enqueue(
              payload instanceof Buffer
                ? new Uint8Array(payload.buffer, payload.byteOffset, payload.byteLength)
                : payload,
            )
          }

          // Central directory file header (46 bytes + filename)
          const centralHeader = Buffer.allocUnsafe(46 + nameBytes.byteLength)
          centralHeader.writeUInt32LE(0x02014b50, 0)
          centralHeader.writeUInt16LE(0x0314, 4) // version made by: Unix, 2.0
          centralHeader.writeUInt16LE(20, 6) // version needed: 2.0
          centralHeader.writeUInt16LE(UTF8_FLAG, 8)
          centralHeader.writeUInt16LE(method, 10)
          centralHeader.writeUInt16LE(dosTime, 12)
          centralHeader.writeUInt16LE(dosDate, 14)
          centralHeader.writeUInt32LE(checksum, 16)
          centralHeader.writeUInt32LE(payload.byteLength >>> 0, 20)
          centralHeader.writeUInt32LE(uncompressed.byteLength >>> 0, 24)
          centralHeader.writeUInt16LE(nameBytes.byteLength, 28)
          centralHeader.writeUInt16LE(0, 30) // extra length
          centralHeader.writeUInt16LE(0, 32) // comment length
          centralHeader.writeUInt16LE(0, 34) // disk number start
          centralHeader.writeUInt16LE(0, 36) // internal file attributes
          centralHeader.writeUInt32LE(UNIX_FILE_MODE >>> 0, 38)
          centralHeader.writeUInt32LE(offset >>> 0, 42)
          centralHeader.set(nameBytes, 46)
          centralRecords.push(centralHeader)

          offset += localHeader.byteLength + payload.byteLength
        }

        let centralSize = 0
        for (const record of centralRecords) {
          controller.enqueue(new Uint8Array(record.buffer, record.byteOffset, record.byteLength))
          centralSize += record.byteLength
        }

        // End of central directory record (22 bytes)
        const eocd = Buffer.allocUnsafe(22)
        eocd.writeUInt32LE(0x06054b50, 0)
        eocd.writeUInt16LE(0, 4)
        eocd.writeUInt16LE(0, 6)
        eocd.writeUInt16LE(centralRecords.length & 0xffff, 8)
        eocd.writeUInt16LE(centralRecords.length & 0xffff, 10)
        eocd.writeUInt32LE(centralSize >>> 0, 12)
        eocd.writeUInt32LE(offset >>> 0, 16)
        eocd.writeUInt16LE(0, 20)
        controller.enqueue(new Uint8Array(eocd.buffer, eocd.byteOffset, eocd.byteLength))
        controller.close()
      } catch (error) {
        controller.error(error)
      }
    },
  })
}
