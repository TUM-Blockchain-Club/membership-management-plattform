import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import sharp from 'sharp'
import {
  buildYearbookPages,
  csvCell,
  formatYearbookPageText,
  groupYearbookMessagesBySubject,
  isActiveMemberStatus,
  isEditionWritable,
  isUuid,
  isWritableSubjectStatus,
  isYearbookPhotoPath,
  parseEditionInput,
  parseEntryBody,
  parseMemberId,
  parseQuote,
  sortYearbookDirectoryMembers,
  toYearbookCsv,
  YEARBOOK_MAX_ENTRY_LENGTH,
  YearbookValidationError,
  yearbookExportFileName,
  yearbookMemberFolder,
  yearbookMessagePhotoFileName,
  yearbookPhotoApiUrl,
  yearbookPreviewPath,
} from '@/lib/yearbook'
import { createZipStream } from '@/lib/server/zipStream'

const participant = (memberId: number, name: string) => ({
  memberId,
  name,
  department: 'IT',
  quote: null,
  portraitUrl: null,
})

const entry = (id: string, authorId: number, subjectId: number, createdAt = '2026-11-01T10:00:00.000Z') => ({
  id,
  authorId,
  subjectId,
  body: `Message ${id}`,
  photoUrl: null,
  createdAt,
  updatedAt: createdAt,
})

test('editions accept writes only while open and before the deadline', () => {
  const now = new Date('2026-11-26T12:00:00Z')
  expect(isEditionWritable({ status: 'open', closesAt: null }, now)).toBe(true)
  expect(isEditionWritable({ status: 'open', closesAt: '2026-12-01T00:00:00Z' }, now)).toBe(true)
  expect(isEditionWritable({ status: 'open', closesAt: '2026-11-26T11:59:59Z' }, now)).toBe(false)
  expect(isEditionWritable({ status: 'closed', closesAt: null }, now)).toBe(false)
  expect(isEditionWritable(null, now)).toBe(false)
})

test('validates messages, quotes, member ids and edition input', () => {
  expect(parseEntryBody('  Thanks for everything!  ')).toBe('Thanks for everything!')
  expect(() => parseEntryBody('   ')).toThrow(YearbookValidationError)
  expect(() => parseEntryBody('x'.repeat(YEARBOOK_MAX_ENTRY_LENGTH + 1))).toThrow(YearbookValidationError)
  expect(parseQuote('   ')).toBeNull()
  expect(() => parseQuote('x'.repeat(201))).toThrow(YearbookValidationError)
  expect(parseMemberId('42')).toBe(42)
  expect(() => parseMemberId('0')).toThrow(YearbookValidationError)
  expect(() => parseMemberId('4.2')).toThrow(YearbookValidationError)
  expect(parseEditionInput({ title: ' TBC 2026 ', closesAt: '' })).toEqual({ title: 'TBC 2026', closesAt: null })
  expect(() => parseEditionInput({ title: '' })).toThrow(YearbookValidationError)
  expect(() => parseEditionInput({ title: 'Ok', closesAt: 'not a date' })).toThrow(YearbookValidationError)
  expect(isUuid('8f14e45f-ceea-4f6a-9d5b-1f6c2d3b4a5e')).toBe(true)
  expect(isUuid('8f14e45f')).toBe(false)
})

test('members who left the club cannot receive messages', () => {
  expect(isWritableSubjectStatus('Active')).toBe(true)
  expect(isWritableSubjectStatus('Alumni')).toBe(true)
  expect(isWritableSubjectStatus(null)).toBe(true)
  expect(isWritableSubjectStatus('Left')).toBe(false)
  expect(isWritableSubjectStatus('Kicked out')).toBe(false)
})

test('directory prioritizes joined members, then active members, then alphabetical', () => {
  expect(isActiveMemberStatus('Active')).toBe(true)
  expect(isActiveMemberStatus(' active ')).toBe(true)
  expect(isActiveMemberStatus('Alumni')).toBe(false)
  expect(isActiveMemberStatus('Passive')).toBe(false)
  expect(isActiveMemberStatus(null)).toBe(false)

  const input = [
    { id: 1, name: 'Aaron Alumni', isActive: false, isParticipant: false },
    { id: 2, name: 'Zara Active', isActive: true, isParticipant: false },
    { id: 3, name: 'Ben Active', isActive: true, isParticipant: false },
    { id: 4, name: 'Clara Passive', isActive: false, isParticipant: false },
    { id: 5, name: 'David Joined Alumni', isActive: false, isParticipant: true },
    { id: 6, name: 'eva Joined Active', isActive: true, isParticipant: true },
    { id: 7, name: 'Alex Joined Active', isActive: true, isParticipant: true },
    { id: 8, name: 'Berta Joined Honorary', isActive: false, isParticipant: true },
  ]

  const sorted = sortYearbookDirectoryMembers(input)

  expect(sorted.map((member) => member.id)).toEqual([7, 6, 8, 5, 3, 2, 1, 4])
  expect(input[0].id).toBe(1)
})

test('print pages only include messages between participants', () => {
  const pages = buildYearbookPages(
    [participant(2, 'Bea'), participant(1, 'alex')],
    [
      entry('b', 2, 1, '2026-11-02T10:00:00.000Z'),
      entry('a', 2, 1, '2026-11-01T10:00:00.000Z'),
      entry('from-non-participant', 9, 1),
      entry('about-non-participant', 1, 9),
      entry('self', 1, 1),
    ],
  )
  expect(pages.map((page) => page.name)).toEqual(['alex', 'Bea'])
  expect(pages[0].messages.map((message) => message.id)).toEqual(['a', 'b'])
  expect(pages[0].messages[0].authorName).toBe('Bea')
  expect(pages[1].messages).toEqual([])
})

test('csv export escapes cells, neutralises formulas and keeps empty pages', () => {
  expect(csvCell('plain')).toBe('plain')
  expect(csvCell('has, comma')).toBe('"has, comma"')
  expect(csvCell('say "hi"')).toBe('"say ""hi"""')
  expect(csvCell('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`)
  expect(csvCell(null)).toBe('')

  const pages = buildYearbookPages([participant(1, 'Alex'), participant(2, 'Bea')], [entry('m1', 2, 1)])
  const csv = toYearbookCsv(pages)
  const lines = csv.replace(/^\uFEFF/, '').trim().split('\r\n')
  expect(lines).toHaveLength(3)
  expect(lines[1]).toContain('Message m1')
  expect(lines[2].startsWith('2,Bea,IT,,,,,,,')).toBe(true)

  const bundledPages = pages.map((page) => ({
    ...page,
    portraitFile: `${yearbookMemberFolder(page)}/portrait.jpg`,
    messages: page.messages.map((message, index) => ({
      ...message,
      photoFile: `${yearbookMemberFolder(page)}/${yearbookMessagePhotoFileName(index, message)}`,
    })),
  }))
  const bundledCsv = toYearbookCsv(bundledPages, { includeLocalFiles: true })
  expect(bundledCsv).toContain('page_portrait_file')
  expect(bundledCsv).toContain('message_photo_file')
  expect(bundledCsv).toContain('pages/alex-1/portrait.jpg')
  expect(bundledCsv).toContain('pages/alex-1/01-bea-m1.jpg')

  const pageText = formatYearbookPageText(bundledPages[0])
  expect(pageText).toContain('Alex')
  expect(pageText).toContain('Portrait file: pages/alex-1/portrait.jpg')
  expect(pageText).toContain('--- Message 1 from Bea ---')
  expect(pageText).toContain('Photo: pages/alex-1/01-bea-m1.jpg')
})

test('export file names are safe slugs across csv, json, zip and photos formats', () => {
  expect(yearbookExportFileName({ title: 'TBC Jahrbuch 2026 – Über uns!' }, 'csv')).toBe('tbc-jahrbuch-2026-uber-uns.csv')
  expect(yearbookExportFileName({ title: '???' }, 'json')).toBe('yearbook.json')
  expect(yearbookExportFileName({ title: 'TBC Yearbook 2026' }, 'zip')).toBe('tbc-yearbook-2026-export.zip')
  expect(yearbookExportFileName({ title: 'TBC Yearbook 2026' }, 'photos')).toBe('tbc-yearbook-2026-photos.zip')
})

test('streaming ZIP builder produces a valid archive with UTF-8 names and exact image bytes', async () => {
  const sampleImage = await sharp({
    create: { width: 3000, height: 2000, channels: 3, background: { r: 30, g: 90, b: 200 } },
  })
    .jpeg({ quality: 90 })
    .toBuffer()

  const textPayload = new TextEncoder().encode('Hallo Über-Yearbook!\nLine 2\n')
  const stream = createZipStream([
    { name: 'pages/anna-müller-42/portrait.jpg', data: sampleImage, compress: false },
    { name: 'pages/anna-müller-42/page.txt', data: textPayload, compress: true },
  ])

  const chunks: Uint8Array[] = []
  const reader = stream.getReader()
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    chunks.push(value)
  }
  const zipBytes = Buffer.concat(chunks)

  const dir = mkdtempSync(join(tmpdir(), 'yb-zip-test-'))
  try {
    const zipPath = join(dir, 'test.zip')
    writeFileSync(zipPath, zipBytes)
    const resultJson = execFileSync(
      'python3',
      [
        '-c',
        `import json, sys, zipfile
with zipfile.ZipFile(sys.argv[1], 'r') as zf:
    bad = zf.testzip()
    names = zf.namelist()
    txt = zf.read('pages/anna-müller-42/page.txt').decode('utf-8')
    img_len = len(zf.read('pages/anna-müller-42/portrait.jpg'))
print(json.dumps({'bad': bad, 'names': names, 'txt': txt, 'img_len': img_len}))`,
        zipPath,
      ],
      { encoding: 'utf-8' },
    )
    const parsed = JSON.parse(resultJson) as { bad: string | null; names: string[]; txt: string; img_len: number }
    expect(parsed.bad).toBeNull()
    expect(parsed.names).toEqual(['pages/anna-müller-42/portrait.jpg', 'pages/anna-müller-42/page.txt'])
    expect(parsed.txt).toBe('Hallo Über-Yearbook!\nLine 2\n')
    expect(parsed.img_len).toBe(sampleImage.byteLength)

    // Verify original dimensions of the stored photo were never downscaled below 3000x2000.
    const meta = await sharp(sampleImage).metadata()
    expect(meta.width).toBe(3000)
    expect(meta.height).toBe(2000)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('groups all messages by recipient for the admin tab and filters by search', () => {
  const member = (id: number, name: string) => ({ id, name, pictureUrl: null })
  const message = (id: string, author: number, subject: number, body: string, createdAt: string) => ({
    id,
    author: member(author, author === 1 ? 'Anna' : author === 2 ? 'Ben' : 'Cleo'),
    subject: member(subject, subject === 1 ? 'Anna' : subject === 2 ? 'Ben' : 'Cleo'),
    body,
    photoUrl: null,
    createdAt,
    updatedAt: createdAt,
    isPrintable: true,
  })
  const messages = [
    message('m3', 3, 2, 'Later note', '2026-11-03T10:00:00.000Z'),
    message('m1', 1, 2, 'First note', '2026-11-01T10:00:00.000Z'),
    message('m2', 2, 1, 'Hello Anna', '2026-11-02T10:00:00.000Z'),
  ]

  const groups = groupYearbookMessagesBySubject(messages)
  expect(groups.map((group) => group.subject.name)).toEqual(['Anna', 'Ben'])
  expect(groups[1].messages.map((entry) => entry.id)).toEqual(['m1', 'm3'])

  expect(groupYearbookMessagesBySubject(messages, 'cleo').map((group) => group.messages.map((entry) => entry.id))).toEqual([['m3']])
  expect(groupYearbookMessagesBySubject(messages, '  HELLO ')).toHaveLength(1)
  expect(groupYearbookMessagesBySubject(messages, 'nobody')).toEqual([])
})

test('validates yearbook photo paths and builds preview paths and stable API URLs', () => {
  const validPath = '46739174-bcc1-4e7d-aeb9-e626f95c1716/66/entry-77cdb042-2420-4b91-9d1f-8d5769773938.jpg'
  expect(isYearbookPhotoPath(validPath)).toBe(true)
  expect(isYearbookPhotoPath('46739174-bcc1-4e7d-aeb9-e626f95c1716/66/portrait-77cdb042-2420-4b91-9d1f-8d5769773938.jpg')).toBe(true)
  expect(isYearbookPhotoPath('../secret.jpg')).toBe(false)
  expect(isYearbookPhotoPath('46739174-bcc1-4e7d-aeb9-e626f95c1716/66/entry-77cdb042-2420-4b91-9d1f-8d5769773938-preview.jpg')).toBe(false)
  expect(isYearbookPhotoPath('')).toBe(false)

  expect(yearbookPreviewPath(validPath)).toBe(
    '46739174-bcc1-4e7d-aeb9-e626f95c1716/66/entry-77cdb042-2420-4b91-9d1f-8d5769773938-preview.jpg',
  )
  expect(yearbookPhotoApiUrl(validPath)).toBe(
    `/api/yearbook/photo?path=${encodeURIComponent(validPath)}`,
  )
  expect(yearbookPhotoApiUrl(validPath, 'full')).toBe(
    `/api/yearbook/photo?path=${encodeURIComponent(validPath)}&variant=full`,
  )
})
