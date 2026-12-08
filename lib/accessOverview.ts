// Shared by the access overview page and its API. Keep this free of server code.
export const CHECKED_PLATFORMS = [
  { id: 'google-workspace', name: 'Google Workspace' },
  { id: 'github', name: 'GitHub' },
  { id: 'supabase', name: 'Supabase' },
  { id: 'notion', name: 'Notion' },
] as const

export const OTHER_PLATFORMS = [
  { id: 'tally', name: 'Tally', state: 'Not connected' },
  { id: 'strapi', name: 'Strapi', state: 'Not connected' },
  { id: 'mailgun', name: 'Mailgun', state: 'Not connected' },
  { id: 'vaultwarden', name: 'Vaultwarden', state: 'Not connected' },
  { id: 'vercel', name: 'Vercel', state: 'Not connected' },
  { id: 'plausible', name: 'Plausible', state: 'Manual checklist' },
  { id: 'ghost', name: 'Ghost', state: 'Manual checklist' },
  { id: 'whatsapp', name: 'WhatsApp', state: 'Manual checklist' },
] as const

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
