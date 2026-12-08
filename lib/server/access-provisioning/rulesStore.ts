import {
  isActivePolicyMember,
  isAdvisorMember,
  resolveMemberEmail,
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

/**
 * Pure evaluator resolving DesiredEntitlement[] for `platformId` directly from
 * Supabase-stored `access_provisioning_rules` and `access_provisioning_grants`.
 *
 * Precedence for active members:
 * 1. Matching enabled `governance_role` rule with a non-null `target_role`
 * 2. Active, non-expired `StoredAccessGrant` (using `grant.role` or the
 *    platform's `explicit_grant` rule `target_role`)
 * 3. Matching enabled `department` rule with a non-null `target_role`
 * 4. Enabled `default` (`*`) rule with a non-null `target_role`
 *
 * Non-active members (Passive / Left / Kicked out / Alumni / etc.) ALWAYS
 * resolve to zero entitlements regardless of rules or stale grants.
 */
export function evaluateEntitlementsFromStoredRules(
  members: readonly PolicyMember[],
  rules: readonly StoredAccessRule[],
  grants: readonly StoredAccessGrant[],
  platformId: AdapterId,
  options: EvaluateStoredRulesOptions = {},
): DesiredEntitlement[] {
  const nowMs = (options.now ?? (() => new Date()))().getTime()
  const normalizedPlatform = normalizeText(platformId)
  if (!normalizedPlatform) {
    return []
  }

  const platformRules = rules.filter(
    (rule) =>
      rule.enabled && normalizeText(rule.platform_id) === normalizedPlatform,
  )

  const defaultRule = platformRules.find(
    (r) => r.subject_type === "default" && normalizeText(r.subject_value) === "*",
  )

  const governanceRulesByRole = new Map<string, StoredAccessRule>()
  const departmentRulesByName = new Map<string, StoredAccessRule>()
  const explicitGrantRulesByKey = new Map<string, StoredAccessRule>()

  for (const rule of platformRules) {
    const key = normalizeText(rule.subject_value)
    if (rule.subject_type === "governance_role") {
      governanceRulesByRole.set(key, rule)
    } else if (rule.subject_type === "department") {
      departmentRulesByName.set(key, rule)
    } else if (rule.subject_type === "explicit_grant") {
      explicitGrantRulesByKey.set(key, rule)
    }
  }

  const wildcardExplicitRule = explicitGrantRulesByKey.get("*")

  const activeGrantsByMember = new Map<number, StoredAccessGrant[]>()
  for (const grant of grants) {
    if (normalizeText(grant.platform_id) !== normalizedPlatform) {
      continue
    }
    if (!isStoredGrantActive(grant, nowMs)) {
      continue
    }
    const existing = activeGrantsByMember.get(grant.member_id) ?? []
    existing.push(grant)
    activeGrantsByMember.set(grant.member_id, existing)
  }

  const includeGitHubHandle =
    normalizedPlatform === "github" ||
    options.identityKey === "externalHandle"

  const entitlements: DesiredEntitlement[] = []

  for (const member of members) {
    const isActive = isActivePolicyMember(member)
    const memberDepts = extractMemberDepartments(member)
    const matchingDeptRules = memberDepts
      .map((dept) => departmentRulesByName.get(dept))
      .filter((r): r is StoredAccessRule => Boolean(r && r.target_role?.trim()))

    const email = resolveMemberEmail(member, normalizedPlatform)
    const externalHandle = includeGitHubHandle
      ? normalizeGitHubHandle(member.githubUsername ?? member.GitHub)
      : undefined

    const buildEntitlement = (
      targetRole: string,
      metadata: Record<string, unknown>,
    ): DesiredEntitlement => ({
      memberId: member.id,
      email,
      ...(includeGitHubHandle ? { externalHandle } : {}),
      targetRole,
      metadata,
    })

    // Non-active members ALWAYS evaluate to zero entitlements, EXCEPT advisors covered
    // by a department or default rule that opts in with `allowAdvisors: true`
    // (department Google Groups, Tally).
    if (!isActive) {
      if (isAdvisorMember(member)) {
        const advisorDeptRules = matchingDeptRules.filter(
          (r) => asPlainObject(r.metadata).allowAdvisors === true,
        )
        if (advisorDeptRules.length > 0) {
          const primaryAdvisorRule = advisorDeptRules[0]
          const advisorRole = primaryAdvisorRule.target_role?.trim()
          if (advisorRole) {
            const metadata = mergeMetadataRecords([
              ...advisorDeptRules.map((r) => asPlainObject(r.metadata)),
              {
                policySource: "department_advisor_rule",
                departmentRule: primaryAdvisorRule.subject_value,
                ruleVersion: primaryAdvisorRule.version,
              },
            ])
            entitlements.push(buildEntitlement(advisorRole, metadata))
          }
        } else {
          const advisorDefaultRole = defaultRule?.target_role?.trim()
          const defaultMetadata = asPlainObject(defaultRule?.metadata)
          if (advisorDefaultRole && defaultMetadata.allowAdvisors === true) {
            entitlements.push(
              buildEntitlement(advisorDefaultRole, {
                ...defaultMetadata,
                policySource: "default_advisor_rule",
                ruleVersion: defaultRule?.version,
              }),
            )
          }
        }
      }
      continue
    }

    const govRole = resolveGovernanceRole(member)
    const govRule = governanceRulesByRole.get(govRole)
    const memberGrants = activeGrantsByMember.get(member.id) ?? []
    const latestGrant = memberGrants[memberGrants.length - 1]
    const grantMetadataSources = memberGrants.map((g) => asPlainObject(g.metadata))
    const defaultMetaSources = defaultRule?.target_role?.trim()
      ? [asPlainObject(defaultRule.metadata)]
      : []

    // 1. Governance role rule with explicit non-null target_role
    const govTargetRole = govRule?.target_role?.trim() || null
    if (govTargetRole) {
      const metadata = mergeMetadataRecords([
        ...defaultMetaSources,
        ...matchingDeptRules.map((r) => asPlainObject(r.metadata)),
        asPlainObject(govRule?.metadata),
        ...grantMetadataSources,
        {
          governanceRole: govRole,
          policySource: "governance_role_rule",
          ...(govRule?.version !== undefined
            ? { ruleVersion: govRule.version }
            : {}),
        },
      ])
      entitlements.push(buildEntitlement(govTargetRole, metadata))
      continue
    }

    // 2. Explicit member grant
    if (latestGrant) {
      const explicitRuleForGrant =
        (latestGrant.role
          ? explicitGrantRulesByKey.get(normalizeText(latestGrant.role))
          : undefined) ?? wildcardExplicitRule
      const explicitTargetRole =
        latestGrant.role?.trim() ||
        explicitRuleForGrant?.target_role?.trim() ||
        null

      if (explicitTargetRole) {
        const isOutsideCollaborator =
          normalizedPlatform === "github" &&
          normalizeText(explicitTargetRole) === "outside_collaborator"

        const ruleMetadataSources = isOutsideCollaborator
          ? []
          : [
              ...defaultMetaSources,
              ...matchingDeptRules.map((r) => asPlainObject(r.metadata)),
              asPlainObject(explicitRuleForGrant?.metadata),
            ]

        const metadata = mergeMetadataRecords(
          [
            ...ruleMetadataSources,
            ...grantMetadataSources,
            {
              policySource: "explicit_grant",
              ...(explicitRuleForGrant?.version !== undefined
                ? { ruleVersion: explicitRuleForGrant.version }
                : {}),
            },
          ],
          { dropRuleTeams: isOutsideCollaborator },
        )

        entitlements.push(buildEntitlement(explicitTargetRole, metadata))
        continue
      }
    }

    // 3. Department rule
    if (matchingDeptRules.length > 0) {
      const primaryDeptRule = matchingDeptRules[0]
      const deptTargetRole = primaryDeptRule.target_role?.trim()
      if (deptTargetRole) {
        const metadata = mergeMetadataRecords([
          ...defaultMetaSources,
          ...matchingDeptRules.map((r) => asPlainObject(r.metadata)),
          {
            policySource: "department_rule",
            departmentRule: primaryDeptRule.subject_value,
            ruleVersion: primaryDeptRule.version,
          },
        ])
        entitlements.push(buildEntitlement(deptTargetRole, metadata))
        continue
      }
    }

    // 4. Default ('*') rule
    const defaultTargetRole = defaultRule?.target_role?.trim() || null
    if (defaultTargetRole) {
      const metadata = mergeMetadataRecords([
        asPlainObject(defaultRule?.metadata),
        {
          policySource: "default_rule",
          ...(defaultRule?.version !== undefined
            ? { ruleVersion: defaultRule.version }
            : {}),
        },
      ])
      entitlements.push(buildEntitlement(defaultTargetRole, metadata))
    }
  }

  return entitlements
}
