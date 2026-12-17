import 'server-only'
import { createHash, timingSafeEqual } from 'node:crypto'
import { PLATFORMS } from '@/lib/accessOverview'
import {
  createAccessReconciler,
  type ReconcileOptions,
  type ReconcileResult,
} from '@/lib/server/access-provisioning/lifecycle'
import { createSupabaseMemberEventStore, type MemberEventClient } from '@/lib/server/access-provisioning/lifecycleStore'
import { ProvisioningRunError } from '@/lib/server/access-provisioning/orchestrator'
import type { OverviewMember } from '@/lib/server/access-provisioning/overview'
import { AccessOverviewError, OVERVIEW_MEMBER_COLUMNS, invalidateAccessChecks } from '@/lib/server/accessOverview'
import { createRunOrchestrator, requireManager } from '@/lib/server/accessProvisioningRuns'
import { getSupabaseAdminClient } from '@/lib/server/supabaseAdmin'

// Lifecycle automation (Step 5). Two ways in: a Platform Access manager, or Vercel
// Cron with `Authorization: Bearer ${CRON_SECRET}`. Both write the run log and the
// queue with the service role, only after their check.

/** Every platform a lifecycle run plans. Manual ones plan from the member's change. */
const LIFECYCLE_PLATFORM_IDS: readonly string[] = PLATFORMS.map((platform) => platform.id)

type DataClient = Parameters<typeof createRunOrchestrator>[0]

function requireAdminClient() {
  const admin = getSupabaseAdminClient()
  if (!admin) throw new AccessOverviewError('The server is missing its database key.', 503)
  return admin as unknown as DataClient
}

function reconcilerFor(readClient: DataClient, storeClient: DataClient) {
  return createAccessReconciler({
    orchestrator: createRunOrchestrator(readClient, storeClient),
    events: createSupabaseMemberEventStore(storeClient as unknown as MemberEventClient),
    loadMembers: async () => {
      const { data, error } = await readClient.from('members_main').select(OVERVIEW_MEMBER_COLUMNS)
      if (error) throw new Error('Could not load members.')
      return (data ?? []) as unknown as OverviewMember[]
    },
    platformIds: LIFECYCLE_PLATFORM_IDS,
    logger: { error: (message, meta) => console.error(message, meta) },
  })
}

function afterRun(result: ReconcileResult) {
  // The overview must compare against what the platforms look like now.
  if (result.execution) for (const platformId of result.run?.platform_ids ?? []) invalidateAccessChecks(platformId)
  return result
}

/**
 * THE entry point for server code that changes members, such as the joiner funnel:
 * plans every platform for these members, runs the safe changes, and takes their
 * queued lifecycle events with it. It checks no permission itself, so call it only
 * after your own; never expose it as a route.
 */
export async function reconcileMembers(memberIds: readonly number[], options: ReconcileOptions) {
  const admin = requireAdminClient()
  return afterRun(await reconcilerFor(admin, admin).reconcileMembers(memberIds, options))
}

/** Constant-time check of `Authorization: Bearer ${CRON_SECRET}`. False when no secret is set. */
export function hasCronSecret(request: Request, secret = process.env.CRON_SECRET) {
  const expected = secret?.trim()
  if (!expected) return false
  // Hashing first gives both sides the same length, which timingSafeEqual needs.
  const given = createHash('sha256')
    .update(request.headers.get('authorization') ?? '')
    .digest()
  const wanted = createHash('sha256').update(`Bearer ${expected}`).digest()
  return timingSafeEqual(given, wanted)
}

/** The lifecycle cron's guard: `Authorization: Bearer ${CRON_SECRET}`. */
export function requireLifecycleCron(request: Request) {
  if (!hasCronSecret(request)) throw new AccessOverviewError('Unauthorized.', 401)
}

/** Vercel Cron. A run it starts has started_by NULL and trigger `lifecycle`. */
export async function processLifecycleQueueFromCron(request: Request) {
  requireLifecycleCron(request)
  const admin = requireAdminClient()
  return afterRun(await reconcilerFor(admin, admin).processLifecycleQueue({ startedBy: null }))
}

/** "Process now" in the Changes tab. */
export async function processLifecycleQueueAsManager() {
  const { client, decider } = await requireManager({ write: true })
  const admin = requireAdminClient()
  return afterRun(await reconcilerFor(client, admin).processLifecycleQueue({ startedBy: decider.memberId }))
}

/** Pending lifecycle changes, read through the manager's own session (row-level security). */
export async function lifecycleQueueSummary() {
  const { client } = await requireManager({ write: false })
  return reconcilerFor(client, client).queueSummary()
}

/** "Approve all for this member": that member's waiting removals only. */
export async function approveMemberRevokesAsManager(id: string) {
  const memberId = Number(id)
  if (!/^[1-9][0-9]{0,15}$/.test(id) || !Number.isSafeInteger(memberId)) {
    throw new ProvisioningRunError('Not found.', 404, 'not_found')
  }
  const { client, decider } = await requireManager({ write: true })
  const result = await createRunOrchestrator(client, requireAdminClient()).approveMemberRevokes(memberId, decider)
  return { approved: result.approved.length, refused: result.refused }
}
