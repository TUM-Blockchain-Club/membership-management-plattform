import 'server-only'

// Server reads for the recruiting dashboard (E7): one cycle's applications (light columns), board
// reviews (who and state only), potential marks, outbound message states and invite events, then
// `computeDashboardMetrics`. Service role only; callers check the `access` capability first.
import type { RecruitingCycle } from '@/lib/recruiting/types'
import { RecruitingDbError, RecruitingSetupError, type RecruitingDbClient } from '@/lib/server/recruiting/db'
import {
  computeDashboardMetrics,
  withReviewCounts,
  type DashboardApplication,
  type DashboardEvent,
  type DashboardMember,
  type DashboardMessage,
  type DashboardReview,
  type RecruitingDashboardResponse,
} from './metrics'

const MISSING_CODES = new Set(['PGRST202', 'PGRST205', '42P01', '42883'])

function fail(error: { code?: string; message?: string }, what: string): never {
  if (MISSING_CODES.has(error.code ?? '')) throw new RecruitingSetupError(`${what}: apply supabase/recruiting.sql (${error.code})`)
  throw new RecruitingDbError(`${what} failed: ${error.message ?? 'unknown error'}`, error.code)
}

const APPLICATION_COLUMNS = [
  'id', 'full_name', 'submitted_at', 'in_munich', 'degree', 'semester', 'hours_per_week', 'onboarding_available',
  'department_ratings', 'stage', 'outcome', 'final_department', 'owner_member_id', 'interview_at', 'last_outbound_at',
  'last_inbound_at', 'unresponsive_at',
].join(', ')

type ApplicationRow = Omit<DashboardApplication, 'review_count' | 'potential_mark_member_ids'>

const pictureUrl = (value: unknown) => (typeof value === 'string' && /^https:\/\//.test(value) ? value : null)

async function loadMembers(db: RecruitingDbClient, ids: number[]): Promise<Record<number, DashboardMember>> {
  const unique = [...new Set(ids)]
  if (!unique.length) return {}
  const { data, error } = await db.from('members_main').select('id, Name, Picture').in('id', unique)
  if (error) fail(error, 'dashboard members')
  const members: Record<number, DashboardMember> = {}
  for (const row of (data ?? []) as { id: number; Name: string | null; Picture?: string | null }[]) {
    members[row.id] = { id: row.id, name: row.Name?.trim() || 'Member', picture_url: pictureUrl(row.Picture) }
  }
  return members
}

/** Dashboard body for one cycle (or the empty body when there is no cycle). */
export async function loadDashboard(db: RecruitingDbClient, cycle: RecruitingCycle | null, now = new Date()): Promise<RecruitingDashboardResponse> {
  if (!cycle) return { ok: true, cycle: null, metrics: null }

  const [applications, reviews, marks, messages, events] = await Promise.all([
    db.from('recruiting_applications').select(APPLICATION_COLUMNS).eq('cycle_id', cycle.id),
    db.from('recruiting_reviews').select('application_id, reviewer_member_id, kind, state').eq('cycle_id', cycle.id),
    db.from('recruiting_potential_marks').select('application_id, member_id').eq('cycle_id', cycle.id),
    // Inbound mail is not needed (last_inbound_at is on the application); bodies are never read.
    db.from('recruiting_messages').select('application_id, direction, template_key, state, created_at').eq('cycle_id', cycle.id).eq('direction', 'out'),
    db.from('recruiting_events').select('application_id, type, created_at').eq('cycle_id', cycle.id).in('type', ['invited']),
  ])
  for (const result of [applications, reviews, marks, messages, events]) if (result.error) fail(result.error, 'loadDashboard')

  const reviewRows = (reviews.data ?? []) as DashboardReview[]
  const rows = withReviewCounts(
    (applications.data ?? []) as unknown as ApplicationRow[],
    reviewRows,
    (marks.data ?? []) as { application_id: string; member_id: number }[],
  )
  const memberIds = [
    ...reviewRows.filter((review) => review.kind === 'board').map((review) => review.reviewer_member_id),
    ...rows.map((row) => row.owner_member_id).filter((id): id is number => id !== null),
  ]
  const members = await loadMembers(db, memberIds)

  const metrics = computeDashboardMetrics({
    cycle,
    applications: rows,
    reviews: reviewRows,
    messages: (messages.data ?? []) as DashboardMessage[],
    events: (events.data ?? []) as DashboardEvent[],
    members,
    now,
  })
  return { ok: true, cycle, metrics }
}

/** Unexpected errors: 503 when recruiting is not set up, else 500. */
export function dashboardFailure(error: unknown): { status: number; error: 'setup_required' | 'server_error'; message: string } {
  if (error instanceof RecruitingSetupError) return { status: 503, error: 'setup_required', message: error.message }
  console.error('[recruiting] dashboard', error instanceof Error ? error.message : error)
  return { status: 500, error: 'server_error', message: 'The dashboard could not be loaded. Try again.' }
}
