import type { AdapterId, DesiredEntitlement } from "./types"

export type GovernanceRole =
  | "head_of_it"
  | "president"
  | "vice_president"
  | "board_member"
  | "member"

export type ManagedPlatformId =
  | "github"
  | "vercel"
  | "vaultwarden"
  | "supabase"
  | "mailgun"
  | "plausible"
  | "google-workspace"
  | "tally"
  | "notion"
  | "whatsapp"
  | "ghost"
  | "pitch"

export const MANAGED_PLATFORM_IDS: readonly ManagedPlatformId[] = [
  "github",
  "vercel",
  "vaultwarden",
  "supabase",
  "mailgun",
  "plausible",
  "google-workspace",
  "tally",
  "notion",
  "whatsapp",
  "ghost",
  "pitch",
] as const

export const PROVISIONING_LEADERSHIP_ROLES: readonly GovernanceRole[] = [
  "head_of_it",
  "president",
  "vice_president",
] as const

export const GITHUB_POLICY_MEMBERS_TEAM = "members"
export const GITHUB_POLICY_BRAIN_REPOS = ["plugin", "board", "brain"] as const
export const VERCEL_VAULTWARDEN_ROLE = "vaultwarden_collection_member"
export const GOOGLE_WORKSPACE_ALL_MEMBERS_GROUP = "members@tum-blockchain.com"
export const GOOGLE_WORKSPACE_BOARD_GROUP = "board@tum-blockchain.com"
export const NOTION_POLICY_BOARD_GROUP_ROLE = "board_group"
export const NOTION_POLICY_TEAMSPACE_MEMBER_ROLE = "teamspace_member"

export const GOOGLE_WORKSPACE_DEPARTMENT_GROUPS: Readonly<
  Record<string, string>
> = {
  it: "it@tum-blockchain.com",
  "it&dev": "it@tum-blockchain.com",
  "it & dev": "it@tum-blockchain.com",
  "it & development": "it@tum-blockchain.com",
  "it and development": "it@tum-blockchain.com",
  marketing: "marketing@tum-blockchain.com",
  industry: "industry@tum-blockchain.com",
  "legal & finance": "legalfinance@tum-blockchain.com",
  "legal and finance": "legalfinance@tum-blockchain.com",
  legalfinance: "legalfinance@tum-blockchain.com",
  "external relations": "relations@tum-blockchain.com",
  "external affairs": "relations@tum-blockchain.com",
  external: "relations@tum-blockchain.com",
  relations: "relations@tum-blockchain.com",
  research: "research@tum-blockchain.com",
  "web3 talents": "web3talents@tum-blockchain.com",
  web3talents: "web3talents@tum-blockchain.com",
}

export interface PolicyMember {
  id: number
  email?: string | null
  "TBC Email"?: string | null
  "University Email"?: string | null
  status?: string | null
  Status?: string | null
  role?: string | null
  Role?: string | null
  department?: string | null
  Department?: string | null
  githubUsername?: string | null
  GitHub?: string | null
}

export interface GitHubRepoGrant {
  repo: string
  permission?: "pull" | "triage" | "push" | "maintain" | "admin"
}

export interface ExplicitAccessGrant {
  memberId: number
  platformId: AdapterId
  role?: string
  active?: boolean
  expiresAt?: string | null
  grantedByMemberId?: number
  reason?: string
  metadata?: Record<string, unknown>
}

export interface EvaluateEntitlementsOptions {
  now?: () => Date
}

function normalizeText(value: string | null | undefined): string {
  return typeof value === "string" ? value.trim().toLowerCase() : ""
}

function isItDepartment(value: string | null | undefined): boolean {
  const normalized = normalizeText(value)
  if (!normalized) {
    return false
  }
  return (
    normalized === "it" ||
    normalized === "it&dev" ||
    normalized === "it & dev" ||
    normalized === "it & development" ||
    normalized === "it and development"
  )
}

export function normalizeGitHubHandle(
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

/** The member column a platform's email identifier comes from. */
export function memberEmailField(platformId: string): "University Email" | "TBC Email" {
  return platformId === "notion" ? "University Email" : "TBC Email"
}

/**
 * Email the member uses on a platform. Notion needs a university address: without
 * one the result is empty and the member has no access. Every other platform uses
 * the club address.
 */
export function resolveMemberEmail(
  member: PolicyMember,
  platformId: string,
): string {
  if (memberEmailField(platformId) === "University Email") {
    return member["University Email"]?.trim() ?? ""
  }
  const raw = member.email ?? member["TBC Email"] ?? ""
  return typeof raw === "string" ? raw.trim() : ""
}

function splitMemberDepartments(member: PolicyMember): string[] {
  const raw = member.Department ?? member.department ?? ""
  if (typeof raw !== "string" || !raw.trim()) {
    return []
  }
  return raw
    .split(/[,;/]/)
    .map((part) => part.trim())
    .filter(Boolean)
}

export function isActivePolicyMember(
  member: PolicyMember | null | undefined,
): boolean {
  if (!member) {
    return false
  }
  const status = normalizeText(member.status ?? member.Status)
  return status === "active"
}

export function isAdvisorMember(
  member: PolicyMember | null | undefined,
): boolean {
  if (!member) {
    return false
  }
  const status = normalizeText(member.status ?? member.Status)
  return status.includes("advisor") || status.includes("advisory")
}

export function resolveDepartmentGoogleGroups(member: PolicyMember): string[] {
  const groups: string[] = []
  for (const dept of splitMemberDepartments(member)) {
    const mapped = GOOGLE_WORKSPACE_DEPARTMENT_GROUPS[normalizeText(dept)]
    if (mapped) {
      groups.push(mapped)
    }
  }
  return dedupeStrings(groups)
}

/**
 * Governance role from the board-managed `Role` and `Department` columns.
 * Must match `public.can_manage_access_provisioning()`. Do not add fields that
 * members can edit on their own profile.
 */
export function resolveGovernanceRole(
  member: PolicyMember | null | undefined,
): GovernanceRole {
  if (!member || normalizeText(member.Role ?? member.role) !== "board member") {
    return "member"
  }

  const department = member.Department ?? member.department
  if (normalizeText(department) === "president") {
    return "president"
  }
  if (normalizeText(department) === "vice president") {
    return "vice_president"
  }
  return isItDepartment(department) ? "head_of_it" : "board_member"
}

export function isLeadershipRole(role: GovernanceRole): boolean {
  return (
    role === "head_of_it" || role === "president" || role === "vice_president"
  )
}

export function isBoardOrLeadershipRole(role: GovernanceRole): boolean {
  return isLeadershipRole(role) || role === "board_member"
}

/**
 * Head of IT, President, and Vice President (when Active) have club-wide
 * access provisioning authority across all platforms.
 */
export function canManageAccessProvisioning(
  member: PolicyMember | null | undefined,
): boolean {
  if (!isActivePolicyMember(member)) {
    return false
  }
  return isLeadershipRole(resolveGovernanceRole(member))
}

/**
 * Checks whether `actor` may grant access on `platformId`.
 * Head of IT, President, and Vice President can grant/revoke across all
 * platforms (including Mailgun, even though only Head of IT receives automatic
 * default Mailgun access).
 */
export function canGrantPlatformAccess(
  actor: PolicyMember | null | undefined,
  platformId: AdapterId,
): boolean {
  if (!platformId || !platformId.trim()) {
    return false
  }
  return canManageAccessProvisioning(actor)
}

export function canRevokePlatformAccess(
  actor: PolicyMember | null | undefined,
  platformId: AdapterId,
): boolean {
  return canGrantPlatformAccess(actor, platformId)
}

function isGrantActive(grant: ExplicitAccessGrant, nowMs: number): boolean {
  if (grant.active === false) {
    return false
  }
  if (typeof grant.expiresAt === "string" && grant.expiresAt.trim()) {
    const parsed = Date.parse(grant.expiresAt)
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

function mergeGrantMetadata(
  grants: readonly ExplicitAccessGrant[],
): Record<string, unknown> {
  const merged: Record<string, unknown> = {}
  const teams: string[] = []
  const collections: string[] = []
  const groups: string[] = []
  const teamspaces: string[] = []
  const repoGrants: GitHubRepoGrant[] = []

  for (const grant of grants) {
    if (!grant.metadata) {
      continue
    }
    Object.assign(merged, grant.metadata)
    teams.push(...extractStringArray(grant.metadata.teams))
    collections.push(...extractStringArray(grant.metadata.collections))
    groups.push(...extractStringArray(grant.metadata.groups))
    teamspaces.push(...extractStringArray(grant.metadata.teamspaces))
    repoGrants.push(...extractRepoGrants(grant.metadata.repoGrants))
  }

  if (teams.length > 0) {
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

function selectGitHubGrantRole(grants: readonly ExplicitAccessGrant[]): string {
  const roles = grants.map((g) => normalizeText(g.role) || "member")
  if (roles.includes("admin")) {
    return "admin"
  }
  if (roles.includes("member")) {
    return "member"
  }
  if (roles.includes("outside_collaborator")) {
    return "outside_collaborator"
  }
  return grants[grants.length - 1]?.role?.trim() || "member"
}

export function evaluateDesiredEntitlements(
  members: readonly PolicyMember[],
  explicitGrants: readonly ExplicitAccessGrant[],
  platformId: AdapterId,
  options: EvaluateEntitlementsOptions = {},
): DesiredEntitlement[] {
  const nowMs = (options.now ?? (() => new Date()))().getTime()
  const normalizedPlatform = platformId.trim().toLowerCase()

  const grantsByMemberId = new Map<number, ExplicitAccessGrant[]>()
  for (const grant of explicitGrants) {
    if (grant.platformId.trim().toLowerCase() !== normalizedPlatform) {
      continue
    }
    if (!isGrantActive(grant, nowMs)) {
      continue
    }
    const existing = grantsByMemberId.get(grant.memberId) ?? []
    existing.push(grant)
    grantsByMemberId.set(grant.memberId, existing)
  }

  const entitlements: DesiredEntitlement[] = []

  for (const member of members) {
    const isActive = isActivePolicyMember(member)
    const isAdvisor = isAdvisorMember(member)
    const memberGrants = grantsByMemberId.get(member.id) ?? []
    const hasExplicitGrant = memberGrants.length > 0
    const email = resolveMemberEmail(member, normalizedPlatform)
    const mergedMeta = mergeGrantMetadata(memberGrants)
    const latestGrant = memberGrants[memberGrants.length - 1]

    // Google Workspace exception: Advisory-board department advisors keep ONLY
    // their respective department Google Group(s) (never members@ or board@).
    if (!isActive) {
      if (normalizedPlatform === "google-workspace" && isAdvisor) {
        const advisorGroups = dedupeStrings([
          ...resolveDepartmentGoogleGroups(member),
          ...extractStringArray(mergedMeta.groups),
        ]).filter(
          (group) =>
            normalizeText(group) !==
              normalizeText(GOOGLE_WORKSPACE_ALL_MEMBERS_GROUP) &&
            normalizeText(group) !==
              normalizeText(GOOGLE_WORKSPACE_BOARD_GROUP),
        )
        if (advisorGroups.length > 0) {
          entitlements.push({
            memberId: member.id,
            email,
            targetRole: "MEMBER",
            metadata: {
              ...mergedMeta,
              groups: advisorGroups,
              preserveUserAccounts: true,
              policySource: "department_advisor",
            },
          })
        }
      }
      // Tally: advisors keep the same access as active members.
      if (normalizedPlatform === "tally" && isAdvisor) {
        entitlements.push({
          memberId: member.id,
          email,
          targetRole: "member",
          metadata: { ...mergedMeta, policySource: "advisor" },
        })
      }
      // Notion: advisors stay in the workspace with their department teamspaces.
      if (normalizedPlatform === "notion" && isAdvisor) {
        entitlements.push({
          memberId: member.id,
          email,
          targetRole: NOTION_POLICY_TEAMSPACE_MEMBER_ROLE,
          metadata: {
            ...mergedMeta,
            teamspaces: dedupeStrings(splitMemberDepartments(member)),
            policySource: "advisor",
          },
        })
      }
      // All other non-active members (Passive / Left / Kicked out / Alumni / Honorary)
      // ALWAYS evaluate to zero entitlements.
      continue
    }

    const govRole = resolveGovernanceRole(member)
    const isLeadership = isLeadershipRole(govRole)
    const isBoard = isBoardOrLeadershipRole(govRole)

    switch (normalizedPlatform) {
      case "github": {
        const externalHandle = normalizeGitHubHandle(
          member.githubUsername ?? member.GitHub,
        )

        if (isLeadership) {
          entitlements.push({
            memberId: member.id,
            email,
            externalHandle,
            targetRole: "admin",
            metadata: {
              ...mergedMeta,
              governanceRole: govRole,
              policySource: "leadership",
            },
          })
          break
        }

        if (!hasExplicitGrant) {
          break
        }

        const targetRole = selectGitHubGrantRole(memberGrants)
        if (targetRole === "outside_collaborator") {
          // Brain users / external repo collaborators: never added to org or `members` team.
          const outsideMeta: Record<string, unknown> = {
            ...mergedMeta,
            policySource: "explicit_grant",
          }
          delete outsideMeta.teams
          entitlements.push({
            memberId: member.id,
            email,
            externalHandle,
            targetRole: "outside_collaborator",
            metadata: outsideMeta,
          })
          break
        }

        const extraTeams = extractStringArray(mergedMeta.teams)
        const skipMembersTeam = mergedMeta.skipMembersTeam === true
        const teams = skipMembersTeam
          ? dedupeStrings(extraTeams)
          : dedupeStrings([GITHUB_POLICY_MEMBERS_TEAM, ...extraTeams])

        entitlements.push({
          memberId: member.id,
          email,
          externalHandle,
          targetRole,
          metadata: {
            ...mergedMeta,
            ...(teams.length > 0 ? { teams } : {}),
            policySource: "explicit_grant",
          },
        })
        break
      }

      case "vercel": {
        // 1 Pro seat (`it@tum-blockchain.com`) shared via Vaultwarden Vercel collection.
        if (!isLeadership && !hasExplicitGrant) {
          break
        }
        entitlements.push({
          memberId: member.id,
          email,
          targetRole: VERCEL_VAULTWARDEN_ROLE,
          metadata: {
            ...mergedMeta,
            backedBy: "vaultwarden",
            collection: "vercel",
            ...(isLeadership ? { governanceRole: govRole } : {}),
            policySource: isLeadership ? "leadership" : "explicit_grant",
          },
        })
        break
      }

      case "vaultwarden": {
        if (isLeadership) {
          entitlements.push({
            memberId: member.id,
            email,
            targetRole: "admin",
            metadata: {
              ...mergedMeta,
              governanceRole: govRole,
              policySource: "leadership",
            },
          })
          break
        }

        if (!hasExplicitGrant) {
          break
        }

        const collections = extractStringArray(mergedMeta.collections)
        entitlements.push({
          memberId: member.id,
          email,
          targetRole: latestGrant?.role?.trim() || "user",
          metadata: {
            ...mergedMeta,
            collections,
            policySource: "explicit_grant",
          },
        })
        break
      }

      case "supabase": {
        if (isLeadership) {
          entitlements.push({
            memberId: member.id,
            email,
            targetRole: "Administrator",
            metadata: {
              ...mergedMeta,
              governanceRole: govRole,
              policySource: "leadership",
            },
          })
          break
        }

        if (!hasExplicitGrant) {
          break
        }

        entitlements.push({
          memberId: member.id,
          email,
          targetRole: latestGrant?.role?.trim() || "Developer",
          metadata: {
            ...mergedMeta,
            policySource: "explicit_grant",
          },
        })
        break
      }

      case "mailgun": {
        // ONLY Head of IT receives automatic default Mailgun access.
        // President & VP can grant Mailgun access to others (via canGrantPlatformAccess),
        // and only receive Mailgun access themselves if explicitly granted.
        if (govRole === "head_of_it") {
          entitlements.push({
            memberId: member.id,
            email,
            targetRole: "admin",
            metadata: {
              ...mergedMeta,
              governanceRole: govRole,
              policySource: "leadership",
            },
          })
          break
        }

        if (!hasExplicitGrant) {
          break
        }

        entitlements.push({
          memberId: member.id,
          email,
          targetRole: latestGrant?.role?.trim() || "developer",
          metadata: {
            ...mergedMeta,
            policySource: "explicit_grant",
          },
        })
        break
      }

      case "plausible": {
        if (isLeadership) {
          entitlements.push({
            memberId: member.id,
            email,
            targetRole: "admin",
            metadata: {
              ...mergedMeta,
              governanceRole: govRole,
              policySource: "leadership",
            },
          })
          break
        }

        if (!hasExplicitGrant) {
          break
        }

        entitlements.push({
          memberId: member.id,
          email,
          targetRole: latestGrant?.role?.trim() || "viewer",
          metadata: {
            ...mergedMeta,
            policySource: "explicit_grant",
          },
        })
        break
      }

      case "google-workspace": {
        // Every active member gets Shared Drives & Calendars via members@tum-blockchain.com,
        // plus their active department group(s), plus board@tum-blockchain.com for Board/Leadership.
        // Email accounts are preserved on offboarding while preserveUserAccounts = true.
        const groups = dedupeStrings([
          GOOGLE_WORKSPACE_ALL_MEMBERS_GROUP,
          ...resolveDepartmentGoogleGroups(member),
          ...(isBoard ? [GOOGLE_WORKSPACE_BOARD_GROUP] : []),
          ...extractStringArray(mergedMeta.groups),
        ])

        entitlements.push({
          memberId: member.id,
          email,
          targetRole: latestGrant?.role?.trim() || "MEMBER",
          metadata: {
            ...mergedMeta,
            groups,
            preserveUserAccounts: true,
            ...(isBoard ? { governanceRole: govRole } : {}),
            policySource: isBoard
              ? "board_and_active_member"
              : "active_member_groups",
          },
        })
        break
      }

      case "notion": {
        // Board members (including Head of IT, President, Vice President) get the Board group
        // with workspace-wide access. Every other active member gets individual teamspaces:
        // the ones in their grant, otherwise their department's.
        if (isBoard) {
          entitlements.push({
            memberId: member.id,
            email,
            targetRole: NOTION_POLICY_BOARD_GROUP_ROLE,
            metadata: {
              ...mergedMeta,
              governanceRole: govRole,
              policySource: isLeadership ? "leadership" : "board_member",
            },
          })
          break
        }

        const explicitTeamspaces = extractStringArray(mergedMeta.teamspaces)
        const teamspaces =
          explicitTeamspaces.length > 0
            ? dedupeStrings(explicitTeamspaces)
            : dedupeStrings(splitMemberDepartments(member))

        entitlements.push({
          memberId: member.id,
          email,
          targetRole:
            latestGrant?.role?.trim() || NOTION_POLICY_TEAMSPACE_MEMBER_ROLE,
          metadata: {
            ...mergedMeta,
            teamspaces,
            policySource: hasExplicitGrant ? "explicit_grant" : "active_member",
          },
        })
        break
      }

      case "tally": {
        if (isLeadership) {
          entitlements.push({
            memberId: member.id,
            email,
            targetRole: "admin",
            metadata: {
              ...mergedMeta,
              governanceRole: govRole,
              policySource: "leadership",
            },
          })
          break
        }

        // Every active member has Tally access; a grant can only change the role.
        entitlements.push({
          memberId: member.id,
          email,
          targetRole: latestGrant?.role?.trim() || "member",
          metadata: {
            ...mergedMeta,
            policySource: hasExplicitGrant ? "explicit_grant" : "active_member",
          },
        })
        break
      }

      case "whatsapp": {
        if (isLeadership) {
          entitlements.push({
            memberId: member.id,
            email,
            targetRole: "admin",
            metadata: {
              ...mergedMeta,
              governanceRole: govRole,
              policySource: "leadership",
            },
          })
          break
        }

        if (!hasExplicitGrant) {
          break
        }

        entitlements.push({
          memberId: member.id,
          email,
          targetRole: latestGrant?.role?.trim() || "community_member",
          metadata: {
            ...mergedMeta,
            policySource: "explicit_grant",
          },
        })
        break
      }

      case "ghost": {
        if (isLeadership) {
          entitlements.push({
            memberId: member.id,
            email,
            targetRole: "admin",
            metadata: {
              ...mergedMeta,
              governanceRole: govRole,
              policySource: "leadership",
            },
          })
          break
        }

        if (!hasExplicitGrant) {
          break
        }

        entitlements.push({
          memberId: member.id,
          email,
          targetRole: latestGrant?.role?.trim() || "author",
          metadata: {
            ...mergedMeta,
            policySource: "explicit_grant",
          },
        })
        break
      }

      case "pitch": {
        // Members automatically get Pitch access by signing in with their TBC Gmail.
        entitlements.push({
          memberId: member.id,
          email,
          targetRole: isLeadership
            ? "admin"
            : latestGrant?.role?.trim() || "member",
          metadata: {
            ...mergedMeta,
            accessModel: "google_sso",
            ...(isLeadership ? { governanceRole: govRole } : {}),
            policySource: isLeadership
              ? "leadership"
              : hasExplicitGrant
                ? "explicit_grant"
                : "active_member",
          },
        })
        break
      }

      default: {
        // Unknown / future platforms default to NONE unless explicitly granted.
        if (!hasExplicitGrant) {
          break
        }

        entitlements.push({
          memberId: member.id,
          email,
          targetRole: latestGrant?.role?.trim() || "member",
          metadata: {
            ...mergedMeta,
            policySource: "explicit_grant",
          },
        })
        break
      }
    }
  }

  return entitlements
}

export function evaluateAllPlatformEntitlements(
  members: readonly PolicyMember[],
  explicitGrants: readonly ExplicitAccessGrant[],
  platformIds: readonly AdapterId[] = MANAGED_PLATFORM_IDS,
  options: EvaluateEntitlementsOptions = {},
): Record<AdapterId, DesiredEntitlement[]> {
  const result: Record<AdapterId, DesiredEntitlement[]> = {}
  for (const platformId of platformIds) {
    result[platformId] = evaluateDesiredEntitlements(
      members,
      explicitGrants,
      platformId,
      options,
    )
  }
  return result
}

/** Every value of `members_main."Status"`, in the order the rulebook shows them. */
export const MEMBER_STATUSES = [
  "Active",
  "Passive",
  "Honorary",
  "Alumni",
  "Advisor",
  "Left",
  "Kicked out",
] as const

export type MemberStatusValue = (typeof MEMBER_STATUSES)[number]

/**
 * The member's status as one of MEMBER_STATUSES, or null when the column is empty
 * or holds something else. "Advisory" and "Advisor (…)" count as Advisor.
 */
export function resolveMemberStatus(
  member: PolicyMember | null | undefined,
): MemberStatusValue | null {
  const status = normalizeText(member?.status ?? member?.Status)
  if (!status) return null
  const exact = MEMBER_STATUSES.find((value) => value.toLowerCase() === status)
  if (exact) return exact
  if (status.includes("advisor") || status.includes("advisory")) return "Advisor"
  return null
}

/** `head_of_<department>` for the board seat a department head holds, e.g. `head_of_marketing`. */
export function headPositionForDepartment(department: string): string | null {
  if (isItDepartment(department)) return "head_of_it"
  const slug = normalizeText(department)
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
  return slug ? `head_of_${slug}` : null
}

/**
 * The seat a board member holds: `president`, `vice_president` or `head_of_<department>`.
 * Null for everyone else, and for a board member without a department. Like
 * resolveGovernanceRole, it reads only the board-managed `Role` and `Department`.
 */
export function resolveBoardPosition(
  member: PolicyMember | null | undefined,
): string | null {
  const role = resolveGovernanceRole(member)
  if (role === "member") return null
  if (role === "president" || role === "vice_president" || role === "head_of_it") return role
  const department = member?.Department ?? member?.department
  return typeof department === "string" && department.trim()
    ? headPositionForDepartment(department)
    : null
}
