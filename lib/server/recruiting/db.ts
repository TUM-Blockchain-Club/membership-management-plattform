import 'server-only'

// Service-role access to the recruiting schema plus typed wrappers for every platform RPC.
// Callers must have checked the actor's capability first (see ./access.ts); every RPC re-checks it.
import type { SupabaseClient } from '@supabase/supabase-js'
import { getSupabaseAdminClient } from '@/lib/server/supabaseAdmin'
import type { RecruitingCapability, RecruitingCyclePhase, RecruitingRecommendation } from '@/lib/recruiting/constants'
import type { RecruitingAnswers, RecruitingFormDefinition } from '@/lib/recruiting/formDefinition'
import type { RecruitingAction } from '@/lib/recruiting/pipeline'
import type {
  RecruitingBookingUrlResult,
  RecruitingCycle,
  RecruitingCycleResult,
  RecruitingCycleRow,
  RecruitingFormPublishResult,
  RecruitingManualApplicationResult,
  RecruitingMarkFailedResult,
  RecruitingMarkSentResult,
  RecruitingMessageRow,
  RecruitingNoteResult,
  RecruitingReviewResult,
  RecruitingReviewState,
  RecruitingSubmitResult,
  RecruitingTemplateUpdateResult,
  RecruitingTogglePotentialResult,
  RecruitingTransitionResult,
  RecruitingWithdrawPreviewResult,
  RecruitingWithdrawResult,
} from '@/lib/recruiting/types'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type RecruitingDbClient = SupabaseClient<any, 'public', any>

export class RecruitingSetupError extends Error {
  constructor(reason: string) {
    super("Recruiting isn't set up on this server yet.")
    console.error(`[recruiting] setup incomplete: ${reason}`)
  }
}

export class RecruitingDbError extends Error {
  constructor(message: string, public code?: string) {
    super(message)
  }
}

// PostgREST: relation/function not in schema cache; Postgres: undefined table/function.
const MISSING_CODES = new Set(['PGRST202', 'PGRST205', '42P01', '42883'])

/** The service-role client. Throws `RecruitingSetupError` when the server has no service key. */
export function getRecruitingDb(): RecruitingDbClient {
  const client = getSupabaseAdminClient()
  if (!client) throw new RecruitingSetupError('SUPABASE_SERVICE_ROLE_KEY or NEXT_PUBLIC_SUPABASE_URL is missing')
  return client as RecruitingDbClient
}

function fail(error: { code?: string; message?: string }, what: string): never {
  if (MISSING_CODES.has(error.code ?? '')) throw new RecruitingSetupError(`${what}: apply supabase/recruiting.sql (${error.code})`)
  throw new RecruitingDbError(`${what} failed: ${error.message ?? 'unknown error'}`, error.code)
}

async function rpc<T>(name: string, args: Record<string, unknown>, db: RecruitingDbClient = getRecruitingDb()): Promise<T> {
  const { data, error } = await db.rpc(name, args)
  if (error) fail(error, name)
  return data as T
}

// ---------------------------------------------------------------------------------------------
// Cycles
// ---------------------------------------------------------------------------------------------

export const CYCLE_COLUMNS =
  'id, name, opens_at, closes_at, screening_due_at, form_version, automation_enabled, created_by, created_at, updated_at'

/** Same rule as `recruiting_phase_at` in SQL. */
export function getCyclePhase(cycle: Pick<RecruitingCycleRow, 'opens_at' | 'closes_at' | 'screening_due_at'>, now = new Date()): RecruitingCyclePhase {
  const at = now.getTime()
  if (at < Date.parse(cycle.opens_at)) return 'upcoming'
  if (at < Date.parse(cycle.closes_at)) return 'open'
  if (at < Date.parse(cycle.screening_due_at)) return 'screening'
  return 'closed'
}

export const withPhase = (row: RecruitingCycleRow, now = new Date()): RecruitingCycle => ({ ...row, phase: getCyclePhase(row, now) })

/** All cycles, newest first (by opening date). */
export async function listCycles(db: RecruitingDbClient = getRecruitingDb()): Promise<RecruitingCycle[]> {
  const { data, error } = await db.from('recruiting_cycles').select(CYCLE_COLUMNS).order('opens_at', { ascending: false })
  if (error) fail(error, 'listCycles')
  const now = new Date()
  return ((data ?? []) as RecruitingCycleRow[]).map((row) => withPhase(row, now))
}

export async function getCycle(id: string, db: RecruitingDbClient = getRecruitingDb()): Promise<RecruitingCycle | null> {
  const { data, error } = await db.from('recruiting_cycles').select(CYCLE_COLUMNS).eq('id', id).maybeSingle()
  if (error) fail(error, 'getCycle')
  return data ? withPhase(data as RecruitingCycleRow) : null
}

/** Pure selection rule: the requested cycle if it exists, else the open one, else the latest. */
export function pickSelectedCycle(cycles: RecruitingCycle[], requested: string | null | undefined): RecruitingCycle | null {
  if (requested) {
    const match = cycles.find((cycle) => cycle.id === requested)
    if (match) return match
  }
  return cycles.find((cycle) => cycle.phase === 'open') ?? [...cycles].sort((a, b) => Date.parse(b.opens_at) - Date.parse(a.opens_at))[0] ?? null
}

/** Resolves the `?cycle=` search param for the semester selector. */
export async function resolveSelectedCycle(
  searchParamValue: string | string[] | null | undefined,
  db: RecruitingDbClient = getRecruitingDb(),
): Promise<{ cycle: RecruitingCycle | null; cycles: RecruitingCycle[] }> {
  const cycles = await listCycles(db)
  const requested = Array.isArray(searchParamValue) ? searchParamValue[0] : searchParamValue
  return { cycle: pickSelectedCycle(cycles, requested), cycles }
}

export const createCycle = (args: {
  actorMemberId: number; id: string; name: string; opensAt: string; closesAt: string; screeningDueAt: string; automationEnabled?: boolean
}) => rpc<RecruitingCycleResult>('recruiting_create_cycle', {
  p_actor_member_id: args.actorMemberId, p_id: args.id, p_name: args.name, p_opens_at: args.opensAt,
  p_closes_at: args.closesAt, p_screening_due_at: args.screeningDueAt, p_automation_enabled: args.automationEnabled ?? true,
})

export const updateCycleDates = (args: {
  actorMemberId: number; id: string; opensAt: string; closesAt: string; screeningDueAt: string; name?: string | null; automationEnabled?: boolean | null
}) => rpc<RecruitingCycleResult>('recruiting_update_cycle_dates', {
  p_actor_member_id: args.actorMemberId, p_id: args.id, p_opens_at: args.opensAt, p_closes_at: args.closesAt,
  p_screening_due_at: args.screeningDueAt, p_name: args.name ?? null, p_automation_enabled: args.automationEnabled ?? null,
})

// ---------------------------------------------------------------------------------------------
// Members and capabilities
// ---------------------------------------------------------------------------------------------

export const memberCan = (memberId: number, capability: RecruitingCapability) =>
  rpc<boolean>('recruiting_member_can', { p_member_id: memberId, p_capability: capability })

export const setBookingUrl = (actorMemberId: number, url: string | null) =>
  rpc<RecruitingBookingUrlResult>('recruiting_set_booking_url', { p_actor_member_id: actorMemberId, p_url: url })

// ---------------------------------------------------------------------------------------------
// Applications and pipeline
// ---------------------------------------------------------------------------------------------

export const transitionApplication = (args: {
  actorMemberId: number; applicationId: string; action: RecruitingAction; payload?: Record<string, unknown>; expectedUpdatedAt: string | null
}) => rpc<RecruitingTransitionResult>('recruiting_transition', {
  p_actor_member_id: args.actorMemberId, p_application_id: args.applicationId, p_action: args.action,
  p_payload: args.payload ?? {}, p_expected_updated_at: args.expectedUpdatedAt,
})

export const addManualApplication = (args: {
  actorMemberId: number
  cycleId: string
  answers: RecruitingAnswers
  cvPath?: string | null
  isTest?: boolean
}) =>
  rpc<RecruitingManualApplicationResult>('recruiting_add_manual_application', {
    p_actor_member_id: args.actorMemberId,
    p_cycle_id: args.cycleId,
    p_payload: args.answers,
    p_cv_path: args.cvPath ?? null,
    ...(args.isTest === true ? { p_is_test: true } : {}),
  })

export const submitReview = (args: {
  actorMemberId: number; applicationId: string; state: RecruitingReviewState; scores?: Record<string, number>;
  recommendation?: RecruitingRecommendation | null; comment?: string | null
}) => rpc<RecruitingReviewResult>('recruiting_submit_review', {
  p_actor_member_id: args.actorMemberId, p_application_id: args.applicationId, p_state: args.state,
  p_scores: args.scores ?? {}, p_recommendation: args.recommendation ?? null, p_comment: args.comment ?? null,
})

export const togglePotential = (actorMemberId: number, applicationId: string) =>
  rpc<RecruitingTogglePotentialResult>('recruiting_toggle_potential', { p_actor_member_id: actorMemberId, p_application_id: applicationId })

export const addNote = (actorMemberId: number, applicationId: string, body: string) =>
  rpc<RecruitingNoteResult>('recruiting_add_note', { p_actor_member_id: actorMemberId, p_application_id: applicationId, p_body: body })

export const updateTemplate = (args: { actorMemberId: number; key: string; subject: string; bodyMd: string }) =>
  rpc<RecruitingTemplateUpdateResult>('recruiting_update_template', {
    p_actor_member_id: args.actorMemberId, p_key: args.key, p_subject: args.subject, p_body_md: args.bodyMd,
  })

// ---------------------------------------------------------------------------------------------
// Form editor (E11)
// ---------------------------------------------------------------------------------------------

/** Publishes an edited form as a new version for a semester without applications. Board Members. */
export const publishFormVersion = (args: { actorMemberId: number; cycleId: string; baseVersion: number; definition: RecruitingFormDefinition }) =>
  rpc<RecruitingFormPublishResult>('recruiting_publish_form_version', {
    p_actor_member_id: args.actorMemberId, p_cycle_id: args.cycleId, p_base_version: args.baseVersion, p_definition: args.definition,
  })

/** Number of applications in a semester (the form is frozen once there is one). */
export async function countCycleApplications(cycleId: string, db: RecruitingDbClient = getRecruitingDb()): Promise<number> {
  const { count, error } = await db.from('recruiting_applications').select('id', { count: 'exact', head: true }).eq('cycle_id', cycleId)
  if (error) fail(error, 'countCycleApplications')
  return count ?? 0
}

// ---------------------------------------------------------------------------------------------
// Outbox (E4)
// ---------------------------------------------------------------------------------------------

export const claimMessages = (limit = 10, messageId: string | null = null) =>
  rpc<RecruitingMessageRow[]>('recruiting_claim_messages', { p_limit: limit, p_message_id: messageId }).then((rows) => rows ?? [])

export const markMessageSent = (args: {
  id: string; gmailMessageId: string; gmailThreadId: string; subject: string; html: string; text: string; fromEmail?: string | null
}) => rpc<RecruitingMarkSentResult>('recruiting_mark_message_sent', {
  p_id: args.id, p_gmail_message_id: args.gmailMessageId, p_gmail_thread_id: args.gmailThreadId,
  p_subject: args.subject, p_html: args.html, p_text: args.text, p_from_email: args.fromEmail ?? null,
})

export const markMessageFailed = (id: string, error: string) =>
  rpc<RecruitingMarkFailedResult>('recruiting_mark_message_failed', { p_id: id, p_error: error })

// ---------------------------------------------------------------------------------------------
// Website RPCs (normally called by the website with the anon key; here for tests and tooling)
// ---------------------------------------------------------------------------------------------

export const submitApplication = (args: { answers: RecruitingAnswers; cvPath: string; clientFingerprint: string; idempotencyKey?: string | null }, db?: RecruitingDbClient) =>
  rpc<RecruitingSubmitResult>('recruiting_submit_application', {
    p_payload: args.answers, p_cv_path: args.cvPath, p_client_fingerprint: args.clientFingerprint, p_idempotency_key: args.idempotencyKey ?? null,
  }, db)

export const withdrawPreview = (token: string, db?: RecruitingDbClient) =>
  rpc<RecruitingWithdrawPreviewResult>('recruiting_withdraw_preview', { p_token: token }, db)

export const withdrawApplication = (token: string, db?: RecruitingDbClient) =>
  rpc<RecruitingWithdrawResult>('recruiting_withdraw_application', { p_token: token }, db)
