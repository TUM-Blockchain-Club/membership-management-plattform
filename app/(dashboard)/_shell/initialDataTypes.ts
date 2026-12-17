import type {
  DashboardEvent,
  DashboardMember,
  DashboardMessage,
} from '@/components/dashboard/types'

export type DashboardInitialData = {
  allMembers: DashboardMember[]
  canManageNftRequests: boolean
  canViewAccessOverview?: boolean
  canManageCoffeeChats?: boolean
  canManageNewsletter?: boolean
  canManageYearbook?: boolean
  events: DashboardEvent[]
  hasSpecialAccess: boolean
  member: DashboardMember | null
  message: DashboardMessage | null
  viewedMemberHasSpecialAccess: boolean
}
