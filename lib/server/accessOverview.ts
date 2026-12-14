import 'server-only'
import { PLATFORMS, type AccessConnections, type AccessOverviewResult, type CheckedPlatformId } from '@/lib/accessOverview'
import {
  canManageAccessProvisioning,
  createInMemorySecretProvider,
  createSupabaseVaultSecretProvider,
  defaultAdapterRegistry,
  getAccessVaultAdminClient,
  loadAccessProvisioningState,
  type SupabaseRpcClient,
  type SupabaseRulesClient,
} from '@/lib/server/access-provisioning'
import {
  checkPlatformAccess,
  checkPlatformConnection,
  type OverviewMember,
  type PlatformCheckErrorDetails,
} from '@/lib/server/access-provisioning/overview'
import { getRequestMember } from '@/lib/server/requestMember'

const OVERVIEW_MEMBER_COLUMNS = 'id, Name, Status, Role, Department, "TBC Email", "University Email", GitHub'

export class AccessOverviewError extends Error {
  constructor(message: string, public status: number) { super(message) }
}

/**
 * Active Head of IT, President or Vice President only. Call before any vault access.
 * `signedIn` is false for the local bypass, which has no session for RPCs that need `auth.uid()`.
 */
export async function requireAccessOverviewSession() {
  const { user, member, supabase, dataClient, isDevBypass } = await getRequestMember()
  const denied = () => new AccessOverviewError('Only the Head of IT, President and Vice President can open this page.', 403)

  // The local bypass has no session for the database check, so it uses the same rule in code.
  if (isDevBypass) {
    if (!canManageAccessProvisioning(member)) throw denied()
    return { client: dataClient, signedIn: false }
  }
  if (!user) throw new AccessOverviewError('Sign in to view platform access.', 401)
  const { data, error } = await supabase.rpc('can_manage_access_provisioning')
  if (error) throw new AccessOverviewError('Could not verify your access.', 503)
  if (data !== true) throw denied()
  return { client: supabase, signedIn: true }
}

/** Active Head of IT, President or Vice President only. Call before any vault access. */
export async function requireAccessOverviewManager() {
  return (await requireAccessOverviewSession()).client
}

// Cached for one request only. Credentials come from the vault, never from local variables.
const createVaultSecrets = (vault: SupabaseRpcClient) =>
  createSupabaseVaultSecretProvider({ rpcClient: vault, allowEnvFallback: false, cacheTtlMs: 60_000 })

const logCheckError = (details: PlatformCheckErrorDetails) => console.error('Access overview check failed', details)

export async function loadPlatformAccess(platform: CheckedPlatformId): Promise<AccessOverviewResult> {
  const client = await requireAccessOverviewManager()
  const vault = getAccessVaultAdminClient()
  if (!vault) return { status: 'not_connected' }

  const [members, state] = await Promise.all([
    client.from('members_main').select(OVERVIEW_MEMBER_COLUMNS),
    loadAccessProvisioningState(client as unknown as SupabaseRulesClient, platform),
  ])
  if (members.error) throw new Error('Could not load members.')

  return checkPlatformAccess({
    adapter: defaultAdapterRegistry.require(platform),
    secrets: createVaultSecrets(vault),
    members: (members.data ?? []) as unknown as OverviewMember[],
    state,
    onError: logCheckError,
  })
}

export async function loadAccessConnections(): Promise<AccessConnections> {
  await requireAccessOverviewManager()
  const vault = getAccessVaultAdminClient()
  const secrets = vault ? createVaultSecrets(vault) : createInMemorySecretProvider()

  const statuses = await Promise.all(PLATFORMS.map(async ({ id }) => [
    id,
    await checkPlatformConnection({ adapter: defaultAdapterRegistry.require(id), secrets, onError: logCheckError }),
  ]))
  return { checkedAt: new Date().toISOString(), statuses: Object.fromEntries(statuses) }
}
