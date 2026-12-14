// Shared by the Rules tab and its API. Keep this free of server code.
import type { PlatformId } from '@/lib/accessOverview'

export type PlatformMode = 'automated' | 'hybrid' | 'manual'

/** Rules the matrix edits. Personal-grant rules (`explicit_grant`) are listed but not edited here. */
export type RuleSubjectType = 'default' | 'governance_role' | 'department'
export type StoredRuleSubjectType = RuleSubjectType | 'explicit_grant'

export type RoleOption = { id: string; label: string; privileged: boolean }

export const RULE_METADATA_LIST_KEYS = ['groups', 'teams', 'collections', 'teamspaces'] as const
export type RuleMetadataListKey = (typeof RULE_METADATA_LIST_KEYS)[number]

export const RULE_METADATA_LIST_LABELS: Record<RuleMetadataListKey, { label: string; item: string }> = {
  groups: { label: 'Groups', item: 'group' },
  teams: { label: 'Teams', item: 'team' },
  collections: { label: 'Collections', item: 'collection' },
  teamspaces: { label: 'Teamspaces', item: 'teamspace' },
}

export type RulebookPlatform = {
  id: PlatformId
  name: string
  mode: PlatformMode
  roles: RoleOption[]
  metadataLists: RuleMetadataListKey[]
}

export type RulebookRowGroup = 'everyone' | 'leadership' | 'board' | 'departments'

export type MemberCounts = { activeMembers: number; advisors: number }

/** "9 active · 1 advisor", or "no members" for a row nobody is in. */
export function describeCounts({ activeMembers, advisors }: MemberCounts) {
  if (activeMembers === 0 && advisors === 0) return 'no members'
  const parts = activeMembers > 0 ? [`${activeMembers} active`] : []
  if (advisors > 0) parts.push(`${advisors} ${advisors === 1 ? 'advisor' : 'advisors'}`)
  return parts.join(' · ')
}

export type RulebookRow = MemberCounts & {
  subjectType: RuleSubjectType
  subjectValue: string
  label: string
  group: RulebookRowGroup
}

export type RulebookGroup = MemberCounts & { id: RulebookRowGroup; label: string }

export type RulebookRule = {
  id: string
  platformId: string
  subjectType: StoredRuleSubjectType
  subjectValue: string
  targetRole: string | null
  enabled: boolean
  version: number
  metadata: Record<string, unknown>
  updatedAt: string | null
}

export type AccessRulebook = {
  platforms: RulebookPlatform[]
  groups: RulebookGroup[]
  rows: RulebookRow[]
  rules: RulebookRule[]
}

/** Only the metadata the editor changes. Every other key is kept as stored. */
export type RuleMetadataPatch = Partial<Record<RuleMetadataListKey, string[]>> & { allowAdvisors?: boolean }

export type RuleChange = {
  platformId: string
  subjectType: RuleSubjectType
  subjectValue: string
  targetRole: string | null
  enabled: boolean
  metadataPatch: RuleMetadataPatch
  /** The version the editor loaded, or null when no rule existed. */
  expectedVersion: number | null
}

export type RulePreviewKind = 'gain' | 'lose' | 'role' | 'details'

export type RulePreviewEntry = {
  name: string
  memberStatus: string | null
  kind: RulePreviewKind
  beforeRole: string | null
  afterRole: string | null
  /** Groups, teams, collections or teamspaces gained or lost. */
  added: string[]
  removed: string[]
}

export type RulePreview = {
  counts: Record<RulePreviewKind, number>
  entries: RulePreviewEntry[]
}

export type RuleSaveResult = { rule: RulebookRule; concurrentChange: boolean }

export const GOVERNANCE_ROWS = [
  { value: 'head_of_it', label: 'Head of IT', group: 'leadership' },
  { value: 'president', label: 'President', group: 'leadership' },
  { value: 'vice_president', label: 'Vice President', group: 'leadership' },
  // The Board Member rule skips leadership, who have their own rows above.
  { value: 'board_member', label: 'Board members (without leadership)', group: 'board' },
] as const satisfies readonly { value: string; label: string; group: RulebookRowGroup }[]

export const RULEBOOK_GROUP_LABELS: Record<RulebookRowGroup, string> = {
  everyone: 'Everyone active',
  leadership: 'Leadership',
  board: 'Board',
  departments: 'Departments',
}

export const PLATFORM_MODE_LABELS: Record<PlatformMode, string> = {
  automated: 'Automated',
  hybrid: 'Hybrid',
  manual: 'Manual',
}

/**
 * Rule changes that also change who should be on another platform. Keep in step with
 * DESIRED_ACCESS_DEPENDENCIES in lib/server/access-provisioning/desired.ts (a test checks).
 */
export const SHARED_ORGANIZATION_NOTES: Partial<Record<PlatformId, string>> = {
  vercel:
    'Vercel access is a collection inside the Vaultwarden organization, so this also changes Vaultwarden membership: everyone who should have Vercel access should also be a Vaultwarden member (role User). Check the Vaultwarden card after saving.',
}

export const RULE_PRECEDENCE_NOTE =
  'Leadership → personal grant → department → everyone. The first rule that gives access wins.'

/** The matrix value for a rule without a role. It does not block access, so it is not called "No access". */
export const NOT_SET_LABEL = 'Not set'

export const NOT_SET_HELP =
  "Not set doesn't block access. The next rule in order (personal grant → department → everyone) still applies."

export const STALE_RULE_MESSAGE = 'Someone else changed this rule. Reload to see the latest version.'

/** Rules that `allowAdvisors` affects: the evaluator reads it only on department and default rules. */
export const subjectAllowsAdvisors = (subjectType: StoredRuleSubjectType) =>
  subjectType === 'default' || subjectType === 'department'
