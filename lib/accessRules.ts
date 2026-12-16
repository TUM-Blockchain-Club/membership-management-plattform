// Shared by the Rules tab and its API. Keep this free of server code.
import type { PlatformId } from '@/lib/accessOverview'

export type PlatformMode = 'automated' | 'hybrid' | 'manual'

/** Rules the matrix edits. Personal-grant rules (`explicit_grant`) are listed but not edited here. */
export type RuleSubjectType = 'default' | 'governance_role' | 'department' | 'status' | 'member'
export type StoredRuleSubjectType = RuleSubjectType | 'explicit_grant'

/** A role a rule may assign. A disabled role is shown greyed out with its note and cannot be chosen. */
export type RoleOption = { id: string; label: string; privileged: boolean; disabled?: boolean; note?: string }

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
  /** Lists picked from what the platform has (Google groups, GitHub teams) rather than typed. */
  resourceLists: RuleMetadataListKey[]
  /** When set, only these seats and single members can have a rule on this platform. */
  ruleSeats?: string[]
  /** Access that follows another platform: everyone with a role there gets `role` here. No rules of its own. */
  derivedFrom?: { platformId: string; role: string; exceptRoles?: string[] }
}

/** Whether a row can have its own rule on a platform. Access Management takes only its seats and members. */
export function ruleSubjectAllowed(
  platform: Pick<RulebookPlatform, 'ruleSeats'>,
  subjectType: RuleSubjectType,
  subjectValue: string,
): boolean {
  if (!platform.ruleSeats) return true
  if (subjectType === 'member') return true
  return subjectType === 'governance_role' && platform.ruleSeats.includes(subjectValue)
}

export const ACCESS_MANAGEMENT_RULE_NOTE =
  'Access Management is this page. Only the President, Vice President and Head of IT seats, or a single member, can be given it. At least one person must always keep it: a change that would leave nobody able to open this page is refused.'

/** Every `members_main."Status"` value. Active is the `default` rule; the others have `status` rules. */
export const MEMBER_STATUS_VALUES = ['Active', 'Passive', 'Honorary', 'Alumni', 'Advisor', 'Left', 'Kicked out'] as const
export type MemberStatusValue = (typeof MEMBER_STATUS_VALUES)[number]
export const NON_ACTIVE_STATUSES = MEMBER_STATUS_VALUES.filter((status) => status !== 'Active')

export type RulebookRowGroup = 'active' | 'leadership' | 'board' | 'departments' | 'statuses'

/**
 * One row of the matrix. Rows form a tree through `parentId`: a department lists its
 * members, Board lists the department heads, a status lists its members. A member can
 * appear under several rows; every appearance edits the same member rule.
 */
export type RulebookRow = {
  /** Unique within the matrix. */
  id: string
  /** The rule this row edits: `${subjectType}:${subjectValue}`, shared by every appearance of a member. */
  subjectKey: string
  subjectType: RuleSubjectType
  subjectValue: string
  label: string
  /** The seat holder's name, or a member's status and department. */
  description?: string
  group: RulebookRowGroup
  parentId: string | null
  depth: number
  memberCount: number
  childCount: number
}

export type RulebookGroup = { id: RulebookRowGroup; label: string; memberCount: number }

/** Where a member's or a row's access comes from. */
export type AccessSummary = {
  /** The role, or null for no access. */
  role: string | null
  /** The row that decided, e.g. "Marketing" or "This member"; null when no rule applies. */
  source: string | null
  lists: Partial<Record<RuleMetadataListKey, string[]>>
}

export type RulebookCell = {
  /** With this row's own rule. */
  effective: AccessSummary
  /** Without it: what the row above (or, for a member, every other rule) gives. */
  inherited: AccessSummary
  /** The row's own rule, or a member's personal grant, gives something other than the rules would. */
  differs: boolean
  /** Member rows only: what the rules alone give, set when a personal grant changes it. */
  withoutGrant?: AccessSummary
}

export type RulebookRule = {
  id: string
  platformId: string
  subjectType: StoredRuleSubjectType
  subjectValue: string
  targetRole: string | null
  /** A rule without a role that gives "No access" and stops the rules below it. */
  noAccess: boolean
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
  /** Keyed by subjectKey, then platform id. */
  cells: Record<string, Partial<Record<string, RulebookCell>>>
}

/** Only the metadata the editor changes. Every other key is kept as stored. */
export type RuleMetadataPatch = Partial<Record<RuleMetadataListKey, string[]>> & {
  /** Member rules only: the lists replace the inherited ones instead of adding to them. */
  replaceLists?: boolean
}

export type RuleChange = {
  platformId: string
  subjectType: RuleSubjectType
  subjectValue: string
  targetRole: string | null
  /** With no role: give "No access" instead of passing on to the next rule. */
  noAccess: boolean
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

/** A Google group, GitHub team or other resource a rule can list. */
export type AccessResource = {
  key: string
  name: string | null
  description: string | null
  memberCount: number | null
}

export type AccessResourceList = {
  platformId: string
  kind: 'group' | 'team' | 'collection' | 'teamspace'
  resources: AccessResource[]
  /** When the platform was last read, or null when it never was. */
  readAt: string | null
  /** Resources each member was in when the platform was last read, keyed by member id. */
  memberships: Record<string, string[]>
  /** Set when the platform could not be read; the list is then the last one stored. */
  error?: string
}

export const RESOURCE_KIND_BY_LIST: Record<RuleMetadataListKey, AccessResourceList['kind']> = {
  groups: 'group',
  teams: 'team',
  collections: 'collection',
  teamspaces: 'teamspace',
}

export const RULEBOOK_GROUP_LABELS: Record<RulebookRowGroup, string> = {
  active: 'Active members',
  leadership: 'Leadership',
  board: 'Board',
  departments: 'Departments',
  statuses: 'Other statuses',
}

/** The seats with their own Leadership row. Department heads are listed under Board. */
export const LEADERSHIP_SEATS = [
  { value: 'president', label: 'President' },
  { value: 'vice_president', label: 'Vice President' },
] as const

export const BOARD_ROW = { value: 'board_member', label: 'Board members' } as const

export const memberSubjectKey = (memberId: number | string) => `member:${memberId}`
export const subjectKeyOf = (subjectType: StoredRuleSubjectType, subjectValue: string) =>
  `${subjectType}:${subjectType === 'department' ? subjectValue.trim().toLowerCase() : subjectValue}`

export const PLATFORM_MODE_LABELS: Record<PlatformMode, string> = {
  automated: 'Automated',
  hybrid: 'Hybrid',
  manual: 'Manual',
}

/**
 * Rule changes that also change who should be on another platform. Keep in step with
 * DESIRED_ACCESS_DEPENDENCIES in lib/server/access-provisioning/desired.ts (a test checks).
 */
/** Shown on a derived platform's cells and on its source platform's review step. */
export const DERIVED_ACCESS_NOTES: Partial<Record<PlatformId, { cell: string; source: string }>> = {
  pitch: {
    cell: 'Pitch follows Google Workspace: everyone with a Google Workspace account is an Admin.',
    source:
      'Pitch follows Google Workspace: everyone this gives a Google Workspace account also gets Pitch as an Admin, and losing Google Workspace removes Pitch. The club Pitch is on the free plan, so everyone is an admin.',
  },
}

export const SHARED_ORGANIZATION_NOTES: Partial<Record<PlatformId, string>> = {
  vercel:
    'Vercel access is a collection inside the Vaultwarden organization, so this also changes Vaultwarden membership: everyone who should have Vercel access should also be a Vaultwarden member (role User). Check the Vaultwarden card after saving.',
}

export const RULE_PRECEDENCE_NOTE =
  'The most specific rule wins: member → personal grant → seat → Board → department → status. Highlighted cells differ from what they would inherit.'

/** The matrix value for a rule without a role. It does not block access, so it is not called "No access". */
export const NOT_SET_LABEL = 'Not set'

export const NOT_SET_HELP =
  "Not set doesn't block access: the row inherits from the row above it. Choose No access to block it."

/** The matrix value for a rule that blocks access, unlike Not set. */
export const NO_ACCESS_LABEL = 'No access'

/** Shown for a seat or department rule, which only covers Active members. */
export const ACTIVE_ONLY_NOTE = 'Seats, Board and department rules only apply to Active members. Other statuses have their own rows.'

export const STALE_RULE_MESSAGE = 'Someone else changed this rule. Reload to see the latest version.'
