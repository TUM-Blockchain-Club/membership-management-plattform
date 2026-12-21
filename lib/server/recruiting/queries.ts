import 'server-only'

// Read models for the recruiting workspace (contracts §6): the light list projection, the side-panel
// detail and saved views. All reads use the service role after the route checked the capability.
//
// The builders (`buildListItems`, `buildApplicationDetail`) are pure so tests can check the
// projection rules without a database, in particular the independence rule: review aggregates and
// colleagues' reviews stay hidden until the viewer submitted or skipped their own review.
import { cache } from 'react'
import { NextResponse } from 'next/server'
import { getPictureUrl } from '@/app/dashboard/lib/memberUtils'
import { getFormDefinition, type RecruitingFormDefinition } from '@/lib/recruiting/formDefinition'
import { findDuplicateNameIds, normalizeName } from '@/lib/recruiting/knockouts'
import { reviewAverage } from '@/lib/recruiting/rubric'
import {
  normalizeDepartmentName,
  normalizeDepartmentRatings,
  RECRUITING_RECOMMENDATIONS,
} from '@/lib/recruiting/constants'
import type {
  RecruitingApplicationDetail,
  RecruitingApplicationListItem,
  RecruitingApplicationRow,
  RecruitingCycle,
  RecruitingEventRow,
  RecruitingMemberSummary,
  RecruitingMessageRow,
  RecruitingNoteRow,
  RecruitingPotentialMarkRow,
  RecruitingRecommendationTally,
  RecruitingReviewRow,
  RecruitingSavedViewConfig,
  RecruitingSavedViewRow,
} from '@/lib/recruiting/types'
import type { RecruitingApiError } from '@/lib/recruiting/types'
import { recruitingErrorResponse, statusForRecruitingError } from './access'
import { getRecruitingDb, listCycles, RecruitingDbError, RecruitingSetupError, type RecruitingDbClient } from './db'

// ---------------------------------------------------------------------------------------------
// Columns
// ---------------------------------------------------------------------------------------------

const BASE_LIST_COLUMNS = [
  'id', 'cycle_id', 'reference', 'submitted_at', 'source', 'full_name', 'email', 'linkedin_url', 'github_url',
  'in_munich', 'university', 'university_other', 'subject', 'degree', 'degree_other', 'semester', 'hours_per_week',
  'hackathon_before', 'onboarding_available', 'department_ratings', 'cv_status', 'stage', 'outcome', 'outcome_at',
  'final_department', 'owner_member_id', 'co_interviewer_member_ids', 'interview_at', 'gmail_thread_id',
  'last_outbound_at', 'last_inbound_at', 'follow_up_count', 'next_follow_up_at', 'unresponsive_at', 'updated_at',
] as const

const E14_LIST_COLUMNS = ['interviewed_at', 'is_test'] as const

export const LIST_COLUMNS = [...BASE_LIST_COLUMNS, ...E14_LIST_COLUMNS] as const

const DETAIL_EXTRA_COLUMNS = [
  'motivation_remote', 'answers', 'privacy_consent_at', 'added_by_member_id', 'outcome_by', 'rejection_reason', 'cv_path',
] as const

export type RecruitingListRow = Pick<RecruitingApplicationRow, (typeof LIST_COLUMNS)[number]>
export type RecruitingDetailRow = RecruitingListRow & Pick<RecruitingApplicationRow, (typeof DETAIL_EXTRA_COLUMNS)[number]>

export type RecruitingReviewLite = Pick<
  RecruitingReviewRow,
  'application_id' | 'reviewer_member_id' | 'state' | 'scores' | 'recommendation' | 'kind'
>
export type RecruitingMarkLite = Pick<RecruitingPotentialMarkRow, 'application_id' | 'member_id' | 'created_at'>
export type RecruitingMessageLite = Pick<RecruitingMessageRow, 'application_id' | 'direction' | 'state' | 'created_at'>

const REVIEW_LITE_COLUMNS = 'application_id, reviewer_member_id, state, scores, recommendation, kind'
const MESSAGE_LITE_COLUMNS = 'application_id, direction, state, created_at'
const MESSAGE_DETAIL_COLUMNS =
  'id, cycle_id, application_id, direction, template_key, to_email, from_email, subject, body_text, triggered_by_member_id, state, attempts, next_attempt_at, claimed_at, last_error, gmail_message_id, gmail_thread_id, sent_at, received_at, created_at, updated_at'
const MEMBER_COLUMNS = 'id, Name, Department, Picture'

// ---------------------------------------------------------------------------------------------
// Low-level helpers
// ---------------------------------------------------------------------------------------------

const PAGE = 1000

const MISSING_CODES = new Set(['PGRST202', 'PGRST205', '42P01', '42883', '42703'])

function fail(error: { code?: string; message?: string }, what: string): never {
  if (MISSING_CODES.has(error.code ?? '')) throw new RecruitingSetupError(`${what}: apply supabase/recruiting.sql (${error.code})`)
  throw new RecruitingDbError(`${what} failed: ${error.message ?? 'unknown error'}`, error.code)
}

type PagedQuery<T> = { range: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { code?: string; message?: string } | null }> }

/** Reads every row of a query in pages of 1000 (PostgREST caps responses at its `max-rows`). */
export async function selectAll<T>(build: () => PagedQuery<T>, what: string): Promise<T[]> {
  const rows: T[] = []
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await build().range(from, from + PAGE - 1)
    if (error) fail(error, what)
    rows.push(...(data ?? []))
    if (!data || data.length < PAGE) return rows
  }
}

async function selectAllWithColumnFallback<T>(
  buildPrimary: () => PagedQuery<T>,
  buildFallback: () => PagedQuery<T>,
  what: string,
): Promise<T[]> {
  const rows: T[] = []
  let useFallback = false
  for (let from = 0; ; from += PAGE) {
    let { data, error } = await (useFallback ? buildFallback() : buildPrimary()).range(from, from + PAGE - 1)
    if (error && error.code === '42703' && !useFallback && from === 0) {
      useFallback = true
      ;({ data, error } = await buildFallback().range(from, from + PAGE - 1))
    }
    if (error) fail(error, what)
    rows.push(...(data ?? []))
    if (!data || data.length < PAGE) return rows
  }
}

type MemberRow = { id: number; Name: string | null; Department: string | null; Picture: unknown }

export function toMemberSummary(row: MemberRow): RecruitingMemberSummary {
  return {
    id: row.id,
    name: row.Name?.trim() || `Member #${row.id}`,
    department: row.Department ?? null,
    picture_url: getPictureUrl(row.Picture),
  }
}

/** Board Members (possible owners/reviewers) plus every other referenced member id. */
export async function loadMemberSummaries(db: RecruitingDbClient, ids: Iterable<number | null | undefined>): Promise<Record<number, RecruitingMemberSummary>> {
  const wanted = [...new Set([...ids].filter((id): id is number => typeof id === 'number'))]
  const [board, referenced] = await Promise.all([
    db.from('members_main').select(MEMBER_COLUMNS).eq('Role', 'Board Member'),
    wanted.length ? db.from('members_main').select(MEMBER_COLUMNS).in('id', wanted) : Promise.resolve({ data: [], error: null }),
  ])
  if (board.error) fail(board.error, 'loadMemberSummaries')
  if (referenced.error) fail(referenced.error, 'loadMemberSummaries')
  const members: Record<number, RecruitingMemberSummary> = {}
  for (const row of [...(board.data ?? []), ...(referenced.data ?? [])] as MemberRow[]) members[row.id] = toMemberSummary(row)
  return members
}

// ---------------------------------------------------------------------------------------------
// Pure projection rules
// ---------------------------------------------------------------------------------------------

const emptyTally = (): RecruitingRecommendationTally =>
  Object.fromEntries(RECRUITING_RECOMMENDATIONS.map((key) => [key, 0])) as RecruitingRecommendationTally

/** Review aggregates for one application, respecting the independence rule. */
export function summarizeReviews(reviews: RecruitingReviewLite[], viewerId: number) {
  const board = reviews.filter((review) => (review.kind ?? 'board') === 'board')
  const submitted = board.filter((review) => review.state === 'submitted')
  const mine = board.find((review) => review.reviewer_member_id === viewerId) ?? null
  const visible = mine !== null
  let average: number | null = null
  let tally: RecruitingRecommendationTally | null = null
  if (visible) {
    const averages = submitted.map((review) => reviewAverage(review.scores)).filter((value): value is number => value !== null)
    average = averages.length ? Math.round((averages.reduce((sum, value) => sum + value, 0) / averages.length) * 100) / 100 : null
    tally = emptyTally()
    for (const review of submitted) if (review.recommendation) tally[review.recommendation] += 1
  }
  return {
    review_count: submitted.length,
    my_review_state: mine?.state ?? null,
    average_score: average,
    recommendation_tally: tally,
  }
}

/** State of the newest outbound message when it has not been sent yet. */
export function pendingMessageState(messages: RecruitingMessageLite[]): RecruitingApplicationListItem['pending_message_state'] {
  const outbound = messages
    .filter((message) => message.direction === 'out')
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))
  const newest = outbound[0]
  if (!newest) return null
  return newest.state === 'queued' || newest.state === 'sending' || newest.state === 'failed' ? newest.state : null
}

function groupBy<T extends { application_id: string | null }>(rows: T[]): Map<string, T[]> {
  const map = new Map<string, T[]>()
  for (const row of rows) {
    if (!row.application_id) continue
    const list = map.get(row.application_id)
    if (list) list.push(row)
    else map.set(row.application_id, [row])
  }
  return map
}

export function toListItem(
  row: RecruitingListRow,
  context: {
    viewerId: number
    reviews: RecruitingReviewLite[]
    marks: RecruitingMarkLite[]
    messages: RecruitingMessageLite[]
    duplicateNameIds: ReadonlySet<string>
  },
): RecruitingApplicationListItem {
  const item = {} as Record<string, unknown>
  for (const column of LIST_COLUMNS) item[column] = row[column]
  return {
    ...(item as RecruitingListRow),
    department_ratings: normalizeDepartmentRatings(row.department_ratings),
    final_department: normalizeDepartmentName(row.final_department),
    interviewed_at: row.interviewed_at ?? null,
    is_test: Boolean(row.is_test),
    co_interviewer_member_ids: row.co_interviewer_member_ids ?? [],
    follow_up_count: row.follow_up_count ?? 0,
    ...summarizeReviews(context.reviews, context.viewerId),
    potential_mark_member_ids: [...context.marks]
      .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))
      .map((mark) => mark.member_id),
    pending_message_state: pendingMessageState(context.messages),
    duplicate_name: context.duplicateNameIds.has(row.id),
  }
}

export function buildListItems(input: {
  rows: RecruitingListRow[]
  reviews: RecruitingReviewLite[]
  marks: RecruitingMarkLite[]
  messages: RecruitingMessageLite[]
  viewerId: number
}): RecruitingApplicationListItem[] {
  const reviews = groupBy(input.reviews)
  const marks = groupBy(input.marks)
  const messages = groupBy(input.messages)
  const duplicateNameIds = findDuplicateNameIds(input.rows)
  return input.rows.map((row) =>
    toListItem(row, {
      viewerId: input.viewerId,
      reviews: reviews.get(row.id) ?? [],
      marks: marks.get(row.id) ?? [],
      messages: messages.get(row.id) ?? [],
      duplicateNameIds,
    }),
  )
}

/** Member ids a list needs avatars/names for. */
export function referencedMemberIds(items: RecruitingApplicationListItem[]): number[] {
  const ids = new Set<number>()
  for (const item of items) {
    if (item.owner_member_id) ids.add(item.owner_member_id)
    for (const id of item.co_interviewer_member_ids) ids.add(id)
    for (const id of item.potential_mark_member_ids) ids.add(id)
  }
  return [...ids]
}

export function buildApplicationDetail(input: {
  row: RecruitingDetailRow
  viewerId: number
  reviews: RecruitingReviewRow[]
  marks: RecruitingMarkLite[]
  notes: RecruitingNoteRow[]
  events: RecruitingEventRow[]
  messages: Omit<RecruitingMessageRow, 'body_html' | 'variables'>[]
  sameNameCount: number
  members: Record<number, RecruitingMemberSummary>
}): RecruitingApplicationDetail {
  const { row, viewerId } = input
  const board = input.reviews.filter((review) => (review.kind ?? 'board') === 'board')
  const mine = board.find((review) => review.reviewer_member_id === viewerId) ?? null
  const listItem = toListItem(row, {
    viewerId,
    reviews: board,
    marks: input.marks,
    messages: input.messages,
    duplicateNameIds: input.sameNameCount > 1 ? new Set([row.id]) : new Set(),
  })
  const strip = (review: RecruitingReviewRow) => {
    const { cycle_id: _cycle, ...rest } = review
    void _cycle
    return { ...rest, reviewer: input.members[review.reviewer_member_id] ?? null }
  }
  return {
    ...listItem,
    motivation_remote: row.motivation_remote ?? null,
    answers: row.answers ?? {},
    privacy_consent_at: row.privacy_consent_at ?? null,
    added_by_member_id: row.added_by_member_id ?? null,
    outcome_by: row.outcome_by ?? null,
    rejection_reason: row.rejection_reason ?? null,
    has_cv: row.cv_status === 'ok' && Boolean(row.cv_path),
    my_review: mine,
    reviews: mine ? board.map(strip) : null,
    potential_marks: [...input.marks]
      .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))
      .map((mark) => ({ member_id: mark.member_id, created_at: mark.created_at })),
    notes: [...input.notes].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at)),
    events: [...input.events].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at)),
    messages: [...input.messages].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at)),
    members: input.members,
  }
}

/** Member ids the side panel shows (reviewers only when reviews are visible). */
export function detailMemberIds(detail: Omit<RecruitingApplicationDetail, 'members'>): number[] {
  const ids = new Set<number>()
  const add = (id: number | null | undefined) => { if (typeof id === 'number') ids.add(id) }
  add(detail.owner_member_id)
  add(detail.added_by_member_id)
  add(detail.outcome_by)
  detail.co_interviewer_member_ids.forEach(add)
  detail.potential_marks.forEach((mark) => add(mark.member_id))
  detail.notes.forEach((note) => add(note.author_member_id))
  detail.events.forEach((event) => add(event.actor_member_id))
  detail.messages.forEach((message) => add(message.triggered_by_member_id))
  detail.reviews?.forEach((review) => add(review.reviewer_member_id))
  return [...ids]
}

// ---------------------------------------------------------------------------------------------
// Database reads
// ---------------------------------------------------------------------------------------------

/** Cycles for this request (the layout and the page both need them). */
export const getCyclesForRequest = cache(async (): Promise<RecruitingCycle[]> => listCycles(getRecruitingDb()))

/** The form a cycle uses: the code definition (single source), else the stored JSON. */
export async function getCycleFormDefinition(cycle: Pick<RecruitingCycle, 'form_version'>, db: RecruitingDbClient = getRecruitingDb()): Promise<RecruitingFormDefinition | null> {
  const known = getFormDefinition(cycle.form_version)
  if (known) return known
  const { data, error } = await db.from('recruiting_form_versions').select('definition').eq('version', cycle.form_version).maybeSingle()
  if (error) fail(error, 'getCycleFormDefinition')
  return (data as { definition: RecruitingFormDefinition } | null)?.definition ?? null
}

export async function listApplicationItems(db: RecruitingDbClient, cycleId: string, viewerId: number) {
  const [rows, reviews, marks, messages] = await Promise.all([
    selectAllWithColumnFallback<RecruitingListRow>(
      () => db.from('recruiting_applications').select(LIST_COLUMNS.join(', ')).eq('cycle_id', cycleId).order('submitted_at', { ascending: false }).order('id') as unknown as PagedQuery<RecruitingListRow>,
      () => db.from('recruiting_applications').select(BASE_LIST_COLUMNS.join(', ')).eq('cycle_id', cycleId).order('submitted_at', { ascending: false }).order('id') as unknown as PagedQuery<RecruitingListRow>,
      'list applications',
    ),
    selectAll<RecruitingReviewLite>(
      () => db.from('recruiting_reviews').select(REVIEW_LITE_COLUMNS).eq('cycle_id', cycleId).order('id') as unknown as PagedQuery<RecruitingReviewLite>,
      'list reviews',
    ),
    selectAll<RecruitingMarkLite>(
      () => db.from('recruiting_potential_marks').select('application_id, member_id, created_at').eq('cycle_id', cycleId).order('application_id').order('member_id') as unknown as PagedQuery<RecruitingMarkLite>,
      'list potential marks',
    ),
    selectAll<RecruitingMessageLite>(
      () => db.from('recruiting_messages').select(MESSAGE_LITE_COLUMNS).eq('cycle_id', cycleId).eq('direction', 'out').order('id') as unknown as PagedQuery<RecruitingMessageLite>,
      'list messages',
    ),
  ])
  const items = buildListItems({ rows, reviews, marks, messages, viewerId })
  const members = await loadMemberSummaries(db, [...referencedMemberIds(items), viewerId])
  return { items, members }
}

export async function getApplicationDetail(db: RecruitingDbClient, applicationId: string, viewerId: number): Promise<RecruitingApplicationDetail | null> {
  let { data, error } = await db
    .from('recruiting_applications')
    .select([...LIST_COLUMNS, ...DETAIL_EXTRA_COLUMNS].join(', '))
    .eq('id', applicationId)
    .maybeSingle()
  if (error && error.code === '42703') {
    ;({ data, error } = await db
      .from('recruiting_applications')
      .select([...BASE_LIST_COLUMNS, ...DETAIL_EXTRA_COLUMNS].join(', '))
      .eq('id', applicationId)
      .maybeSingle())
  }
  if (error) fail(error, 'getApplicationDetail')
  if (!data) return null
  const row = data as unknown as RecruitingDetailRow
  const [reviews, marks, notes, events, messages, names] = await Promise.all([
    db.from('recruiting_reviews').select('*').eq('application_id', applicationId),
    db.from('recruiting_potential_marks').select('application_id, member_id, created_at').eq('application_id', applicationId),
    db.from('recruiting_notes').select('*').eq('application_id', applicationId).order('created_at', { ascending: false }),
    db.from('recruiting_events').select('*').eq('application_id', applicationId).order('created_at', { ascending: false }).limit(500),
    db.from('recruiting_messages').select(MESSAGE_DETAIL_COLUMNS).eq('application_id', applicationId).order('created_at', { ascending: false }),
    selectAll<{ id: string; full_name: string }>(
      () => db.from('recruiting_applications').select('id, full_name').eq('cycle_id', row.cycle_id).order('id') as unknown as PagedQuery<{ id: string; full_name: string }>,
      'list names',
    ),
  ])
  for (const [result, what] of [[reviews, 'reviews'], [marks, 'marks'], [notes, 'notes'], [events, 'events'], [messages, 'messages']] as const) {
    if (result.error) fail(result.error, `getApplicationDetail ${what}`)
  }
  const key = normalizeName(row.full_name)
  const sameNameCount = names.filter((item) => normalizeName(item.full_name) === key).length
  const base = buildApplicationDetail({
    row,
    viewerId,
    reviews: (reviews.data ?? []) as RecruitingReviewRow[],
    marks: (marks.data ?? []) as RecruitingMarkLite[],
    notes: (notes.data ?? []) as RecruitingNoteRow[],
    events: (events.data ?? []) as RecruitingEventRow[],
    messages: (messages.data ?? []) as unknown as Omit<RecruitingMessageRow, 'body_html' | 'variables'>[],
    sameNameCount,
    members: {},
  })
  const members = await loadMemberSummaries(db, [...detailMemberIds(base), viewerId])
  return buildApplicationDetail({
    row,
    viewerId,
    reviews: (reviews.data ?? []) as RecruitingReviewRow[],
    marks: (marks.data ?? []) as RecruitingMarkLite[],
    notes: (notes.data ?? []) as RecruitingNoteRow[],
    events: (events.data ?? []) as RecruitingEventRow[],
    messages: (messages.data ?? []) as unknown as Omit<RecruitingMessageRow, 'body_html' | 'variables'>[],
    sameNameCount,
    members,
  })
}

/** Storage path and status of an application's CV. */
export async function getApplicationCv(db: RecruitingDbClient, applicationId: string) {
  const { data, error } = await db
    .from('recruiting_applications')
    .select('id, full_name, cv_path, cv_status')
    .eq('id', applicationId)
    .maybeSingle()
  if (error) fail(error, 'getApplicationCv')
  return data as { id: string; full_name: string; cv_path: string | null; cv_status: RecruitingApplicationRow['cv_status'] } | null
}

export async function applicationExists(db: RecruitingDbClient, applicationId: string): Promise<boolean> {
  const { data, error } = await db.from('recruiting_applications').select('id').eq('id', applicationId).maybeSingle()
  if (error) fail(error, 'applicationExists')
  return Boolean(data)
}

// ---------------------------------------------------------------------------------------------
// Saved views (no RPC; contracts §4)
// ---------------------------------------------------------------------------------------------

const VIEW_COLUMNS = 'id, owner_member_id, name, shared, position, config, created_at, updated_at'

export const SAVED_VIEW_MAX_CONFIG_BYTES = 20_000
export const SAVED_VIEW_LIMIT_PER_MEMBER = 50

export type SavedViewInput = { name: string; shared: boolean; position: number; config: RecruitingSavedViewConfig }

/** Validates a saved-view body. `partial` allows PATCH bodies with only some keys. */
export function parseSavedViewInput(body: unknown, partial = false):
  | { ok: true; value: Partial<SavedViewInput> }
  | { ok: false; field: string } {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { ok: false, field: 'body' }
  const input = body as Record<string, unknown>
  const value: Partial<SavedViewInput> = {}
  if (input.name !== undefined || !partial) {
    if (typeof input.name !== 'string') return { ok: false, field: 'name' }
    const name = input.name.trim()
    if (name.length < 1 || [...name].length > 60) return { ok: false, field: 'name' }
    value.name = name
  }
  if (input.shared !== undefined || !partial) {
    if (input.shared === undefined && !partial) value.shared = false
    else if (typeof input.shared !== 'boolean') return { ok: false, field: 'shared' }
    else value.shared = input.shared
  }
  if (input.position !== undefined) {
    if (typeof input.position !== 'number' || !Number.isInteger(input.position) || input.position < 0 || input.position > 10_000) {
      return { ok: false, field: 'position' }
    }
    value.position = input.position
  } else if (!partial) value.position = 0
  if (input.config !== undefined || !partial) {
    const config = input.config as Record<string, unknown> | undefined
    if (!config || typeof config !== 'object' || Array.isArray(config)) return { ok: false, field: 'config' }
    if (config.type !== 'table' && config.type !== 'board') return { ok: false, field: 'config' }
    if (JSON.stringify(config).length > SAVED_VIEW_MAX_CONFIG_BYTES) return { ok: false, field: 'config' }
    value.config = config as RecruitingSavedViewConfig
  }
  return { ok: true, value }
}

export async function listSavedViews(db: RecruitingDbClient, viewerId: number): Promise<RecruitingSavedViewRow[]> {
  const { data, error } = await db
    .from('recruiting_saved_views')
    .select(VIEW_COLUMNS)
    .or(`owner_member_id.eq.${Number(viewerId)},shared.eq.true`)
    .order('position')
    .order('created_at')
  if (error) fail(error, 'listSavedViews')
  return (data ?? []) as RecruitingSavedViewRow[]
}

export async function getSavedView(db: RecruitingDbClient, viewId: string): Promise<RecruitingSavedViewRow | null> {
  const { data, error } = await db.from('recruiting_saved_views').select(VIEW_COLUMNS).eq('id', viewId).maybeSingle()
  if (error) fail(error, 'getSavedView')
  return (data ?? null) as RecruitingSavedViewRow | null
}

export async function countOwnSavedViews(db: RecruitingDbClient, ownerId: number): Promise<number> {
  const { count, error } = await db.from('recruiting_saved_views').select('id', { count: 'exact', head: true }).eq('owner_member_id', ownerId)
  if (error) fail(error, 'countOwnSavedViews')
  return count ?? 0
}

export async function insertSavedView(db: RecruitingDbClient, ownerId: number, input: SavedViewInput): Promise<RecruitingSavedViewRow> {
  const { data, error } = await db
    .from('recruiting_saved_views')
    .insert({ owner_member_id: ownerId, name: input.name, shared: input.shared, position: input.position, config: input.config })
    .select(VIEW_COLUMNS)
    .single()
  if (error) fail(error, 'insertSavedView')
  return data as RecruitingSavedViewRow
}

/** Updates a view only when the actor owns it; returns null otherwise. */
export async function updateSavedView(db: RecruitingDbClient, ownerId: number, viewId: string, input: Partial<SavedViewInput>): Promise<RecruitingSavedViewRow | null> {
  const { data, error } = await db
    .from('recruiting_saved_views')
    .update({ ...input, updated_at: new Date().toISOString() })
    .eq('id', viewId)
    .eq('owner_member_id', ownerId)
    .select(VIEW_COLUMNS)
    .maybeSingle()
  if (error) fail(error, 'updateSavedView')
  return (data ?? null) as RecruitingSavedViewRow | null
}

export async function deleteSavedView(db: RecruitingDbClient, ownerId: number, viewId: string): Promise<boolean> {
  const { data, error } = await db
    .from('recruiting_saved_views')
    .delete()
    .eq('id', viewId)
    .eq('owner_member_id', ownerId)
    .select('id')
  if (error) fail(error, 'deleteSavedView')
  return Array.isArray(data) && data.length > 0
}

// ---------------------------------------------------------------------------------------------
// Shared route helpers
// ---------------------------------------------------------------------------------------------

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export const isUuid = (value: unknown): value is string => typeof value === 'string' && UUID_PATTERN.test(value)

/** Signed CV URLs live at most this long (contracts §7: ≤ 10 minutes). */
export const CV_SIGNED_URL_SECONDS = 600

const ERROR_MESSAGES: Record<string, string> = {
  forbidden: 'You do not have permission to do this in recruiting.',
  not_found: 'This application no longer exists.',
  invalid_payload: 'Check the highlighted value and try again.',
  invalid_field: 'Check the highlighted answer and try again.',
  duplicate_email: 'Someone with this email already applied in this semester.',
  cv_missing: 'The CV upload could not be found. Upload it again.',
  conflict: 'Someone else changed this in the meantime. Reload and try again.',
}

/** JSON error for an RPC `{ ok: false, error, field?, reason? }` result. */
export function rpcErrorResponse(result: { error: string; field?: string; reason?: string }) {
  const message = ERROR_MESSAGES[result.error] ?? 'The request could not be completed.'
  const detail = result.field ? `${message} (${result.field}${result.reason ? `: ${result.reason}` : ''})` : message
  return recruitingErrorResponse(statusForRecruitingError(result.error), result.error as RecruitingApiError['error'], detail, result.field)
}

/** Runs a route body and turns setup/database failures into JSON errors instead of HTML 500s. */
export async function handleRecruitingRoute(run: () => Promise<Response>): Promise<Response> {
  try {
    return await run()
  } catch (error) {
    if (error instanceof RecruitingSetupError) return recruitingErrorResponse(503, 'setup_required', error.message)
    console.error('[recruiting] request failed', error instanceof Error ? error.message : error)
    return recruitingErrorResponse(500, 'server_error', 'Something went wrong. Try again in a moment.')
  }
}

/** Parses a JSON body; returns undefined for invalid JSON. */
export async function readJson(request: Request): Promise<unknown> {
  try {
    return await request.json()
  } catch {
    return undefined
  }
}

export const jsonOk = <T extends object>(body: T, init?: ResponseInit) => NextResponse.json({ ok: true, ...body }, init)
