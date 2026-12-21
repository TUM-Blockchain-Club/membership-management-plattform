import type { DashboardMember, EditableMember } from '@/app/components/dashboard/types'

type MemberEditSubject = Pick<DashboardMember, 'id'>

export const canEditDashboardMember = ({
  actor,
  target,
  hasSpecialAccess,
  isBoardMember,
}: {
  actor: MemberEditSubject | null
  target: MemberEditSubject | null
  hasSpecialAccess: boolean
  isBoardMember: boolean
}) => Boolean(actor && target && (hasSpecialAccess || isBoardMember || actor.id === target.id))

// Organisation fields are admin-managed: board members and the member themself
// cannot change them. supabase/members_board_access.sql enforces the same rule.
export const ADMIN_FIELDS = ['Role', 'Status', 'Department', 'Semester Joined'] as const

export const canEditProfileField = ({
  fieldKey,
  isOwnProfile,
  hasSpecialAccess,
  targetHasSpecialAccess,
}: {
  fieldKey: string
  isOwnProfile: boolean
  hasSpecialAccess: boolean
  targetHasSpecialAccess: boolean
}) => {
  if (fieldKey === 'TBC Email') {
    return hasSpecialAccess && !isOwnProfile && !targetHasSpecialAccess
  }

  if (ADMIN_FIELDS.includes(fieldKey as (typeof ADMIN_FIELDS)[number])) {
    return hasSpecialAccess
  }

  return true
}

export const EDITABLE_MEMBER_FIELDS = [
  'Name',
  'Degree',
  'Uni',
  'Department',
  'Role',
  'Status',
  'Semester Joined',
  'TBC Email',
  'University Email',
  'Private Email',
  'Phone',
  'Linkedin',
  'GitHub',
  'Telegram',
  'Discord',
  'Instagram',
  'Twitter',
  'Size Merch',
] as const

export const makeEmptyMember = (): EditableMember => ({
  Name: null,
  Degree: null,
  Uni: null,
  Department: null,
  Role: null,
  Status: null,
  'Semester Joined': null,
  'TBC Email': null,
  'University Email': null,
  'Private Email': null,
  Phone: null,
  Linkedin: null,
  GitHub: null,
  Telegram: null,
  Discord: null,
  Instagram: null,
  Twitter: null,
  'Size Merch': null,
  Picture: null,
})

export const getEditableMemberPayload = (member: EditableMember): EditableMember =>
  EDITABLE_MEMBER_FIELDS.reduce<EditableMember>((payload, field) => {
    if (Object.prototype.hasOwnProperty.call(member, field)) {
      payload[field] = member[field]
    }

    return payload
  }, {})

export const toDisplayString = (value: unknown, fallback = 'Not specified') => {
  if (typeof value === 'string') {
    const trimmed = value.trim()
    return trimmed || fallback
  }
  if (value === null || value === undefined) return fallback
  if (typeof value === 'number') return String(value)
  return fallback
}

export const getPictureUrl = (picture: unknown) => {
  if (!picture) return null

  if (typeof picture === 'string') {
    if (picture.startsWith('\\x')) {
      const hexString = picture.substring(2)
      let url = ''
      for (let i = 0; i < hexString.length; i += 2) {
        url += String.fromCharCode(parseInt(hexString.substring(i, i + 2), 16))
      }
      return url
    }
    return picture
  }

  if (typeof picture === 'object' && picture !== null && 'data' in picture) {
    const dataValue = (picture as { data?: unknown }).data
    if (!Array.isArray(dataValue)) {
      return null
    }

    try {
      return String.fromCharCode(...dataValue)
    } catch {
      return null
    }
  }

  return null
}

export const isDashboardMemberAdmin = (member: DashboardMember | null) => {
  if (!member) return false

  const memberRecord = member as unknown as Record<string, unknown>
  return Boolean(memberRecord.is_Admin) || member.Role === 'Board Member'
}
