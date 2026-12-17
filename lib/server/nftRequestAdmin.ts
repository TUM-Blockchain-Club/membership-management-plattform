import 'server-only'

import { getLocalDevBypassMemberId, isLocalDevBypassEnabled } from '@/lib/devBypass'
import { canManageNftRequests, isActiveItBoardMember } from '@/lib/memberPermissions'
import { getSupabaseAdminClient } from '@/lib/server/supabaseAdmin'
import type { createSupabaseServerClient } from '@/lib/supabase/server'

type SupabaseServerClient = Awaited<ReturnType<typeof createSupabaseServerClient>>

export class NftRequestAdminError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message)
    this.name = 'NftRequestAdminError'
  }
}

export async function requireNftRequestAdmin(supabase: SupabaseServerClient, request?: Request) {
  const {
    data: { user },
  } = await supabase.auth.getUser()
  const dataClient = getSupabaseAdminClient() ?? supabase
  const localBypass = !user && request && isLocalDevBypassEnabled(new URL(request.url).hostname)
  if (!user?.email && !localBypass) throw new NftRequestAdminError('Not authenticated.', 401)

  const members = dataClient.from('members_main').select('id, Role, Status, Department')
  const lookup = localBypass
    ? members.eq('id', getLocalDevBypassMemberId())
    : members.ilike('TBC Email', user!.email!.replace(/[\\%_]/g, '\\$&'))
  const { data: member, error } = await lookup.maybeSingle()
  if (error) throw new NftRequestAdminError('Could not verify NFT approval access.', 500)
  if (!canManageNftRequests(member))
    throw new NftRequestAdminError(
      'NFT approvals require an active President, Vice President, or IT & Development board member.',
      403,
    )
  return { user, member, isItBoardMember: isActiveItBoardMember(member) }
}
