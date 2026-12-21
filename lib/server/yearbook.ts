import 'server-only'

import { cache } from 'react'
import sharp from 'sharp'
import type { SupabaseClient } from '@supabase/supabase-js'
import { getPictureUrl } from '@/app/dashboard/lib/memberUtils'
import { getRequestMember } from '@/lib/server/requestMember'
import { getSupabaseAdminClient } from '@/lib/server/supabaseAdmin'
import {
  buildYearbookPages,
  formatYearbookPageText,
  isActiveMemberStatus,
  isEditionWritable,
  isWritableSubjectStatus,
  isYearbookPhotoPath,
  sortYearbookDirectoryMembers,
  toYearbookCsv,
  YEARBOOK_MAX_UPLOAD_BYTES,
  YEARBOOK_PHOTO_BUCKET,
  YEARBOOK_STORAGE_MAX_BYTES,
  yearbookMemberFolder,
  yearbookMessagePhotoFileName,
  yearbookPhotoApiUrl,
  yearbookPreviewPath,
  type YearbookEdition,
  type YearbookEditionStatus,
  type YearbookExport,
  type YearbookExportPage,
  type YearbookAdminData,
  type YearbookHomeData,
  YearbookValidationError,
} from '@/lib/yearbook'
import { createZipStream, type ZipEntry } from '@/lib/server/zipStream'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AdminClient = SupabaseClient<any, 'public', any>

export class YearbookError extends Error {
  constructor(message: string, public status: number) {
    super(message)
  }
}

/** The server or database is missing yearbook setup; pages show a "not set up" state instead of crashing. */
export class YearbookSetupError extends YearbookError {
  constructor(reason: string) {
    super("The yearbook isn't set up on this server yet.", 503)
    console.error(`[yearbook] setup incomplete: ${reason}`)
  }
}

// PostgREST: table not in schema cache; Postgres: undefined table.
const MISSING_TABLE_CODES = new Set(['PGRST205', '42P01'])

function editionLoadError(error: { code?: string }): YearbookError {
  return MISSING_TABLE_CODES.has(error.code ?? '')
    ? new YearbookSetupError('yearbook tables are missing; apply supabase/yearbook.sql')
    : new YearbookError('Could not load the yearbook.', 503)
}

const PHOTO_URL_SECONDS = 60 * 60
export const EXPORT_PHOTO_URL_SECONDS = 7 * 24 * 60 * 60

type EditionRow = { id: string; title: string; status: YearbookEditionStatus; closes_at: string | null; created_at: string }
type ParticipantRow = { member_id: number; quote: string | null; portrait_path: string | null; joined_at: string }
type EntryRow = {
  id: string
  author_id: number
  subject_id: number
  body: string
  photo_path: string | null
  created_at: string
  updated_at: string
}
type DirectoryRow = { id: number; Name: string | null; Department: string | null; Picture: unknown; Status: string | null }

export const EDITION_COLUMNS = 'id, title, status, closes_at, created_at'
const ENTRY_COLUMNS = 'id, author_id, subject_id, body, photo_path, created_at, updated_at'

export function toEdition(row: EditionRow): YearbookEdition {
  return { id: row.id, title: row.title, status: row.status, closesAt: row.closes_at, createdAt: row.created_at }
}

function getAdminClient(): AdminClient {
  const admin = getSupabaseAdminClient() as AdminClient | null
  if (!admin) throw new YearbookSetupError('SUPABASE_SERVICE_ROLE_KEY (and NEXT_PUBLIC_SUPABASE_URL) must be set')
  return admin
}

export type YearbookViewer = {
  admin: AdminClient
  memberId: number
  name: string
  email: string | null
  pictureUrl: string | null
  canManage: boolean
}

/** Resolves the signed-in member and their yearbook admin right. Cached per request. */
export const getYearbookViewer = cache(async (): Promise<YearbookViewer | null> => {
  const { member } = await getRequestMember()
  if (!member) return null
  const admin = getAdminClient()
  const email = member['TBC Email'] ?? null
  const { data: canManage } = email
    ? await admin.rpc('check_email_has_admin_scope', { check_email: email, check_scope: 'yearbook' })
    : { data: false }
  return {
    admin,
    memberId: member.id,
    name: member.Name?.trim() || 'Member',
    email,
    pictureUrl: getPictureUrl(member.Picture),
    canManage: canManage === true,
  }
})

export async function requireYearbookViewer(): Promise<YearbookViewer> {
  const viewer = await getYearbookViewer()
  if (!viewer) throw new YearbookError('Sign in with your member account.', 401)
  return viewer
}

export async function requireYearbookAdmin(): Promise<YearbookViewer> {
  const viewer = await requireYearbookViewer()
  if (!viewer.canManage) throw new YearbookError('Only yearbook admins can do this.', 403)
  return viewer
}

/** The open edition, or the most recent closed one so members can still read it. */
export async function loadCurrentEdition(admin: AdminClient): Promise<YearbookEdition | null> {
  const { data, error } = await admin
    .from('yb_editions')
    .select(EDITION_COLUMNS)
    .order('status', { ascending: false }) // 'open' sorts after 'closed', so descending puts it first
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle()
  if (error) throw editionLoadError(error)
  return data ? toEdition(data as EditionRow) : null
}

/** The open edition that still accepts changes, or a 400 explaining why not. */
export async function requireWritableEdition(admin: AdminClient): Promise<YearbookEdition> {
  const edition = await loadCurrentEdition(admin)
  if (!edition || edition.status !== 'open') throw new YearbookError('The yearbook is not open right now.', 400)
  if (!isEditionWritable(edition)) throw new YearbookError('The yearbook deadline has passed.', 400)
  return edition
}

export async function isParticipant(admin: AdminClient, editionId: string, memberId: number): Promise<boolean> {
  const { data, error } = await admin
    .from('yb_participants')
    .select('member_id')
    .eq('edition_id', editionId)
    .eq('member_id', memberId)
    .maybeSingle()
  if (error) throw new YearbookError('Could not check your yearbook membership.', 503)
  return Boolean(data)
}

export async function signPhotoPaths(
  admin: AdminClient,
  paths: Array<string | null | undefined>,
  expiresIn = PHOTO_URL_SECONDS,
): Promise<Map<string, string>> {
  const unique = [...new Set(paths.filter((path): path is string => Boolean(path)))]
  if (unique.length === 0) return new Map()
  const { data, error } = await admin.storage.from(YEARBOOK_PHOTO_BUCKET).createSignedUrls(unique, expiresIn)
  if (error || !data) return new Map()
  return new Map(
    data.flatMap((item) => (item.path && item.signedUrl ? [[item.path, item.signedUrl] as [string, string]] : [])),
  )
}

const PHOTO_JPEG_QUALITIES = [92, 86, 80, 72] as const
const PREVIEW_MAX_DIMENSION = 1000
const PREVIEW_JPEG_QUALITY = 74

/**
 * Generates a lightweight progressive JPEG preview (max 1000px) for web viewing
 * while keeping the original full-resolution JPEG untouched for print/ZIP export.
 */
export async function createYearbookPhotoPreview(bytes: Buffer): Promise<Buffer> {
  return sharp(bytes, { limitInputPixels: 100_000_000 })
    .rotate()
    .flatten({ background: '#ffffff' })
    .resize({
      width: PREVIEW_MAX_DIMENSION,
      height: PREVIEW_MAX_DIMENSION,
      fit: 'inside',
      withoutEnlargement: true,
    })
    .jpeg({ quality: PREVIEW_JPEG_QUALITY, mozjpeg: true, progressive: true })
    .toBuffer()
}

/**
 * Re-encodes an uploaded photo while keeping its exact original pixel dimensions:
 * applies EXIF rotation, flattens alpha onto white, strips metadata (including GPS)
 * and stores a JPEG. Rejects non-images.
 */
export async function processYearbookPhoto(file: File): Promise<Buffer> {
  if (file.size === 0) throw new YearbookError('The selected photo is empty.', 400)
  if (file.size > YEARBOOK_MAX_UPLOAD_BYTES) throw new YearbookError('Photos must be 4 MB or smaller.', 400)
  const input = Buffer.from(await file.arrayBuffer())
  try {
    let output: Buffer | null = null
    for (const quality of PHOTO_JPEG_QUALITIES) {
      output = await sharp(input, { limitInputPixels: 100_000_000 })
        .rotate()
        .flatten({ background: '#ffffff' })
        .jpeg({ quality, mozjpeg: true })
        .toBuffer()
      if (output.byteLength <= YEARBOOK_STORAGE_MAX_BYTES) return output
    }
    throw new YearbookError('This photo is too large to store at full resolution (max 5 MB).', 400)
  } catch (error) {
    if (error instanceof YearbookError) throw error
    throw new YearbookError('That file is not a supported image. Use a JPEG, PNG or WebP photo.', 400)
  }
}

export async function uploadYearbookPhoto(
  admin: AdminClient,
  editionId: string,
  memberId: number,
  kind: 'portrait' | 'entry',
  bytes: Buffer,
): Promise<string> {
  const path = `${editionId}/${memberId}/${kind}-${crypto.randomUUID()}.jpg`
  const previewPath = yearbookPreviewPath(path)
  const previewBytes = await createYearbookPhotoPreview(bytes).catch((error) => {
    console.warn('[yearbook] could not generate photo preview', error)
    return null
  })

  const { data, error } = await admin.storage
    .from(YEARBOOK_PHOTO_BUCKET)
    .upload(path, bytes, { contentType: 'image/jpeg', cacheControl: '31536000', upsert: false })
  if (error || !data) throw new YearbookError('The photo could not be uploaded. Please try again.', 502)

  if (previewBytes) {
    const { error: previewError } = await admin.storage
      .from(YEARBOOK_PHOTO_BUCKET)
      .upload(previewPath, previewBytes, { contentType: 'image/jpeg', cacheControl: '31536000', upsert: true })
    if (previewError) {
      console.warn('[yearbook] could not upload photo preview', previewPath, previewError.message)
    }
  }
  return data.path
}

export async function removeYearbookPhotos(admin: AdminClient, paths: Array<string | null | undefined>) {
  const list = paths.filter((path): path is string => Boolean(path))
  if (list.length === 0) return
  const allPaths = [...new Set(list.flatMap((path) => (isYearbookPhotoPath(path) ? [path, yearbookPreviewPath(path)] : [path])))]
  const { error } = await admin.storage.from(YEARBOOK_PHOTO_BUCKET).remove(allPaths)
  if (error) console.warn('[yearbook] could not remove photos', error.message)
}

export async function canViewerAccessYearbookPhoto(viewer: YearbookViewer, path: string): Promise<boolean> {
  if (!isYearbookPhotoPath(path)) return false
  if (viewer.canManage) return true

  const [{ data: participant }, { data: entry }] = await Promise.all([
    viewer.admin
      .from('yb_participants')
      .select('member_id')
      .eq('member_id', viewer.memberId)
      .eq('portrait_path', path)
      .limit(1)
      .maybeSingle(),
    viewer.admin
      .from('yb_entries')
      .select('id')
      .eq('photo_path', path)
      .or(`author_id.eq.${viewer.memberId},subject_id.eq.${viewer.memberId}`)
      .limit(1)
      .maybeSingle(),
  ])
  return Boolean(participant || entry)
}

/**
 * Downloads a yearbook photo for web display.
 * Serves the lightweight `-preview.jpg` by default, falling back to the original
 * (and lazily backfilling the preview) if the preview does not exist yet.
 */
export async function downloadYearbookPhotoForWeb(
  admin: AdminClient,
  path: string,
  variant: 'preview' | 'full' = 'preview',
): Promise<Uint8Array | null> {
  if (!isYearbookPhotoPath(path)) return null
  if (variant === 'full') {
    return downloadStoragePhoto(admin, path)
  }

  const previewPath = yearbookPreviewPath(path)
  const { data: previewData, error: previewError } = await admin.storage.from(YEARBOOK_PHOTO_BUCKET).download(previewPath)
  if (!previewError && previewData) {
    return new Uint8Array(await previewData.arrayBuffer())
  }

  const fullBytes = await downloadStoragePhoto(admin, path)
  if (!fullBytes) return null

  try {
    const previewBuffer = await createYearbookPhotoPreview(Buffer.from(fullBytes))
    const { error: uploadError } = await admin.storage
      .from(YEARBOOK_PHOTO_BUCKET)
      .upload(previewPath, previewBuffer, { contentType: 'image/jpeg', cacheControl: '31536000', upsert: true })
    if (uploadError) console.warn('[yearbook] could not backfill photo preview', previewPath, uploadError.message)
    return new Uint8Array(previewBuffer)
  } catch (error) {
    console.warn('[yearbook] could not generate fallback preview', path, error)
    return fullBytes
  }
}

async function loadDirectory(admin: AdminClient): Promise<DirectoryRow[]> {
  const { data, error } = await admin
    .from('members_main')
    .select('id, Name, Department, Picture, Status')
    .order('Name', { ascending: true })
  if (error) throw new YearbookError('Could not load members.', 503)
  return ((data ?? []) as DirectoryRow[]).filter((row) => isWritableSubjectStatus(row.Status) && row.Name?.trim())
}

export async function loadYearbookHome(): Promise<YearbookHomeData | null> {
  const viewer = await getYearbookViewer()
  if (!viewer) return null
  const { admin } = viewer
  const edition = await loadCurrentEdition(admin)

  const base: YearbookHomeData = {
    viewer: { memberId: viewer.memberId, name: viewer.name, pictureUrl: viewer.pictureUrl },
    canManage: viewer.canManage,
    edition,
    isWritable: isEditionWritable(edition),
    participation: null,
    participantCount: 0,
    members: [],
    written: [],
    received: [],
    allMessages: null,
  }
  if (!edition) return base

  const [participantsResult, writtenResult, receivedResult, directory, allResult, allMembersResult] = await Promise.all([
    admin.from('yb_participants').select('member_id, quote, portrait_path, joined_at').eq('edition_id', edition.id),
    admin.from('yb_entries').select(ENTRY_COLUMNS).eq('edition_id', edition.id).eq('author_id', viewer.memberId),
    admin
      .from('yb_entries')
      .select(ENTRY_COLUMNS)
      .eq('edition_id', edition.id)
      .eq('subject_id', viewer.memberId)
      .order('created_at', { ascending: true }),
    loadDirectory(admin),
    // Admin-only: every message of the edition, plus names of members who have since left.
    viewer.canManage
      ? admin
          .from('yb_entries')
          .select(ENTRY_COLUMNS)
          .eq('edition_id', edition.id)
          .order('created_at', { ascending: true })
      : null,
    viewer.canManage ? admin.from('members_main').select('id, Name, Picture') : null,
  ])
  if (
    participantsResult.error ||
    writtenResult.error ||
    receivedResult.error ||
    allResult?.error ||
    allMembersResult?.error
  ) {
    throw new YearbookError('Could not load the yearbook.', 503)
  }

  const participants = (participantsResult.data ?? []) as ParticipantRow[]
  const participantIds = new Set(participants.map((row) => row.member_id))
  const own = participants.find((row) => row.member_id === viewer.memberId) ?? null
  const written = (writtenResult.data ?? []) as EntryRow[]
  const received = (receivedResult.data ?? []) as EntryRow[]
  const directoryById = new Map(directory.map((row) => [row.id, row]))
  const allEntries = allResult ? ((allResult.data ?? []) as EntryRow[]) : null
  const allMembersById = new Map(
    ((allMembersResult?.data ?? []) as Array<{ id: number; Name: string | null; Picture: unknown }>).map((row) => [
      row.id,
      row,
    ]),
  )

  const photoUrl = (path: string | null) => (path && isYearbookPhotoPath(path) ? yearbookPhotoApiUrl(path) : null)
  const memberRef = (id: number) => {
    const row = allMembersById.get(id)
    return {
      id,
      name: row?.Name?.trim() || `Member #${id}`,
      pictureUrl: row ? getPictureUrl(row.Picture) : null,
    }
  }

  return {
    ...base,
    participantCount: participantIds.size,
    participation: own
      ? { joinedAt: own.joined_at, quote: own.quote, portraitUrl: photoUrl(own.portrait_path) }
      : null,
    members: sortYearbookDirectoryMembers(
      directory
        .filter((row) => row.id !== viewer.memberId)
        .map((row) => ({
          id: row.id,
          name: row.Name!.trim(),
          department: row.Department,
          pictureUrl: getPictureUrl(row.Picture),
          status: row.Status,
          isActive: isActiveMemberStatus(row.Status),
          isParticipant: participantIds.has(row.id),
        })),
    ),
    written: written.map((entry) => ({
      id: entry.id,
      subjectId: entry.subject_id,
      body: entry.body,
      photoUrl: photoUrl(entry.photo_path),
      hasPhoto: Boolean(entry.photo_path),
      updatedAt: entry.updated_at,
    })),
    received: received.map((entry) => {
      const author = directoryById.get(entry.author_id)
      return {
        id: entry.id,
        author: {
          id: entry.author_id,
          name: author?.Name?.trim() || 'Former member',
          pictureUrl: author ? getPictureUrl(author.Picture) : null,
        },
        body: entry.body,
        photoUrl: photoUrl(entry.photo_path),
        updatedAt: entry.updated_at,
        isPrintable: participantIds.has(entry.author_id),
      }
    }),
    allMessages: allEntries
      ? allEntries.map((entry) => ({
          id: entry.id,
          author: memberRef(entry.author_id),
          subject: memberRef(entry.subject_id),
          body: entry.body,
          photoUrl: photoUrl(entry.photo_path),
          createdAt: entry.created_at,
          updatedAt: entry.updated_at,
          isPrintable: participantIds.has(entry.author_id) && participantIds.has(entry.subject_id),
        }))
      : null,
  }
}

export async function loadYearbookAdminData(admin: AdminClient, editionId?: string | null): Promise<YearbookAdminData> {
  const { data: editionRows, error } = await admin
    .from('yb_editions')
    .select(EDITION_COLUMNS)
    .order('created_at', { ascending: false })
  if (error) throw editionLoadError(error)
  const editions = ((editionRows ?? []) as EditionRow[]).map(toEdition)

  const [participantCounts, entryCounts] = await Promise.all([
    admin.from('yb_participants').select('edition_id'),
    admin.from('yb_entries').select('edition_id'),
  ])
  const countBy = (rows: Array<{ edition_id: string }> | null) => {
    const counts = new Map<string, number>()
    for (const row of rows ?? []) counts.set(row.edition_id, (counts.get(row.edition_id) ?? 0) + 1)
    return counts
  }
  const participantsByEdition = countBy(participantCounts.data as Array<{ edition_id: string }> | null)
  const entriesByEdition = countBy(entryCounts.data as Array<{ edition_id: string }> | null)

  const selected =
    editions.find((edition) => edition.id === editionId) ??
    editions.find((edition) => edition.status === 'open') ??
    editions[0] ??
    null

  const empty: YearbookAdminData = {
    editions: editions.map((edition) => ({
      ...edition,
      participantCount: participantsByEdition.get(edition.id) ?? 0,
      entryCount: entriesByEdition.get(edition.id) ?? 0,
    })),
    selected,
    participants: [],
    entries: [],
    stats: { participants: 0, entries: 0, printableEntries: 0, photos: 0 },
  }
  if (!selected) return empty

  const [participantsResult, entriesResult, directory] = await Promise.all([
    admin.from('yb_participants').select('member_id, quote, portrait_path, joined_at').eq('edition_id', selected.id),
    admin.from('yb_entries').select(ENTRY_COLUMNS).eq('edition_id', selected.id).order('updated_at', { ascending: false }),
    admin.from('members_main').select('id, Name, Department'),
  ])
  if (participantsResult.error || entriesResult.error || directory.error) {
    throw new YearbookError('Could not load yearbook details.', 503)
  }

  const participants = (participantsResult.data ?? []) as ParticipantRow[]
  const entries = (entriesResult.data ?? []) as EntryRow[]
  const names = new Map(
    ((directory.data ?? []) as Array<{ id: number; Name: string | null; Department: string | null }>).map((row) => [
      row.id,
      { name: row.Name?.trim() || `Member #${row.id}`, department: row.Department },
    ]),
  )
  const participantIds = new Set(participants.map((row) => row.member_id))
  const isPrintable = (entry: EntryRow) => participantIds.has(entry.author_id) && participantIds.has(entry.subject_id)

  return {
    ...empty,
    participants: participants
      .map((row) => ({
        memberId: row.member_id,
        name: names.get(row.member_id)?.name ?? `Member #${row.member_id}`,
        department: names.get(row.member_id)?.department ?? null,
        joinedAt: row.joined_at,
        hasPortrait: Boolean(row.portrait_path),
        hasQuote: Boolean(row.quote),
        printableReceived: entries.filter((entry) => entry.subject_id === row.member_id && isPrintable(entry)).length,
        written: entries.filter((entry) => entry.author_id === row.member_id).length,
      }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    entries: entries.map((entry) => ({
      id: entry.id,
      authorName: names.get(entry.author_id)?.name ?? `Member #${entry.author_id}`,
      subjectName: names.get(entry.subject_id)?.name ?? `Member #${entry.subject_id}`,
      body: entry.body,
      hasPhoto: Boolean(entry.photo_path),
      isPrintable: isPrintable(entry),
      updatedAt: entry.updated_at,
    })),
    stats: {
      participants: participants.length,
      entries: entries.length,
      printableEntries: entries.filter(isPrintable).length,
      photos: entries.filter((entry) => entry.photo_path).length + participants.filter((row) => row.portrait_path).length,
    },
  }
}

const EXTERNAL_IMAGE_TIMEOUT_MS = 8_000
const EXTERNAL_IMAGE_MAX_BYTES = 10 * 1024 * 1024

function isSafeExternalImageUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl)
    if (parsed.protocol !== 'https:') return false
    const host = parsed.hostname.toLowerCase()
    if (!host || host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) return false
    // Reject literal IPv4 private/loopback/link-local addresses and IPv6 literals.
    if (host.includes(':') || host.startsWith('[')) return false
    if (/^(127\.|10\.|0\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[0-1])\.)/.test(host)) return false
    return true
  } catch {
    return false
  }
}

function extensionFromContentType(contentType: string | null): string {
  const mime = (contentType ?? '').split(';')[0].trim().toLowerCase()
  if (mime === 'image/png') return 'png'
  if (mime === 'image/webp') return 'webp'
  if (mime === 'image/gif') return 'gif'
  if (mime === 'image/avif') return 'avif'
  return 'jpg'
}

async function downloadStoragePhoto(admin: AdminClient, path: string): Promise<Uint8Array | null> {
  const { data, error } = await admin.storage.from(YEARBOOK_PHOTO_BUCKET).download(path)
  if (error || !data) {
    console.warn('[yearbook] could not download storage photo for export', path, error?.message)
    return null
  }
  return new Uint8Array(await data.arrayBuffer())
}

async function fetchExternalPortrait(url: string): Promise<{ bytes: Uint8Array; extension: string } | null> {
  if (!isSafeExternalImageUrl(url)) return null
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(EXTERNAL_IMAGE_TIMEOUT_MS), redirect: 'follow' })
    if (!response.ok) return null
    const contentType = response.headers.get('content-type')
    if (!contentType || !contentType.toLowerCase().startsWith('image/')) return null
    const contentLength = Number(response.headers.get('content-length') ?? 0)
    if (Number.isFinite(contentLength) && contentLength > EXTERNAL_IMAGE_MAX_BYTES) return null
    const bytes = new Uint8Array(await response.arrayBuffer())
    if (bytes.byteLength === 0 || bytes.byteLength > EXTERNAL_IMAGE_MAX_BYTES) return null
    return { bytes, extension: extensionFromContentType(contentType) }
  } catch {
    return null
  }
}

type ExportRawData = {
  exportData: YearbookExport
  portraitPathByMember: Map<number, string>
  fallbackPortraitUrlByMember: Map<number, string>
  entryPhotoPathById: Map<string, string>
}

async function loadYearbookExportRaw(
  admin: AdminClient,
  editionId: string,
  expiresIn = EXPORT_PHOTO_URL_SECONDS,
): Promise<ExportRawData | null> {
  const { data: editionRow, error } = await admin.from('yb_editions').select(EDITION_COLUMNS).eq('id', editionId).maybeSingle()
  if (error) throw editionLoadError(error)
  if (!editionRow) return null
  const edition = toEdition(editionRow as EditionRow)

  const [participantsResult, entriesResult] = await Promise.all([
    admin.from('yb_participants').select('member_id, quote, portrait_path, joined_at').eq('edition_id', edition.id),
    admin.from('yb_entries').select(ENTRY_COLUMNS).eq('edition_id', edition.id),
  ])
  if (participantsResult.error || entriesResult.error) throw new YearbookError('Could not load the yearbook.', 503)
  const participants = (participantsResult.data ?? []) as ParticipantRow[]
  const entries = (entriesResult.data ?? []) as EntryRow[]

  const memberIds = participants.map((row) => row.member_id)
  const { data: memberRows, error: memberError } = memberIds.length
    ? await admin.from('members_main').select('id, Name, Department, Picture').in('id', memberIds)
    : { data: [], error: null }
  if (memberError) throw new YearbookError('Could not load yearbook members.', 503)
  const members = new Map(
    ((memberRows ?? []) as Array<{ id: number; Name: string | null; Department: string | null; Picture: unknown }>).map(
      (row) => [row.id, row],
    ),
  )

  const participantIds = new Set(memberIds)
  const printable = entries.filter((entry) => participantIds.has(entry.author_id) && participantIds.has(entry.subject_id))
  const signed = await signPhotoPaths(
    admin,
    [...participants.map((row) => row.portrait_path), ...printable.map((entry) => entry.photo_path)],
    expiresIn,
  )

  const portraitPathByMember = new Map<number, string>()
  const fallbackPortraitUrlByMember = new Map<number, string>()
  for (const row of participants) {
    if (row.portrait_path) {
      portraitPathByMember.set(row.member_id, row.portrait_path)
    } else {
      const profilePicture = getPictureUrl(members.get(row.member_id)?.Picture)
      if (profilePicture) fallbackPortraitUrlByMember.set(row.member_id, profilePicture)
    }
  }

  const entryPhotoPathById = new Map<string, string>()
  for (const entry of printable) {
    if (entry.photo_path) entryPhotoPathById.set(entry.id, entry.photo_path)
  }

  const pages = buildYearbookPages(
    participants.map((row) => {
      const member = members.get(row.member_id)
      return {
        memberId: row.member_id,
        name: member?.Name?.trim() || `Member #${row.member_id}`,
        department: member?.Department ?? null,
        quote: row.quote,
        portraitUrl: (row.portrait_path && signed.get(row.portrait_path)) || getPictureUrl(member?.Picture) || null,
      }
    }),
    printable.map((entry) => ({
      id: entry.id,
      authorId: entry.author_id,
      subjectId: entry.subject_id,
      body: entry.body,
      photoUrl: entry.photo_path ? signed.get(entry.photo_path) ?? null : null,
      createdAt: entry.created_at,
      updatedAt: entry.updated_at,
    })),
  )

  return {
    exportData: {
      edition,
      generatedAt: new Date().toISOString(),
      participantCount: pages.length,
      messageCount: pages.reduce((total, page) => total + page.messages.length, 0),
      pages,
    },
    portraitPathByMember,
    fallbackPortraitUrlByMember,
    entryPhotoPathById,
  }
}

/** Print/export data. Photo links are signed for `expiresIn` seconds. */
export async function loadYearbookExport(
  admin: AdminClient,
  editionId: string,
  expiresIn = EXPORT_PHOTO_URL_SECONDS,
): Promise<YearbookExport | null> {
  const raw = await loadYearbookExportRaw(admin, editionId, expiresIn)
  return raw?.exportData ?? null
}

/**
 * Streams a ZIP archive containing original-dimension photos organized by member,
 * optionally bundled with CSV, JSON and per-member text sheets for manual layout design.
 */
export async function createYearbookZipStream(
  admin: AdminClient,
  editionId: string,
  mode: 'zip' | 'photos',
): Promise<{ edition: YearbookEdition; stream: ReadableStream<Uint8Array> } | null> {
  const raw = await loadYearbookExportRaw(admin, editionId)
  if (!raw) return null

  const { exportData, portraitPathByMember, fallbackPortraitUrlByMember, entryPhotoPathById } = raw
  const encoder = new TextEncoder()
  const includeDataFiles = mode === 'zip'

  async function* generateEntries(): AsyncGenerator<ZipEntry> {
    const now = new Date()
    const bundledPages: YearbookExportPage[] = []
    let portraitCount = 0
    let messagePhotoCount = 0
    const skipped: string[] = []

    for (const page of exportData.pages) {
      const folder = yearbookMemberFolder(page)
      let portraitFile: string | null = null

      const storedPortraitPath = portraitPathByMember.get(page.memberId)
      if (storedPortraitPath) {
        const bytes = await downloadStoragePhoto(admin, storedPortraitPath)
        if (bytes) {
          portraitFile = `${folder}/portrait.jpg`
          portraitCount++
          yield { name: portraitFile, data: bytes, modifiedAt: now }
        } else {
          skipped.push(`Portrait for ${page.name} (#${page.memberId}): storage file unavailable`)
        }
      } else {
        const fallbackUrl = fallbackPortraitUrlByMember.get(page.memberId)
        if (fallbackUrl) {
          const fetched = await fetchExternalPortrait(fallbackUrl)
          if (fetched) {
            portraitFile = `${folder}/portrait.${fetched.extension}`
            portraitCount++
            yield { name: portraitFile, data: fetched.bytes, modifiedAt: now }
          } else {
            skipped.push(`Profile picture for ${page.name} (#${page.memberId}): could not fetch external URL`)
          }
        }
      }

      const bundledMessages = []
      for (let i = 0; i < page.messages.length; i++) {
        const message = page.messages[i]
        let photoFile: string | null = null
        const entryPhotoPath = entryPhotoPathById.get(message.id)
        if (entryPhotoPath) {
          const bytes = await downloadStoragePhoto(admin, entryPhotoPath)
          if (bytes) {
            photoFile = `${folder}/${yearbookMessagePhotoFileName(i, message, 'jpg')}`
            messagePhotoCount++
            yield { name: photoFile, data: bytes, modifiedAt: now }
          } else {
            skipped.push(`Photo on message ${message.id} (${message.authorName} -> ${page.name}): storage file unavailable`)
          }
        }
        bundledMessages.push({ ...message, photoFile })
      }

      const bundledPage: YearbookExportPage = {
        ...page,
        portraitFile,
        messages: bundledMessages,
      }
      bundledPages.push(bundledPage)

      if (includeDataFiles) {
        yield {
          name: `${folder}/page.txt`,
          data: encoder.encode(formatYearbookPageText(bundledPage)),
          modifiedAt: now,
          compress: true,
        }
      }
    }

    if (includeDataFiles) {
      const bundledExport: YearbookExport = { ...exportData, pages: bundledPages }
      yield {
        name: 'yearbook.json',
        data: encoder.encode(`${JSON.stringify(bundledExport, null, 2)}\n`),
        modifiedAt: now,
        compress: true,
      }
      yield {
        name: 'yearbook.csv',
        data: encoder.encode(toYearbookCsv(bundledPages, { includeLocalFiles: true })),
        modifiedAt: now,
        compress: true,
      }
    }

    const readmeLines = [
      `${exportData.edition.title} — Yearbook ${includeDataFiles ? 'Full Export' : 'Photos Export'}`,
      '='.repeat(exportData.edition.title.length + 28),
      `Generated at: ${exportData.generatedAt}`,
      `Participants: ${exportData.participantCount}`,
      `Printable messages: ${exportData.messageCount}`,
      `Portraits included: ${portraitCount}`,
      `Message photos included: ${messagePhotoCount}`,
      '',
      'Folder structure:',
      '  pages/<member-name>-<member-id>/',
      '    portrait.<ext>                        Member yearbook portrait (or profile picture fallback)',
      '    <nn>-<author-name>-<message-id>.jpg   Original-dimension photo attached to a message',
      ...(includeDataFiles
        ? [
            '    page.txt                              Readable summary of the member page and messages',
            '',
            'Top-level data files:',
            '  yearbook.csv   Spreadsheet with all pages, messages and local photo paths',
            '  yearbook.json  Structured JSON with all pages, messages and local photo paths',
          ]
        : []),
      '',
      'All uploaded yearbook photos are stored and exported in their original dimensions with EXIF metadata stripped.',
    ]
    if (skipped.length > 0) {
      readmeLines.push('', 'Skipped files:', ...skipped.map((line) => `  - ${line}`))
    }

    yield {
      name: 'README.txt',
      data: encoder.encode(`${readmeLines.join('\n')}\n`),
      modifiedAt: now,
      compress: true,
    }
  }

  return {
    edition: exportData.edition,
    stream: createZipStream(generateEntries()),
  }
}

export function yearbookErrorResponse(error: unknown, fallback: string) {
  if (error instanceof YearbookError) return Response.json({ error: error.message }, { status: error.status })
  if (error instanceof YearbookValidationError) return Response.json({ error: error.message }, { status: 400 })
  console.error('[yearbook]', fallback, error)
  return Response.json({ error: fallback }, { status: 500 })
}
