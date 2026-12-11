import 'server-only'
import { canManageBoardTools } from '@/lib/member-permissions'
import { getRequestMember } from '@/lib/server/requestMember'

export class PictureWallAccessError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message)
    this.name = 'PictureWallAccessError'
  }
}

/** The signed-in member may process their own picture; board tools may process anyone's. */
export async function requirePictureWallAccess(memberId: number) {
  const { member, supabase } = await getRequestMember()
  if (!member) throw new PictureWallAccessError('Sign in with your member account.', 401)
  if (member.id === memberId) return member
  const { data: hasSpecialAccess } = await supabase.rpc('has_special_access')
  if (!canManageBoardTools(member, hasSpecialAccess === true)) {
    throw new PictureWallAccessError('You can only update your own picture.', 403)
  }
  return member
}
