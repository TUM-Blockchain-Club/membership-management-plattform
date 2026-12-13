import type {
  DashboardEvent,
  DashboardMember,
  DashboardMessage,
} from '@/app/components/dashboard/types'

export type DashboardInitialData = {
  allMembers: DashboardMember[]
  canManageNftRequests: boolean
  canManageCoffeeChats?: boolean
  canManageGrants?: boolean
  canManageNewsletter?: boolean
  canManageYearbook?: boolean
  /** Real recruiting `access` capability (Board Member or `recruiting` scope); the UI also applies Normal Member View. */
  canManageRecruiting?: boolean
  /** The member's interview booking link (`members_main.booking_url`), for the recruiting gate. */
  recruitingBookingUrl?: string | null
  events: DashboardEvent[]
  hasSpecialAccess: boolean
  member: DashboardMember | null
  message: DashboardMessage | null
  viewedMemberHasSpecialAccess: boolean
}
