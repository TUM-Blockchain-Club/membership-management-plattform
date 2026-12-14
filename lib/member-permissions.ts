type MemberPermissions = {
  id: number
  Role?: string | null
  Status?: string | null
  Department?: string | null
}

export const canManageBoardTools = (
  member: MemberPermissions | null,
  hasSpecialAccess: boolean,
) => hasSpecialAccess || member?.Role?.trim() === 'Board Member'

const isActiveBoardMember = (member: MemberPermissions | null): member is MemberPermissions =>
  member?.Status?.trim() === 'Active' && member.Role?.trim() === 'Board Member'

export const isActiveItBoardMember = (member: MemberPermissions | null) =>
  isActiveBoardMember(member) && member.Department?.trim() === 'IT & Development'

export const canManageNftRequests = (member: MemberPermissions | null) =>
  isActiveItBoardMember(member) || (
    isActiveBoardMember(member) && ['President', 'Vice President'].includes(member.Department?.trim() ?? '')
  )
