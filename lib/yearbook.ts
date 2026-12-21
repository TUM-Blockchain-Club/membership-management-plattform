// Shared Yearbook types, limits and pure rules. Safe to import on the client.

export const YEARBOOK_MAX_ENTRY_LENGTH = 600
export const YEARBOOK_MAX_QUOTE_LENGTH = 200
export const YEARBOOK_MAX_TITLE_LENGTH = 80
/** Keeps uploads under Vercel's 4.5 MB request body limit while preserving original dimensions. */
export const YEARBOOK_MAX_UPLOAD_BYTES = 4 * 1024 * 1024
/** Matches the `yearbook-photos` Supabase Storage bucket limit (5 MB). */
export const YEARBOOK_STORAGE_MAX_BYTES = 5 * 1024 * 1024
export const YEARBOOK_PHOTO_BUCKET = 'yearbook-photos'
const YEARBOOK_PHOTO_PATH_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/\d+\/(?:portrait|entry)-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.jpg$/i

export function isYearbookPhotoPath(path: string): boolean {
  return YEARBOOK_PHOTO_PATH_PATTERN.test(path)
}

/** Companion web-sized JPEG preview stored beside the full-resolution original. */
export function yearbookPreviewPath(originalPath: string): string {
  return originalPath.replace(/\.jpg$/i, '-preview.jpg')
}

/** Stable, browser-cacheable URL served through the guarded yearbook photo route. */
export function yearbookPhotoApiUrl(path: string, variant: 'preview' | 'full' = 'preview'): string {
  const params = new URLSearchParams({ path })
  if (variant === 'full') params.set('variant', 'full')
  return `/api/yearbook/photo?${params.toString()}`
}
/** Members with these statuses are no longer part of the club and cannot be written about. */
export const YEARBOOK_EXCLUDED_STATUSES = ['Left', 'Kicked out'] as const

export type YearbookEditionStatus = 'open' | 'closed'

export type YearbookEdition = {
  id: string
  title: string
  status: YearbookEditionStatus
  closesAt: string | null
  createdAt: string
}

export type YearbookMemberSummary = {
  id: number
  name: string
  department: string | null
  pictureUrl: string | null
  status: string | null
  isActive: boolean
  isParticipant: boolean
}

export type YearbookWrittenEntry = {
  id: string
  subjectId: number
  body: string
  photoUrl: string | null
  /** True when a photo is stored, even if its signed URL is not available yet. */
  hasPhoto: boolean
  updatedAt: string
}

export type YearbookReceivedEntry = {
  id: string
  author: { id: number; name: string; pictureUrl: string | null }
  body: string
  photoUrl: string | null
  updatedAt: string
  /** False while the author has not joined (or has left); such messages are not printed. */
  isPrintable: boolean
}

/** A message between two members, visible to yearbook admins on the "All messages" tab. */
export type YearbookAllMessage = {
  id: string
  author: { id: number; name: string; pictureUrl: string | null }
  subject: { id: number; name: string; pictureUrl: string | null }
  body: string
  photoUrl: string | null
  createdAt: string
  updatedAt: string
  /** True only when both the author and the subject joined the yearbook. */
  isPrintable: boolean
}

export type YearbookParticipation = {
  joinedAt: string
  quote: string | null
  portraitUrl: string | null
}

export type YearbookHomeData = {
  viewer: { memberId: number; name: string; pictureUrl: string | null }
  canManage: boolean
  edition: YearbookEdition | null
  isWritable: boolean
  participation: YearbookParticipation | null
  participantCount: number
  members: YearbookMemberSummary[]
  written: YearbookWrittenEntry[]
  received: YearbookReceivedEntry[]
  /** Every message in the edition; only loaded for yearbook admins, otherwise null. */
  allMessages: YearbookAllMessage[] | null
}

export type YearbookExportMessage = {
  id: string
  authorId: number
  authorName: string
  body: string
  photoUrl: string | null
  /** Relative file path inside a ZIP dump, when bundled. */
  photoFile?: string | null
  createdAt: string
  updatedAt: string
}

export type YearbookExportPage = {
  memberId: number
  name: string
  department: string | null
  quote: string | null
  /** Yearbook portrait if uploaded, otherwise the member profile picture. */
  portraitUrl: string | null
  /** Relative file path inside a ZIP dump, when bundled. */
  portraitFile?: string | null
  messages: YearbookExportMessage[]
}

export type YearbookExport = {
  edition: YearbookEdition
  generatedAt: string
  participantCount: number
  messageCount: number
  pages: YearbookExportPage[]
}

export type YearbookAdminEntry = {
  id: string
  authorName: string
  subjectName: string
  body: string
  hasPhoto: boolean
  isPrintable: boolean
  updatedAt: string
}

export type YearbookAdminParticipant = {
  memberId: number
  name: string
  department: string | null
  joinedAt: string
  hasPortrait: boolean
  hasQuote: boolean
  printableReceived: number
  written: number
}

export type YearbookAdminData = {
  editions: Array<YearbookEdition & { participantCount: number; entryCount: number }>
  selected: YearbookEdition | null
  participants: YearbookAdminParticipant[]
  entries: YearbookAdminEntry[]
  stats: { participants: number; entries: number; printableEntries: number; photos: number }
}

export class YearbookValidationError extends Error {}

export function isEditionWritable(
  edition: Pick<YearbookEdition, 'status' | 'closesAt'> | null,
  now = new Date(),
): boolean {
  if (!edition || edition.status !== 'open') return false
  return !edition.closesAt || new Date(edition.closesAt).getTime() > now.getTime()
}

export function parseEntryBody(value: unknown): string {
  const body = typeof value === 'string' ? value.trim() : ''
  if (!body) throw new YearbookValidationError('Write a message before saving.')
  if (body.length > YEARBOOK_MAX_ENTRY_LENGTH) {
    throw new YearbookValidationError(`Messages can be at most ${YEARBOOK_MAX_ENTRY_LENGTH} characters.`)
  }
  return body
}

export function parseQuote(value: unknown): string | null {
  const quote = typeof value === 'string' ? value.trim() : ''
  if (quote.length > YEARBOOK_MAX_QUOTE_LENGTH) {
    throw new YearbookValidationError(`Quotes can be at most ${YEARBOOK_MAX_QUOTE_LENGTH} characters.`)
  }
  return quote || null
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_PATTERN.test(value)
}

export function parseMemberId(value: unknown): number {
  const id = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN
  if (!Number.isSafeInteger(id) || id <= 0) throw new YearbookValidationError('Choose a valid member.')
  return id
}

export function parseEditionInput(value: unknown): { title: string; closesAt: string | null } {
  const input = value && typeof value === 'object' ? value as Record<string, unknown> : {}
  const title = typeof input.title === 'string' ? input.title.trim() : ''
  if (!title) throw new YearbookValidationError('Give the yearbook a title.')
  if (title.length > YEARBOOK_MAX_TITLE_LENGTH) {
    throw new YearbookValidationError(`Titles can be at most ${YEARBOOK_MAX_TITLE_LENGTH} characters.`)
  }
  return { title, closesAt: parseOptionalDate(input.closesAt) }
}

export function parseOptionalDate(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null
  if (typeof value !== 'string') throw new YearbookValidationError('Choose a valid closing date.')
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) throw new YearbookValidationError('Choose a valid closing date.')
  return date.toISOString()
}

export function isWritableSubjectStatus(status: string | null | undefined): boolean {
  return !YEARBOOK_EXCLUDED_STATUSES.includes(status as typeof YEARBOOK_EXCLUDED_STATUSES[number])
}

export function isActiveMemberStatus(status: string | null | undefined): boolean {
  return status?.trim().toLowerCase() === 'active'
}

/**
 * Orders the member directory so members who joined the yearbook come first,
 * active members always appear before non-active members within each group,
 * and ties stay alphabetical.
 */
export function sortYearbookDirectoryMembers<
  T extends Pick<YearbookMemberSummary, 'name' | 'isActive' | 'isParticipant'>,
>(members: readonly T[]): T[] {
  return [...members].sort((a, b) => {
    const joinedDiff = Number(b.isParticipant) - Number(a.isParticipant)
    if (joinedDiff !== 0) return joinedDiff
    const activeDiff = Number(b.isActive) - Number(a.isActive)
    if (activeDiff !== 0) return activeDiff
    return a.name.localeCompare(b.name, 'en', { sensitivity: 'base' })
  })
}

export type YearbookMessageGroup = {
  subject: YearbookAllMessage['subject']
  messages: YearbookAllMessage[]
}

/**
 * Groups messages by the member they were written about (one group per page),
 * optionally filtered by a search over author, subject and message text.
 * Groups are alphabetical; messages keep their chronological order.
 */
export function groupYearbookMessagesBySubject(
  messages: readonly YearbookAllMessage[],
  query = '',
): YearbookMessageGroup[] {
  const needle = query.trim().toLowerCase()
  const groups = new Map<number, YearbookMessageGroup>()
  for (const message of messages) {
    if (needle && !`${message.author.name} ${message.subject.name} ${message.body}`.toLowerCase().includes(needle)) {
      continue
    }
    const group = groups.get(message.subject.id) ?? { subject: message.subject, messages: [] }
    group.messages.push(message)
    groups.set(message.subject.id, group)
  }
  return [...groups.values()]
    .map((group) => ({
      ...group,
      messages: [...group.messages].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id)),
    }))
    .sort((a, b) => a.subject.name.localeCompare(b.subject.name, 'en', { sensitivity: 'base' }))
}

type ExportParticipant = {
  memberId: number
  name: string
  department: string | null
  quote: string | null
  portraitUrl: string | null
}

type ExportEntry = {
  id: string
  authorId: number
  subjectId: number
  body: string
  photoUrl: string | null
  createdAt: string
  updatedAt: string
}

/**
 * Builds the print structure: one page per participant, containing only messages
 * whose author is also a participant. Pages and messages are sorted for a stable print.
 */
export function buildYearbookPages(participants: ExportParticipant[], entries: ExportEntry[]): YearbookExportPage[] {
  const byId = new Map(participants.map((participant) => [participant.memberId, participant]))
  const messagesBySubject = new Map<number, YearbookExportMessage[]>()

  for (const entry of entries) {
    const author = byId.get(entry.authorId)
    if (!author || !byId.has(entry.subjectId) || entry.authorId === entry.subjectId) continue
    const list = messagesBySubject.get(entry.subjectId) ?? []
    list.push({
      id: entry.id,
      authorId: entry.authorId,
      authorName: author.name,
      body: entry.body,
      photoUrl: entry.photoUrl,
      createdAt: entry.createdAt,
      updatedAt: entry.updatedAt,
    })
    messagesBySubject.set(entry.subjectId, list)
  }

  return [...participants]
    .sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }))
    .map((participant) => ({
      memberId: participant.memberId,
      name: participant.name,
      department: participant.department,
      quote: participant.quote,
      portraitUrl: participant.portraitUrl,
      messages: (messagesBySubject.get(participant.memberId) ?? []).sort(
        (a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id),
      ),
    }))
}

/** Escapes a CSV cell and neutralises spreadsheet formulas (=, +, -, @, tab, CR). */
export function csvCell(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return ''
  let text = String(value)
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

export const YEARBOOK_CSV_HEADER = [
  'page_member_id',
  'page_name',
  'page_department',
  'page_quote',
  'page_portrait_url',
  'message_id',
  'author_name',
  'message',
  'message_photo_url',
  'message_created_at',
] as const

export const YEARBOOK_BUNDLE_CSV_HEADER = [
  ...YEARBOOK_CSV_HEADER.slice(0, 5),
  'page_portrait_file',
  ...YEARBOOK_CSV_HEADER.slice(5, 9),
  'message_photo_file',
  'message_created_at',
] as const

/** One row per printable message; participants without messages still get one row for their page. */
export function toYearbookCsv(pages: YearbookExportPage[], options?: { includeLocalFiles?: boolean }): string {
  const includeFiles = Boolean(options?.includeLocalFiles)
  const rows: string[] = [(includeFiles ? YEARBOOK_BUNDLE_CSV_HEADER : YEARBOOK_CSV_HEADER).join(',')]
  for (const page of pages) {
    const pageCells = includeFiles
      ? [page.memberId, page.name, page.department, page.quote, page.portraitUrl, page.portraitFile ?? '']
      : [page.memberId, page.name, page.department, page.quote, page.portraitUrl]
    if (page.messages.length === 0) {
      rows.push([...pageCells, ...(includeFiles ? ['', '', '', '', '', ''] : ['', '', '', '', ''])].map(csvCell).join(','))
      continue
    }
    for (const message of page.messages) {
      rows.push(
        (includeFiles
          ? [
              ...pageCells,
              message.id,
              message.authorName,
              message.body,
              message.photoUrl,
              message.photoFile ?? '',
              message.createdAt,
            ]
          : [
              ...pageCells,
              message.id,
              message.authorName,
              message.body,
              message.photoUrl,
              message.createdAt,
            ]
        )
          .map(csvCell)
          .join(','),
      )
    }
  }
  // BOM so Excel opens UTF-8 names and umlauts correctly.
  return `\uFEFF${rows.join('\r\n')}\r\n`
}

export function yearbookSlug(value: string, fallback = 'yearbook'): string {
  return (
    value
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || fallback
  )
}

export type YearbookExportFormat = 'csv' | 'json' | 'zip' | 'photos'

export function yearbookExportFileName(edition: Pick<YearbookEdition, 'title'>, format: YearbookExportFormat): string {
  const slug = yearbookSlug(edition.title, 'yearbook')
  if (format === 'zip') return `${slug}-export.zip`
  if (format === 'photos') return `${slug}-photos.zip`
  return `${slug}.${format}`
}

export function yearbookMemberFolder(page: Pick<YearbookExportPage, 'memberId' | 'name'>): string {
  return `pages/${yearbookSlug(page.name, 'member')}-${page.memberId}`
}

export function yearbookMessagePhotoFileName(
  index: number,
  message: Pick<YearbookExportMessage, 'id' | 'authorName'>,
  extension = 'jpg',
): string {
  const num = String(index + 1).padStart(2, '0')
  const author = yearbookSlug(message.authorName, 'author')
  const shortId = message.id.replace(/[^a-z0-9]/gi, '').slice(0, 8) || 'msg'
  return `${num}-${author}-${shortId}.${extension}`
}

/** Human-readable plain-text sheet for a single participant's page inside the designer ZIP dump. */
export function formatYearbookPageText(page: YearbookExportPage): string {
  const lines: string[] = [
    page.name,
    '='.repeat(Math.max(page.name.length, 12)),
    `Member ID: ${page.memberId}`,
  ]
  if (page.department) lines.push(`Department: ${page.department}`)
  if (page.quote) lines.push(`Quote: "${page.quote}"`)
  if (page.portraitFile) lines.push(`Portrait file: ${page.portraitFile}`)
  lines.push(`Messages: ${page.messages.length}`, '')

  if (page.messages.length === 0) {
    lines.push('(No printable messages yet.)')
  } else {
    page.messages.forEach((message, index) => {
      lines.push(`--- Message ${index + 1} from ${message.authorName} ---`)
      lines.push(message.body)
      if (message.photoFile) lines.push(`Photo: ${message.photoFile}`)
      lines.push('')
    })
  }

  return `${lines.join('\n').trimEnd()}\n`
}
