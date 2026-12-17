import 'server-only'

import {
  resolveBoardPosition,
  resolveMemberEmail,
  resolveMemberStatus,
  resolveGovernanceRole,
  type EvaluateEntitlementsOptions,
  type GitHubRepoGrant,
  type PolicyMember,
} from "./policy"
import type { AdapterId, DesiredEntitlement } from "./types"

export type AccessRuleSubjectType =
  | "default"
  | "governance_role"
  | "department"
  | "explicit_grant"
  | "status"
  | "member"

export interface StoredAccessRule {
  id: string
  platform_id: AdapterId
  subject_type: AccessRuleSubjectType
  subject_value: string
  target_role: string | null
  metadata: Record<string, unknown>
  enabled: boolean
  version: number
  updated_by?: number | null
  created_at?: string
  updated_at?: string
}

export interface StoredAccessGrant {
  id: string
  member_id: number
  platform_id: AdapterId
  role: string | null
  metadata: Record<string, unknown>
  active: boolean
  expires_at: string | null
  granted_by?: number | null
  created_at?: string
  updated_at?: string
}

export interface SupabaseRulesQueryResult<T> {
  data: T[] | null
  error: { message: string; code?: string } | null
}

export interface SupabaseRulesQueryBuilder<T>
  extends PromiseLike<SupabaseRulesQueryResult<T>> {
  eq(column: string, value: unknown): SupabaseRulesQueryBuilder<T>
  order?(
    column: string,
    options?: { ascending?: boolean },
  ): SupabaseRulesQueryBuilder<T>
}

export interface SupabaseRulesClient {
  from<T = Record<string, unknown>>(table: string): {
    select(columns: string): SupabaseRulesQueryBuilder<T>
  }
}

export interface AccessProvisioningState {
  rules: StoredAccessRule[]
  grants: StoredAccessGrant[]
}

export interface EvaluateStoredRulesOptions extends EvaluateEntitlementsOptions {
  identityKey?: "email" | "externalHandle"
}

const RULES_SELECT_COLUMNS =
  "id, platform_id, subject_type, subject_value, target_role, metadata, enabled, version, updated_by, created_at, updated_at"

const GRANTS_SELECT_COLUMNS =
  "id, member_id, platform_id, role, metadata, active, expires_at, granted_by, created_at, updated_at"

function normalizeText(value: string | null | undefined): string {
  return typeof value === "string" ? value.trim().toLowerCase() : ""
}

function asPlainObject(value: unknown): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>
  }
  return {}
}

function normalizeGitHubHandle(
  value: string | null | undefined,
): string | undefined {
  if (typeof value !== "string") {
    return undefined
  }
  let cleaned = value.trim()
  if (!cleaned) {
    return undefined
  }
  cleaned = cleaned.replace(/^https?:\/\/(?:www\.)?github\.com\//i, "")
  cleaned = cleaned.replace(/^github\.com\//i, "")
  cleaned = cleaned.replace(/^@+/, "")
  cleaned = cleaned.replace(/\/+$/, "")
  return cleaned || undefined
}

function extractMemberDepartments(member: PolicyMember): string[] {
  const raw = member.Department ?? member.department ?? ""
  if (typeof raw !== "string" || !raw.trim()) {
    return []
  }
  return raw
    .split(/[,;/]/)
    .map((part) => normalizeText(part))
    .filter(Boolean)
}

function isStoredGrantActive(
  grant: StoredAccessGrant,
  nowMs: number,
): boolean {
  if (!grant.active) {
    return false
  }
  if (typeof grant.expires_at === "string" && grant.expires_at.trim()) {
    const parsed = Date.parse(grant.expires_at)
    if (!Number.isNaN(parsed) && parsed <= nowMs) {
      return false
    }
  }
  return true
}

function dedupeStrings(values: readonly string[]): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const val of values) {
    const trimmed = val.trim()
    if (!trimmed) continue
    const key = trimmed.toLowerCase()
    if (!seen.has(key)) {
      seen.add(key)
      result.push(trimmed)
    }
  }
  return result
}

function extractStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return []
  }
  return value.filter(
    (entry): entry is string =>
      typeof entry === "string" && entry.trim().length > 0,
  )
}

function extractRepoGrants(value: unknown): GitHubRepoGrant[] {
  if (!Array.isArray(value)) {
    return []
  }
  const results: GitHubRepoGrant[] = []
  for (const entry of value) {
    if (
      entry &&
      typeof entry === "object" &&
      typeof (entry as { repo?: unknown }).repo === "string" &&
      (entry as { repo: string }).repo.trim().length > 0
    ) {
      const candidate = entry as { repo: string; permission?: unknown }
      results.push({
        repo: candidate.repo.trim(),
        ...(typeof candidate.permission === "string"
          ? {
              permission: candidate.permission as GitHubRepoGrant["permission"],
            }
          : {}),
      })
    }
  }
  return results
}

function mergeMetadataRecords(
  sources: readonly Record<string, unknown>[],
  options: { dropRuleTeams?: boolean } = {},
): Record<string, unknown> {
  const merged: Record<string, unknown> = {}
  const teams: string[] = []
  const collections: string[] = []
  const groups: string[] = []
  const teamspaces: string[] = []
  const repoGrants: GitHubRepoGrant[] = []
  const seenRepoGrants = new Set<string>()

  for (const source of sources) {
    if (!source || typeof source !== "object") {
      continue
    }
    Object.assign(merged, source)
    teams.push(...extractStringArray(source.teams))
    collections.push(...extractStringArray(source.collections))
    groups.push(...extractStringArray(source.groups))
    teamspaces.push(...extractStringArray(source.teamspaces))
    for (const grant of extractRepoGrants(source.repoGrants)) {
      const key = `${grant.repo.toLowerCase()}::${grant.permission ?? ""}`
      if (!seenRepoGrants.has(key)) {
        seenRepoGrants.add(key)
        repoGrants.push(grant)
      }
    }
  }

  if (options.dropRuleTeams || merged.skipMembersTeam === true) {
    delete merged.teams
  } else if (teams.length > 0) {
    merged.teams = dedupeStrings(teams)
  }

  if (collections.length > 0) {
    merged.collections = dedupeStrings(collections)
  }

  if (groups.length > 0) {
    merged.groups = dedupeStrings(groups)
  }

  if (teamspaces.length > 0) {
    merged.teamspaces = dedupeStrings(teamspaces)
  }

  if (repoGrants.length > 0) {
    merged.repoGrants = repoGrants
  }

  return merged
}

/**
 * Loads enabled provisioning rules from `public.access_provisioning_rules` and
 * active per-member grants from `public.access_provisioning_grants` in the main
 * membership Supabase database.
 */
export async function loadAccessProvisioningState(
  client: SupabaseRulesClient,
  platformId?: AdapterId,
): Promise<AccessProvisioningState> {
  const normalizedPlatform =
    typeof platformId === "string" && platformId.trim()
      ? platformId.trim().toLowerCase()
      : undefined

  let rulesQuery = client
    .from<StoredAccessRule>("access_provisioning_rules")
    .select(RULES_SELECT_COLUMNS)
    .eq("enabled", true)

  let grantsQuery = client
    .from<StoredAccessGrant>("access_provisioning_grants")
    .select(GRANTS_SELECT_COLUMNS)
    .eq("active", true)

  if (normalizedPlatform) {
    rulesQuery = rulesQuery.eq("platform_id", normalizedPlatform)
    grantsQuery = grantsQuery.eq("platform_id", normalizedPlatform)
  }

  const [rulesResult, grantsResult] = await Promise.all([
    rulesQuery,
    grantsQuery,
  ])

  if (rulesResult.error) {
    throw new Error(
      `Failed to load access_provisioning_rules: ${rulesResult.error.message}`,
    )
  }
  if (grantsResult.error) {
    throw new Error(
      `Failed to load access_provisioning_grants: ${grantsResult.error.message}`,
    )
  }

  const rules: StoredAccessRule[] = (rulesResult.data ?? []).map((row) => ({
    ...row,
    metadata: asPlainObject(row.metadata),
  }))

  const grants: StoredAccessGrant[] = (grantsResult.data ?? []).map((row) => ({
    ...row,
    metadata: asPlainObject(row.metadata),
  }))

  return { rules, grants }
}

/** The level of the rulebook a member's access comes from, most specific first. */
export type AccessRuleLevel =
  | "member"
  | "explicit_grant"
  | "position"
  | "board"
  | "department"
  | "status"

/** Metadata flag for a rule that gives "No access" and stops the levels below it. */
export const NO_ACCESS_METADATA_KEY = "noAccess"
/** Metadata flag for a member rule whose groups, teams and collections replace the inherited ones. */
export const REPLACE_LISTS_METADATA_KEY = "replaceLists"

export const isNoAccessRule = (rule: Pick<StoredAccessRule, "target_role" | "metadata">) =>
  !rule.target_role?.trim() && asPlainObject(rule.metadata)[NO_ACCESS_METADATA_KEY] === true

export interface ResolvedMemberAccess {
  /** The role the member should have, or null for no access. */
  role: string | null
  /** The level that decided, or null when no rule applies at all. */
  level: AccessRuleLevel | null
  /** The rule that decided (`explicit_grant` has none when the grant names its role). */
  rule?: StoredAccessRule
  metadata: Record<string, unknown>
}

interface RuleIndex {
  platformId: string
  byKey: Map<string, StoredAccessRule>
  grantsByMember: Map<number, StoredAccessGrant[]>
  wildcardExplicitRule?: StoredAccessRule
}

const ruleKey = (subjectType: AccessRuleSubjectType, subjectValue: string) =>
  `${subjectType}|${normalizeText(subjectValue)}`

/** Indexes the enabled rules and active grants of one platform. */
export function indexStoredRules(
  rules: readonly StoredAccessRule[],
  grants: readonly StoredAccessGrant[],
  platformId: AdapterId,
  now: () => Date = () => new Date(),
): RuleIndex {
  const platform = normalizeText(platformId)
  const nowMs = now().getTime()
  const byKey = new Map<string, StoredAccessRule>()
  for (const rule of rules) {
    if (!rule.enabled || normalizeText(rule.platform_id) !== platform) continue
    const key = ruleKey(rule.subject_type, rule.subject_value)
    if (!byKey.has(key)) byKey.set(key, rule)
  }
  const grantsByMember = new Map<number, StoredAccessGrant[]>()
  for (const grant of grants) {
    if (normalizeText(grant.platform_id) !== platform || !isStoredGrantActive(grant, nowMs)) continue
    const list = grantsByMember.get(grant.member_id) ?? []
    list.push(grant)
    grantsByMember.set(grant.member_id, list)
  }
  return {
    platformId: platform,
    byKey,
    grantsByMember,
    wildcardExplicitRule: byKey.get(ruleKey("explicit_grant", "*")),
  }
}

interface LevelCandidate {
  level: AccessRuleLevel
  rules: StoredAccessRule[]
  /** A personal grant, which decides like a rule but is stored in the grants table. */
  grant?: { role: string; metadata: Record<string, unknown>[]; rule?: StoredAccessRule }
}

/**
 * The rules that apply to a member, most specific first:
 * member → personal grant → board seat (President, Vice President, Head of …) → Board →
 * department → status. Active members' status rule is the `default` `*` rule; every
 * other status has its own `status` rule, and only member rules apply above it.
 */
function memberLevels(member: PolicyMember, index: RuleIndex, options: { skipMember?: boolean }): LevelCandidate[] {
  const get = (type: AccessRuleSubjectType, value: string) => index.byKey.get(ruleKey(type, value))
  const levels: LevelCandidate[] = []
  const push = (level: AccessRuleLevel, rules: (StoredAccessRule | undefined)[]) => {
    const present = rules.filter((rule): rule is StoredAccessRule => Boolean(rule))
    if (present.length) levels.push({ level, rules: present })
  }

  if (!options.skipMember) push("member", [get("member", String(member.id))])

  const status = resolveMemberStatus(member)
  if (status !== "Active") {
    if (status) push("status", [get("status", status)])
    return levels
  }

  const memberGrants = index.grantsByMember.get(member.id) ?? []
  const latestGrant = memberGrants[memberGrants.length - 1]
  if (latestGrant) {
    const explicitRule =
      (latestGrant.role ? get("explicit_grant", latestGrant.role) : undefined) ?? index.wildcardExplicitRule
    const role = latestGrant.role?.trim() || explicitRule?.target_role?.trim()
    if (role) {
      levels.push({
        level: "explicit_grant",
        rules: [],
        grant: { role, metadata: memberGrants.map((grant) => asPlainObject(grant.metadata)), rule: explicitRule },
      })
    }
  }

  const position = resolveBoardPosition(member)
  if (position) push("position", [get("governance_role", position)])
  const governance = resolveGovernanceRole(member)
  // President and Vice President have their own rows; the Board rule covers the department heads.
  if (governance === "board_member" || governance === "head_of_it") push("board", [get("governance_role", "board_member")])
  push("department", extractMemberDepartments(member).map((department) => get("department", department)))
  push("status", [get("default", "*")])
  return levels
}

const ruleRole = (rule: StoredAccessRule) => rule.target_role?.trim() || null

/**
 * Resolves one member's access on one platform. The most specific level with a role
 * or "No access" decides the role; a level with no role ("Not set") passes on to the
 * next. Groups, teams and collections add up from the deciding level and every level
 * below it that gives a role, unless a member rule replaces them.
 */
export function resolveMemberAccess(
  member: PolicyMember,
  index: RuleIndex,
  options: { skipMember?: boolean } = {},
): ResolvedMemberAccess {
  const levels = memberLevels(member, index, options)
  const memberRule = levels[0]?.level === "member" ? levels[0].rules[0] : undefined
  // A member rule without a role keeps the inherited role and only adjusts the lists.
  if (memberRule && !ruleRole(memberRule) && !isNoAccessRule(memberRule)) {
    const inherited = resolveLevels(levels.slice(1), index.platformId)
    return inherited.role ? adjustLists(inherited, memberRule) : inherited
  }
  return resolveLevels(levels, index.platformId)
}

const LIST_KEYS = ["groups", "teams", "collections", "teamspaces"] as const

/** Adds a member rule's lists to the inherited ones, or replaces them when it says so. */
function adjustLists(access: ResolvedMemberAccess, rule: StoredAccessRule): ResolvedMemberAccess {
  const own = asPlainObject(rule.metadata)
  const replaces = own[REPLACE_LISTS_METADATA_KEY] === true
  const metadata = { ...access.metadata }
  for (const key of LIST_KEYS) {
    const lists = extractStringArray(own[key])
    if (!(key in own)) continue
    const merged = replaces ? lists : [...extractStringArray(metadata[key]), ...lists]
    if (merged.length) metadata[key] = dedupeStrings(merged)
    else delete metadata[key]
  }
  return { ...access, metadata: { ...metadata, memberRuleVersion: rule.version } }
}

function resolveLevels(levels: readonly LevelCandidate[], platformId: string): ResolvedMemberAccess {
  for (let position = 0; position < levels.length; position += 1) {
    const candidate = levels[position]
    if (candidate.grant) {
      const { role, rule } = candidate.grant
      const outside = platformId === "github" && normalizeText(role) === "outside_collaborator"
      const below = outside ? [] : inheritedMetadata(levels.slice(position + 1))
      const metadata = mergeMetadataRecords(
        [
          ...below,
          ...(outside || !rule ? [] : [asPlainObject(rule.metadata)]),
          ...candidate.grant.metadata,
          { policySource: "explicit_grant", ...(rule ? { ruleVersion: rule.version } : {}) },
        ],
        { dropRuleTeams: outside },
      )
      return { role, level: "explicit_grant", rule, metadata }
    }

    const deciding = candidate.rules.find(ruleRole) ?? candidate.rules.find(isNoAccessRule)
    if (!deciding) continue
    if (isNoAccessRule(deciding)) return { role: null, level: candidate.level, rule: deciding, metadata: {} }

    const own = candidate.rules.filter(ruleRole).map((rule) => asPlainObject(rule.metadata))
    const replaces = candidate.level === "member" && asPlainObject(deciding.metadata)[REPLACE_LISTS_METADATA_KEY] === true
    const below = replaces ? [] : inheritedMetadata(levels.slice(position + 1))
    const metadata = mergeMetadataRecords([
      ...below,
      ...own,
      {
        policySource: `${candidate.level}_rule`,
        ...(candidate.level === "department" ? { departmentRule: deciding.subject_value } : {}),
        ...(candidate.level === "position" || candidate.level === "board"
          ? { governanceRole: deciding.subject_value }
          : {}),
        ruleVersion: deciding.version,
      },
    ])
    delete metadata[REPLACE_LISTS_METADATA_KEY]
    return { role: ruleRole(deciding), level: candidate.level, rule: deciding, metadata }
  }
  return { role: null, level: null, metadata: {} }
}

/** Metadata from the levels below the deciding one, up to the first "No access". */
function inheritedMetadata(levels: readonly LevelCandidate[]): Record<string, unknown>[] {
  const sources: Record<string, unknown>[] = []
  // Least specific first, so a more specific rule's settings win in the merge.
  for (const candidate of levels) {
    if (candidate.grant) continue
    if (candidate.rules.some(isNoAccessRule) && !candidate.rules.some(ruleRole)) break
    for (const rule of candidate.rules) if (ruleRole(rule)) sources.unshift(asPlainObject(rule.metadata))
  }
  return sources
}

/**
 * Pure evaluator resolving DesiredEntitlement[] for `platformId` from the stored
 * `access_provisioning_rules` and `access_provisioning_grants`; see resolveMemberAccess
 * for the precedence. A member without a role on the platform gets no entitlement.
 */
export function evaluateEntitlementsFromStoredRules(
  members: readonly PolicyMember[],
  rules: readonly StoredAccessRule[],
  grants: readonly StoredAccessGrant[],
  platformId: AdapterId,
  options: EvaluateStoredRulesOptions = {},
): DesiredEntitlement[] {
  const normalizedPlatform = normalizeText(platformId)
  if (!normalizedPlatform) return []
  const index = indexStoredRules(rules, grants, normalizedPlatform, options.now)
  const includeGitHubHandle = normalizedPlatform === "github" || options.identityKey === "externalHandle"

  const entitlements: DesiredEntitlement[] = []
  for (const member of members) {
    const access = resolveMemberAccess(member, index)
    if (!access.role) continue
    entitlements.push({
      memberId: member.id,
      email: resolveMemberEmail(member, normalizedPlatform),
      ...(includeGitHubHandle
        ? { externalHandle: normalizeGitHubHandle(member.githubUsername ?? member.GitHub) }
        : {}),
      targetRole: access.role,
      metadata: access.metadata,
    })
  }
  return entitlements
}
