// Shared by the access overview page and its API. Keep this free of server code.
// Platforms whose access differences are shown.
export const CHECKED_PLATFORMS = [
  { id: 'google-workspace', name: 'Google Workspace' },
  { id: 'github', name: 'GitHub' },
  { id: 'supabase', name: 'Supabase' },
  { id: 'notion', name: 'Notion' },
  { id: 'vaultwarden', name: 'Vaultwarden' },
  { id: 'vercel', name: 'Vercel' },
] as const

export const PLATFORMS = [
  ...CHECKED_PLATFORMS,
  { id: 'tally', name: 'Tally' },
  { id: 'mailgun', name: 'Mailgun' },
  { id: 'plausible', name: 'Plausible' },
  { id: 'ghost', name: 'Ghost' },
  { id: 'whatsapp', name: 'WhatsApp' },
  { id: 'pitch', name: 'Pitch' },
  // This page. Its rules decide who can open it (supabase/migrations/2026-12-16_09_access_management_permission.sql).
  { id: 'access-management', name: 'Access Management' },
] as const

export type PlatformId = (typeof PLATFORMS)[number]['id']
export type CheckedPlatformId = (typeof CHECKED_PLATFORMS)[number]['id']

export const isCheckedPlatform = (id: string): id is CheckedPlatformId =>
  CHECKED_PLATFORMS.some((platform) => platform.id === id)

export type AccessOverviewEntry = {
  /** `members_main.id`, or null for a platform account that matches no member. */
  memberKey: number | null
  name: string | null
  memberStatus: string | null
  /** The member's department, or null for an account that matches no member. */
  department?: string | null
  account: string | null
  group?: string
  currentRole?: string
  expectedRole?: string
  missingField?: string
}

export type AccessOverviewSummary = {
  status: 'checked'
  checkedAt: string
  /** Accounts or memberships with nothing to change (a person can count more than once). */
  correct: number
  /** Members who should have access and have exactly that, with nothing to change. */
  correctMemberKeys: number[]
  missing: AccessOverviewEntry[]
  remove: AccessOverviewEntry[]
  wrongRole: AccessOverviewEntry[]
  unmatched: AccessOverviewEntry[]
  protectedAccounts: AccessOverviewEntry[]
}

export type AccessOverviewResult =
  | AccessOverviewSummary
  | { status: 'not_connected' }
  | { status: 'failed'; reason: 'timeout' | 'error' }

export type ConnectionStatus = 'connected' | 'failed' | 'setup_needed' | 'manual' | 'automatic'

export type AccessConnections = {
  checkedAt: string
  statuses: Record<PlatformId, ConnectionStatus>
}
