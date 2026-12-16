import 'server-only'
import { NextResponse } from 'next/server'
import { PLATFORMS } from '@/lib/accessOverview'
import { RUN_ID_PATTERN, type WriteBlock } from '@/lib/accessProvisioningRuns'
import {
  createInMemorySecretProvider,
  defaultAdapterRegistry,
  getAccessVaultAdminClient,
  type SupabaseRulesClient,
} from '@/lib/server/access-provisioning'
import { normalizeGitHubHandle } from '@/lib/server/access-provisioning/policy'
import { loadDesiredAccessState } from '@/lib/server/access-provisioning/desired'
import {
  ProvisioningRunError,
  createProvisioningOrchestrator,
  writeBlockFor,
  type Decider,
} from '@/lib/server/access-provisioning/orchestrator'
import type { OverviewMember } from '@/lib/server/access-provisioning/overview'
import {
  ACTION_STATUSES,
  RunStoreError,
  createSupabaseRunStore,
  type ActionRow,
  type ActionStatus,
  type RunStoreClient,
} from '@/lib/server/access-provisioning/runStore'
import {
  AccessOverviewError,
  OVERVIEW_MEMBER_COLUMNS,
  createVaultSecrets,
  invalidateAccessChecks,
  requireAccessOverviewSession,
} from '@/lib/server/accessOverview'
import { getRequestMember } from '@/lib/server/requestMember'
import { getSupabaseAdminClient } from '@/lib/server/supabaseAdmin'

// Platform Access permission only (can_manage_access_provisioning), never Admin Access.
// The permission is checked before the vault or the service-role client is touched.
// Reads go through the signed-in session, so row-level security applies too. Writes to
// the run log use the service role after the check, like the event-approval routes.

const PLATFORM_IDS = new Set<string>(PLATFORMS.map((platform) => platform.id))
const DEFAULT_ACTION_STATUSES: ActionStatus[] = ['pending_approval', 'open']

export async function requireManager({ write }: { write: boolean }) {
  const session = await requireAccessOverviewSession()
  if (write && !session.signedIn) {
    throw new AccessOverviewError('Planning and approving changes need a signed-in session.', 403)
  }
  const { member } = await getRequestMember()
  if (typeof member?.id !== 'number') throw new AccessOverviewError('Member profile required.', 403)
  const decider: Decider = {
    memberId: member.id,
    identifiers: [member['TBC Email'], member['University Email'], normalizeGitHubHandle(member.GitHub)],
  }
  return { ...session, decider }
}

type ReadClient = Awaited<ReturnType<typeof requireManager>>['client']

function orchestratorFor(client: ReadClient, { write }: { write: boolean }) {
  const storeClient = write ? getSupabaseAdminClient() : client
  if (!storeClient) throw new AccessOverviewError('The server is missing its database key.', 503)
  return createRunOrchestrator(client, storeClient)
}

/**
 * Reads members and rules with `readClient` and writes the run log with `storeClient`.
 * Callers check the permission first: the service-role client bypasses row-level security.
 */
export function createRunOrchestrator(readClient: ReadClient, storeClient: unknown) {
  const client = readClient
  const vault = getAccessVaultAdminClient()
  return createProvisioningOrchestrator({
    store: createSupabaseRunStore(storeClient as unknown as RunStoreClient),
    adapters: defaultAdapterRegistry,
    // Without the vault every platform is "not connected"; nothing falls back to local variables.
    secrets: vault ? createVaultSecrets(vault) : createInMemorySecretProvider(),
    loadMembers: async () => {
      const { data, error } = await client.from('members_main').select(OVERVIEW_MEMBER_COLUMNS)
      if (error) throw new Error('Could not load members.')
      return (data ?? []) as unknown as OverviewMember[]
    },
    loadState: (platformId) => loadDesiredAccessState(client as unknown as SupabaseRulesClient, platformId),
    // Adapter messages can contain API responses, so only the message and platform are logged.
    logger: {
      info: () => {},
      warn: (message, meta) => console.warn(message, { platform: meta?.adapterId }),
      error: (message, meta) => console.error(message, { platform: meta?.adapterId }),
    },
  })
}

function writeStatusFor(platformIds: readonly string[]): Record<string, WriteBlock | null> {
  return Object.fromEntries(platformIds.map((id) => [id, writeBlockFor(id, process.env)]))
}

function parseId(id: string) {
  if (!RUN_ID_PATTERN.test(id)) throw new ProvisioningRunError('Not found.', 404, 'not_found')
  return id.toLowerCase()
}

const asObject = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}

export async function planAccessRun(body: unknown) {
  const { client, decider } = await requireManager({ write: true })
  const input = asObject(body)
  const platformIds = input.platformIds
  if (!Array.isArray(platformIds) || platformIds.length === 0 || platformIds.length > PLATFORM_IDS.size
    || !platformIds.every((id) => typeof id === 'string' && PLATFORM_IDS.has(id))) {
    throw new ProvisioningRunError('Choose platforms from the list.', 400, 'invalid_platforms')
  }
  const memberIds = input.memberIds
  if (memberIds !== undefined && (!Array.isArray(memberIds) || memberIds.length > 500
    || !memberIds.every((id) => Number.isSafeInteger(id) && (id as number) > 0))) {
    throw new ProvisioningRunError('Invalid member list.', 400, 'invalid_members')
  }
  const result = await orchestratorFor(client, { write: true }).planRun({
    platformIds: platformIds as string[],
    memberIds: memberIds as number[] | undefined,
    trigger: 'manual',
    startedBy: decider.memberId,
  })
  return { ...result, writeStatus: writeStatusFor(platformIds as string[]) }
}

export async function listAccessRuns() {
  const { client } = await requireManager({ write: false })
  const orchestrator = orchestratorFor(client, { write: false })
  const runs = await orchestrator.listRuns(20)
  return {
    // A stuck run may be cancelled; its interrupted change must be checked by hand.
    runs: runs.map((run) => ({ ...run, stuck: orchestrator.isStuck(run) })),
    writeStatus: writeStatusFor([...PLATFORM_IDS]),
  }
}

export async function listAccessActions(statusParam: string | null, errorCodeParam: string | null = null) {
  const { client, decider } = await requireManager({ write: false })
  const statuses = statusParam ? statusParam.split(',').map((status) => status.trim()) : DEFAULT_ACTION_STATUSES
  if (statuses.length === 0 || !statuses.every((status) => (ACTION_STATUSES as readonly string[]).includes(status))) {
    throw new ProvisioningRunError('Unknown status.', 400, 'invalid_status')
  }
  if (errorCodeParam !== null && !/^[a-z0-9_]{1,64}$/.test(errorCodeParam)) {
    throw new ProvisioningRunError('Unknown error code.', 400, 'invalid_error_code')
  }
  const orchestrator = orchestratorFor(client, { write: false })
  const actions = await orchestrator.listActions(statuses as ActionStatus[], {
    ...(errorCodeParam ? { errorCode: errorCodeParam, newestFirst: true, limit: 50 } : {}),
  })
  return {
    actions: actions.map((action: ActionRow) => ({
      ...action,
      approvalBlocked: action.status === 'pending_approval' && orchestrator.isOwnPrivilegedChange(action, decider)
        ? 'self_approval' as const
        : null,
    })),
    writeStatus: writeStatusFor([...PLATFORM_IDS]),
  }
}

export async function executeAccessRun(id: string) {
  const runId = parseId(id)
  const { client, decider } = await requireManager({ write: true })
  const result = await orchestratorFor(client, { write: true }).executeRun(runId, { executedBy: decider.memberId })
  // The overview must compare against what the platforms look like now.
  for (const platformId of result.run?.platform_ids ?? []) invalidateAccessChecks(platformId)
  return result
}

export async function cancelAccessRun(id: string) {
  const runId = parseId(id)
  const { client, decider } = await requireManager({ write: true })
  return orchestratorFor(client, { write: true }).cancelRun(runId, { cancelledBy: decider.memberId })
}

export async function decideAccessAction(id: string, body: unknown) {
  const actionId = parseId(id)
  const decision = asObject(body).decision
  if (decision !== 'approve' && decision !== 'reject') {
    throw new ProvisioningRunError('Choose approve or reject.', 400, 'invalid_decision')
  }
  const { client, decider } = await requireManager({ write: true })
  const action = await orchestratorFor(client, { write: true }).decideAction(actionId, decision, decider)
  return { action }
}

const MAX_BATCH_DECISIONS = 500

export async function decideAccessActions(body: unknown) {
  const { client, decider } = await requireManager({ write: true })
  const input = asObject(body)
  const decision = input.decision
  if (decision !== 'approve' && decision !== 'reject') {
    throw new ProvisioningRunError('Choose approve or reject.', 400, 'invalid_decision')
  }
  const rawIds = input.actionIds
  if (
    !Array.isArray(rawIds)
    || rawIds.length === 0
    || rawIds.length > MAX_BATCH_DECISIONS
    || !rawIds.every((id) => typeof id === 'string' && RUN_ID_PATTERN.test(id))
  ) {
    throw new ProvisioningRunError('Choose changes from the list.', 400, 'invalid_action_ids')
  }
  const actionIds = [...new Set(rawIds.map((id) => id.toLowerCase()))]
  const result = await orchestratorFor(client, { write: true }).decideActions(actionIds, decision, decider)
  return { decidedIds: result.decided.map((action) => action.id), refused: result.refused }
}

export async function completeAccessAction(id: string) {
  const actionId = parseId(id)
  const { client, decider } = await requireManager({ write: true })
  const action = await orchestratorFor(client, { write: true }).completeManualAction(actionId, { memberId: decider.memberId })
  return { action }
}

export function describeAccessRunError(error: unknown, action: string) {
  if (error instanceof AccessOverviewError) return { status: error.status, body: { error: error.message } }
  if (error instanceof ProvisioningRunError) {
    return { status: error.status, body: { error: error.message, code: error.code } }
  }
  console.error('Access run request failed', {
    action,
    error: error instanceof RunStoreError ? `${error.code}:${error.table}` : error instanceof Error ? error.name : 'Unknown',
  })
  return { status: 500, body: { error: 'The request failed. Reload the Changes tab to see what was recorded before trying again.' } }
}

const NO_STORE = { 'Cache-Control': 'private, no-store' }

/** Every run route answers through here: no caching, and errors without internals. */
export async function respondWithRun(action: string, work: () => Promise<unknown>, status = 200) {
  try {
    return NextResponse.json(await work(), { status, headers: NO_STORE })
  } catch (error) {
    const { status: errorStatus, body } = describeAccessRunError(error, action)
    return NextResponse.json(body, { status: errorStatus, headers: NO_STORE })
  }
}

export const readJsonBody = (request: Request): Promise<unknown> => request.json().catch(() => undefined)
