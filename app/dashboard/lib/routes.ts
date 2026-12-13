import type { DashboardTab } from '@/app/components/dashboard/types'

export const TAB_ROUTES: Record<DashboardTab, string> = {
  'event-grants': '/event-grants',
  'admin-access': '/admin-access',
  home: '/home',
  profile: '/profile',
  'coffee-chats': '/coffee-chats',
  'coffee-chats-admin': '/coffee-chats/admin',
  'email-signature': '/email-signature',
  members: '/members',
  stats: '/statistics',
  events: '/events',
  'link-analytics': '/link-analytics',
  'nft-approvals': '/nft-approvals',
  'nft-status': '/nft-status',
  newsletter: '/newsletter',
  attendance: '/attendance',
  yearbook: '/yearbook',
  'yearbook-admin': '/yearbook/admin',
  recruiting: '/recruiting',
}

const PATHNAME_TO_TAB: Record<string, DashboardTab> = {
  '/event-grants': 'event-grants',
  '/admin-access': 'admin-access',
  '/home': 'home',
  '/coffee-chats': 'coffee-chats',
  '/email-signature': 'email-signature',
  '/events': 'events',
  '/link-analytics': 'link-analytics',
  '/members': 'members',
  '/newsletter': 'newsletter',
  '/nft-approvals': 'nft-approvals',
  '/nft-status': 'nft-status',
  '/profile': 'profile',
  '/statistics': 'stats',
  '/attendance': 'attendance',
}

export function getDashboardTabForPathname(pathname: string): DashboardTab {
  if (pathname === '/coffee-chats/admin' || pathname.startsWith('/coffee-chats/admin/')) {
    return 'coffee-chats-admin'
  }

  if (pathname === '/coffee-chats' || pathname.startsWith('/coffee-chats/')) {
    return 'coffee-chats'
  }

  if (pathname === '/yearbook/admin' || pathname.startsWith('/yearbook/admin/')) {
    return 'yearbook-admin'
  }

  if (pathname === '/yearbook' || pathname.startsWith('/yearbook/')) {
    return 'yearbook'
  }

  if (pathname === '/recruiting' || pathname.startsWith('/recruiting/')) {
    return 'recruiting'
  }

  if (pathname === '/link-analytics' || pathname.startsWith('/link-analytics/')) {
    return 'link-analytics'
  }

  if (pathname === '/attendance' || pathname.startsWith('/attendance/')) {
    return 'attendance'
  }

  return PATHNAME_TO_TAB[pathname] ?? 'home'
}
