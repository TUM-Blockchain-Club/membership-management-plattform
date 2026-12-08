import 'server-only'
import type { AccessOverviewResult, CheckedPlatformId } from '@/lib/accessOverview'
import {
  canManageAccessProvisioning,
  createSupabaseVaultSecretProvider,
  defaultAdapterRegistry,
  getAccessVaultAdminClient,
  loadAccessProvisioningState,
  type SupabaseRulesClient,
} from '@/lib/server/access-provisioning'
import { checkPlatformAccess, type OverviewMember } from '@/lib/server/access-provisioning/overview'
import { getRequestMember } from '@/lib/server/requestMember'

const OVERVIEW_MEMBER_COLUMNS = 'id, Name, Status, Role, Department, "TBC Email", "University Email", GitHub'

export class AccessOverviewError extends Error {
  constructor(message: string, public status: number) { super(message) }
}

/** Active Head of IT, President or Vice President only. Call before any vault access. */
export async function requireAccessOverviewManager() {
  const { user, member, supabase, dataClient, isDevBypass } = await getRequestMember()
  const denied = () => new AccessOverviewError('Only the Head of IT, President and Vice President can open this page.', 403)

  // The local bypass has no session for the database check, so it uses the same rule in code.
  if (isDevBypass) {
    if (!canManageAccessProvisioning(member)) throw denied()
    return dataClient
  }
  if (!user) throw new AccessOverviewError('Sign in to view platform access.', 401)
  const { data, error } = await supabase.rpc('can_manage_access_provisioning')
  if (error) throw new AccessOverviewError('Could not verify your access.', 503)
  if (data !== true) throw denied()
  return supabase
}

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
    // Cached for this request only. Credentials come from the vault, never from local variables.
    secrets: createSupabaseVaultSecretProvider({ rpcClient: vault, allowEnvFallback: false, cacheTtlMs: 60_000 }),
    members: (members.data ?? []) as unknown as OverviewMember[],
    state,
    onError: (details) => console.error('Access overview check failed', details),
  })
}
