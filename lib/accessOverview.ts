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
] as const

export type PlatformId = (typeof PLATFORMS)[number]['id']
export type CheckedPlatformId = (typeof CHECKED_PLATFORMS)[number]['id']

export const isCheckedPlatform = (id: string): id is CheckedPlatformId =>
  CHECKED_PLATFORMS.some((platform) => platform.id === id)

export type AccessOverviewEntry = {
  name: string | null
  memberStatus: string | null
  account: string | null
  group?: string
  currentRole?: string
  expectedRole?: string
  missingField?: string
}

export type AccessOverviewSummary = {
  status: 'checked'
  checkedAt: string
  correct: number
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
