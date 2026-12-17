import 'server-only'
import {
  PLATFORMS,
  type AccessConnections,
  type AccessOverviewResult,
  type CheckedPlatformId,
} from '@/lib/accessOverview'
import {
  createInMemorySecretProvider,
  createSupabaseVaultSecretProvider,
  defaultAdapterRegistry,
  getAccessVaultAdminClient,
  type SupabaseRpcClient,
  type SupabaseRulesClient,
} from '@/lib/server/access-provisioning'
import {
  checkPlatformAccess,
  checkPlatformConnection,
  type OverviewMember,
  type PlatformCheckErrorDetails,
} from '@/lib/server/access-provisioning/overview'
import { loadDesiredAccessState, platformsAffectedByRules } from '@/lib/server/access-provisioning/desired'
import { getRequestMember } from '@/lib/server/requestMember'

export const OVERVIEW_MEMBER_COLUMNS = 'id, Name, Status, Role, Department, "TBC Email", "University Email", GitHub'

export class AccessOverviewError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message)
  }
}

/**
 * Whoever the Access Management rules allow (by default the President, Vice President and
 * Head of IT). Call before any vault access.
 * `signedIn` is false for the local bypass, which has no session for RPCs that need `auth.uid()`.
 */
export async function requireAccessOverviewSession() {
  const { user, member, supabase, dataClient, isDevBypass } = await getRequestMember()
  const denied = () => new AccessOverviewError('Only people with Access Management access can open this page.', 403)

  // The local bypass has no session, so it asks the same database rule for its member.
  if (isDevBypass) {
    if (!member || !(await memberHasAccessManagement(dataClient, member.id))) throw denied()
    return { client: dataClient, signedIn: false }
  }
  if (!user) throw new AccessOverviewError('Sign in to view platform access.', 401)
  const { data, error } = await supabase.rpc('can_manage_access_provisioning')
  if (error) throw new AccessOverviewError('Could not verify your access.', 503)
  if (data !== true) throw denied()
  return { client: supabase, signedIn: true }
}

/**
 * public.access_management_allows(): the Access Management rules for one member. Only the
 * service role can call it, so this is for the local bypass, whose data client is the admin client.
 */
async function memberHasAccessManagement(client: SupabaseRpcClient, memberId: number) {
  const { data, error } = await client.rpc('access_management_allows', { p_member_id: memberId })
  if (error) throw new AccessOverviewError('Could not verify your access.', 503)
  return data === true
}

/** Whoever the Access Management rules allow. Call before any vault access. */
export async function requireAccessOverviewManager() {
  return (await requireAccessOverviewSession()).client
}

// Cached for one request only. Credentials come from the vault, never from local variables.
export const createVaultSecrets = (vault: SupabaseRpcClient) =>
  createSupabaseVaultSecretProvider({ rpcClient: vault, allowEnvFallback: false, cacheTtlMs: 60_000 })

const logCheckError = (details: PlatformCheckErrorDetails) => console.error('Access overview check failed', details)

/**
 * Platform checks call GitHub, Google and the other platforms, so a result is reused
 * for a short time: opening the page again does not scan them again. Refresh bypasses
 * it. The permission check still runs on every request, before the cache is read.
 * The cache lives in this server instance only; every manager sees the same data.
 */
export const ACCESS_CHECK_CACHE_MS = 2 * 60_000

const checkCache = new Map<string, { expiresAt: number; result: Promise<unknown> }>()

async function cachedCheck<T>(
  key: string,
  refresh: boolean,
  run: () => Promise<T>,
  keep: (value: T) => boolean,
): Promise<T> {
  const hit = checkCache.get(key)
  if (!refresh && hit && hit.expiresAt > Date.now()) return hit.result as Promise<T>

  // Shared while in flight, so two tabs opening at once start one scan.
  const result = run()
  checkCache.set(key, { expiresAt: Date.now() + ACCESS_CHECK_CACHE_MS, result })
  const forget = () => {
    if (checkCache.get(key)?.result === result) checkCache.delete(key)
  }
  try {
    const value = await result
    if (!keep(value)) forget()
    return value
  } catch (error) {
    forget()
    throw error
  }
}

/** After a rule changes, the next check of that platform, and of any platform it decides for, must compare against it. */
export function invalidateAccessChecks(platform?: string) {
  if (!platform) return checkCache.clear()
  for (const id of platformsAffectedByRules(platform)) checkCache.delete(`platform:${id}`)
}

type LoadOptions = { refresh?: boolean }

export async function loadPlatformAccess(
  platform: CheckedPlatformId,
  { refresh = false }: LoadOptions = {},
): Promise<AccessOverviewResult> {
  const client = await requireAccessOverviewManager()
  const vault = getAccessVaultAdminClient()
  if (!vault) return { status: 'not_connected' }

  // Only a completed comparison is kept; a failure or missing credentials are checked again.
  return cachedCheck(
    `platform:${platform}`,
    refresh,
    async () => {
      const [members, state] = await Promise.all([
        client.from('members_main').select(OVERVIEW_MEMBER_COLUMNS),
        loadDesiredAccessState(client as unknown as SupabaseRulesClient, platform),
      ])
      if (members.error) throw new Error('Could not load members.')

      return checkPlatformAccess({
        adapter: defaultAdapterRegistry.require(platform),
        secrets: createVaultSecrets(vault),
        members: (members.data ?? []) as unknown as OverviewMember[],
        state,
        onError: logCheckError,
      })
    },
    (result) => result.status === 'checked',
  )
}

export async function loadAccessConnections({ refresh = false }: LoadOptions = {}): Promise<AccessConnections> {
  await requireAccessOverviewManager()
  const vault = getAccessVaultAdminClient()
  const secrets = vault ? createVaultSecrets(vault) : createInMemorySecretProvider()

  // Kept only when every platform answered, so a failed connection is retried on the next open.
  return cachedCheck(
    'connections',
    refresh,
    async () => {
      const statuses = await Promise.all(
        PLATFORMS.map(async ({ id }) => [
          id,
          await checkPlatformConnection({
            adapter: defaultAdapterRegistry.require(id),
            secrets,
            onError: logCheckError,
          }),
        ]),
      )
      return {
        checkedAt: new Date().toISOString(),
        statuses: Object.fromEntries(statuses) as AccessConnections['statuses'],
      }
    },
    (result) => !Object.values(result.statuses).includes('failed'),
  )
}
