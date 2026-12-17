import 'server-only'
import { cache } from 'react'
import type { DashboardInitialData } from './initialDataTypes'
import { getRequestMember } from '@/lib/server/requestMember'
import { hasLocalDevBypassSpecialAccess } from '@/lib/devBypass'
import { canManageNftRequests } from '@/lib/memberPermissions'
import { coffeeChatsDemoEnabled, demoDashboardMember } from '@/lib/coffeeChats'

export const loadDashboardInitialData = cache(async (): Promise<DashboardInitialData> => {
  if (coffeeChatsDemoEnabled)
    return {
      allMembers: [],
      events: [],
      member: demoDashboardMember,
      message: null,
      canManageCoffeeChats: true,
      canManageNewsletter: true,
      canManageNftRequests: false,
      canManageYearbook: false,
      hasSpecialAccess: true,
      viewedMemberHasSpecialAccess: true,
    }
  const { member, user, supabase, dataClient, isDevBypass, error } = await getRequestMember()
  if (!member)
    return {
      allMembers: [],
      events: [],
      member: null,
      canManageNftRequests: false,
      hasSpecialAccess: false,
      viewedMemberHasSpecialAccess: false,
      message: {
        type: 'error',
        text: error
          ? 'Could not load your member profile. Please try again.'
          : 'Sign in with your member account to view the dashboard.',
      },
    }
  const email = user?.email ?? member['TBC Email'] ?? ''
  const [special, coffee, newsletter, yearbook, accessManagement] = await Promise.all([
    supabase.rpc('has_special_access'),
    supabase.rpc('check_email_can_manage_coffee_chats', { check_email: email }),
    supabase.rpc('check_email_can_manage_newsletter', { check_email: email }),
    supabase.rpc('check_email_can_manage_yearbook', { check_email: email }),
    // Same database rule as the page itself. The local bypass has no session, so it asks for its member.
    isDevBypass
      ? dataClient.rpc('access_management_allows', { p_member_id: member.id })
      : supabase.rpc('can_manage_access_provisioning'),
  ])
  const hasSpecialAccess = special.data === true || (isDevBypass && hasLocalDevBypassSpecialAccess())
  return {
    allMembers: [],
    events: [],
    member,
    message: null,
    hasSpecialAccess,
    viewedMemberHasSpecialAccess: hasSpecialAccess,
    canManageCoffeeChats: coffee.data === true || (isDevBypass && hasLocalDevBypassSpecialAccess()),
    canManageNewsletter: newsletter.data === true,
    canViewAccessOverview: accessManagement.data === true,
    canManageYearbook: yearbook.data === true,
    canManageNftRequests: canManageNftRequests(member),
  }
})
