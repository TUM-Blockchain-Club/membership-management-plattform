import 'server-only'
import { cache } from 'react'
import type { DashboardInitialData } from './initialDataTypes'
import { getRequestMember } from '@/lib/server/requestMember'
import { hasLocalDevBypassSpecialAccess } from '@/lib/devBypass'
import { coffeeChatsDemoEnabled, demoDashboardMember } from '@/lib/coffee-chats'
import { getRecruitingAccess } from '@/lib/server/recruiting/access'

// Recruiting access and the booking link come from the service-role helper; a server without the
// recruiting schema (or service key) simply hides the workspace.
async function loadRecruitingFlags() {
  try {
    const access = await getRecruitingAccess()
    return { canManageRecruiting: access?.capabilities.access === true, recruitingBookingUrl: access?.bookingUrl ?? null }
  } catch {
    return { canManageRecruiting: false, recruitingBookingUrl: null }
  }
}

export const loadDashboardInitialData = cache(async (): Promise<DashboardInitialData> => {
  if (coffeeChatsDemoEnabled) return {
    allMembers: [], events: [], member: demoDashboardMember, message: null,
    canManageCoffeeChats: true, canManageNewsletter: true, canManageNftRequests: false, canManageYearbook: false,
    hasSpecialAccess: true, viewedMemberHasSpecialAccess: true,
  }
  const { member, user, supabase, dataClient, isDevBypass, error } = await getRequestMember()
  if (!member) return {
    allMembers: [], events: [], member: null, canManageNftRequests: false,
    hasSpecialAccess: false, viewedMemberHasSpecialAccess: false,
    message: { type: 'error', text: error ? 'Could not load your member profile. Please try again.' : 'Sign in with your member account to view the dashboard.' },
  }
  const email = user?.email ?? member['TBC Email'] ?? ''
  const [special, coffee, newsletter, nft, grants, yearbook, recruiting] = await Promise.all([
    supabase.rpc('has_special_access'),
    supabase.rpc('check_email_can_manage_coffee_chats', { check_email: email }),
    supabase.rpc('check_email_can_manage_newsletter', { check_email: email }),
    isDevBypass
      ? dataClient.from('nft_admins').select('member_id').eq('member_id', member.id).maybeSingle().then(({ data }) => ({ data: member.Role?.trim() === 'Board Member' || Boolean(data) }))
      : supabase.rpc('can_manage_nft_requests'),
    supabase.rpc('can_manage_event_grants'),
    supabase.rpc('check_email_can_manage_yearbook', { check_email: email }),
    loadRecruitingFlags(),
  ])
  const hasSpecialAccess = special.data === true || (isDevBypass && hasLocalDevBypassSpecialAccess())
  return {
    allMembers: [], events: [], member, message: null, hasSpecialAccess,
    viewedMemberHasSpecialAccess: hasSpecialAccess,
    canManageCoffeeChats: coffee.data === true || (isDevBypass && hasLocalDevBypassSpecialAccess()),
    canManageGrants: grants.data === true,
    canManageNewsletter: newsletter.data === true,
    canManageYearbook: yearbook.data === true,
    ...recruiting,
    // Same rule as requireNftRequestAdmin: board, special access or an explicit NFT assignment.
    canManageNftRequests: hasSpecialAccess || nft.data === true,
  }
})
