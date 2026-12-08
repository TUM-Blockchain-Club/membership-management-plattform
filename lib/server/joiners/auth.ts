import 'server-only'
import {
  canManageAccessProvisioning,
  type PolicyMember,
} from '@/lib/server/access-provisioning'
import { getRequestMember } from '@/lib/server/requestMember'
import {
  FAKE_DEV_LEADER_MEMBER,
  isJoinerFakeModeEnabled,
} from './services'

export class JoinerFunnelError extends Error {
  constructor(
    message: string,
    public readonly status: number,
  ) {
    super(message)
    this.name = 'JoinerFunnelError'
  }
}

export interface JoinerManagerContext {
  client: Awaited<ReturnType<typeof getRequestMember>>['supabase']
  actorMember: PolicyMember | null
  isDevBypass: boolean
}

/**
 * Active Head of IT, President, or Vice President only.
 * Must be called BEFORE CSV parsing and BEFORE opening the vault.
 */
export async function requireJoinerManager(): Promise<JoinerManagerContext> {
  const { user, member, supabase, dataClient, isDevBypass } =
    await getRequestMember()
  const denied = () =>
    new JoinerFunnelError(
      'Only the Head of IT, President and Vice President can manage new joiners.',
      403,
    )

  if (isDevBypass) {
    // In local dev bypass + fake mode with no live DB configured, synthesize the fake leader.
    if (!member && isJoinerFakeModeEnabled()) {
      return {
        client: dataClient,
        actorMember: FAKE_DEV_LEADER_MEMBER,
        isDevBypass: true,
      }
    }
    if (!canManageAccessProvisioning(member)) throw denied()
    return { client: dataClient, actorMember: member, isDevBypass: true }
  }

  if (!user) {
    throw new JoinerFunnelError('Sign in to manage new joiners.', 401)
  }

  const { data, error } = await supabase.rpc('can_manage_access_provisioning')
  if (error) {
    throw new JoinerFunnelError('Could not verify your access.', 503)
  }
  if (data !== true) throw denied()

  return { client: supabase, actorMember: member, isDevBypass: false }
}
