import 'server-only'
import { cache } from 'react'
import type { DashboardInitialData } from './initialDataTypes'
import { getRequestMember } from '@/lib/server/requestMember'
import { canManageAccessProvisioning } from '@/lib/server/access-provisioning/policy'
import { hasLocalDevBypassSpecialAccess } from '@/lib/devBypass'
import { coffeeChatsDemoEnabled, demoDashboardMember } from '@/lib/coffee-chats'
import type { DashboardMember } from '@/app/components/dashboard/types'

const joinerFakeDevEnabled =
  typeof process !== 'undefined' &&
  process.env.NODE_ENV !== 'production' &&
  process.env.VERCEL_ENV !== 'production' &&
  process.env.JOINER_FUNNEL_FAKE_SERVICES === 'true'

export const loadDashboardInitialData = cache(async (): Promise<DashboardInitialData> => {
  if (coffeeChatsDemoEnabled) return {
    allMembers: [], events: [], member: demoDashboardMember, message: null,
    canManageCoffeeChats: true, canManageNewsletter: true, canManageNftRequests: false,
    hasSpecialAccess: true, viewedMemberHasSpecialAccess: true,
  }
  const { member, user, supabase, dataClient, isDevBypass, error } = await getRequestMember()
  if (!member && isDevBypass && joinerFakeDevEnabled) {
    const fakeMember = {
      id: 9001,
      Name: 'Lead Example',
      Role: 'Board Member',
      Status: 'Active',
      Department: 'IT & Development',
      'TBC Email': 'head.it@tum-blockchain.com',
      'Private Email': 'head.it@example.invalid',
      created_at: '2026-01-01T00:00:00.000Z',
      'Project/Task': null,
      'Area of Expertise': null,
      Picture: null,
      Uni: 'TUM',
      'Semester Joined': 'WS2025',
      Degree: 'Master',
      Phone: null,
      Linkedin: null,
      GitHub: null,
      Telegram: null,
      Discord: null,
      Instagram: null,
      Twitter: null,
      'Size Merch': null,
    } as DashboardMember
    return {
      allMembers: [], events: [], member: fakeMember, message: null,
      hasSpecialAccess: false, viewedMemberHasSpecialAccess: false,
      canManageCoffeeChats: false, canManageGrants: false,
      canManageNewsletter: false, canManageNftRequests: false,
      canViewAccessOverview: true,
    }
  }
  if (!member) return {
    allMembers: [], events: [], member: null, canManageNftRequests: false,
    hasSpecialAccess: false, viewedMemberHasSpecialAccess: false,
    message: { type: 'error', text: error ? 'Could not load your member profile. Please try again.' : 'Sign in with your member account to view the dashboard.' },
  }
  const email = user?.email ?? member['TBC Email'] ?? ''
  const [special, coffee, newsletter, nft, grants] = await Promise.all([
    supabase.rpc('has_special_access'),
    supabase.rpc('check_email_can_manage_coffee_chats', { check_email: email }),
    supabase.rpc('check_email_can_manage_newsletter', { check_email: email }),
    isDevBypass
      ? dataClient.from('nft_admins').select('member_id').eq('member_id', member.id).maybeSingle().then(({ data }) => ({ data: member.Role?.trim() === 'Board Member' || Boolean(data) }))
      : supabase.rpc('can_manage_nft_requests'),
    supabase.rpc('can_manage_event_grants'),
  ])
  const hasSpecialAccess = special.data === true || (isDevBypass && hasLocalDevBypassSpecialAccess())
  return {
    allMembers: [], events: [], member, message: null, hasSpecialAccess,
    viewedMemberHasSpecialAccess: hasSpecialAccess,
    canManageCoffeeChats: coffee.data === true || (isDevBypass && hasLocalDevBypassSpecialAccess()),
    canManageGrants: grants.data === true,
    canManageNewsletter: newsletter.data === true,
    canViewAccessOverview: canManageAccessProvisioning(member),
    // Same rule as requireNftRequestAdmin: board, special access or an explicit NFT assignment.
    canManageNftRequests: hasSpecialAccess || nft.data === true,
  }
})
