import 'server-only'

import { withAbortSignal } from '../../abort'
import { computeAccessDiff, normalizeIdentifier } from '../../diff'
import type {
  AdapterRole,
  AccessAdapter,
  AccessDiff,
  AccessDiffItem,
  ActualAccessRecord,
  AdapterContext,
  AdapterHealthCheckResult,
  DesiredEntitlement,
  ProvisioningResult,
  SecretRequirement,
} from '../../types'
import { createGitHubClient, GitHubApiError, parseNextLink, signGitHubAppJwt } from './client'
import type {
  GitHubAppCredentials,
  GitHubClient,
  GitHubFetchLike,
  GitHubInvitation,
  GitHubRepoPermission,
} from './client'

export { createGitHubClient, GitHubApiError, parseNextLink, signGitHubAppJwt }
export type { GitHubAppCredentials, GitHubClient, GitHubFetchLike, GitHubRepoPermission }

const GITHUB_ADAPTER_ID = 'github'
export const GITHUB_BRAIN_REPOS = ['plugin', 'board', 'brain'] as const
export const GITHUB_MEMBERS_TEAM_SLUG = 'members'

export interface GitHubRepoGrant {
  repo: string
  permission: GitHubRepoPermission
}

const GITHUB_SECRET_NAMES = {
  appId: 'github.app_id',
  appInstallationId: 'github.app_installation_id',
  appPrivateKey: 'github.app_private_key',
  org: 'github.org',
  /** Comma- or newline-separated logins that are never removed. Revokes refuse to run without it. */
  protectedLogins: 'github.protected_logins',
} as const

const GITHUB_REQUIRED_SECRETS: readonly SecretRequirement[] = [
  {
    name: GITHUB_SECRET_NAMES.appId,
    description: 'Org-owned GitHub App ID',
    envVar: 'GITHUB_APP_ID',
    required: true,
  },
  {
    name: GITHUB_SECRET_NAMES.appInstallationId,
    description: 'GitHub App Installation ID for the TBC organization',
    envVar: 'GITHUB_APP_INSTALLATION_ID',
    required: true,
  },
  {
    name: GITHUB_SECRET_NAMES.appPrivateKey,
    description: 'PEM-encoded RSA private key for the org-owned GitHub App',
    envVar: 'GITHUB_APP_PRIVATE_KEY',
    required: true,
  },
  {
    name: GITHUB_SECRET_NAMES.org,
    description: 'Target GitHub Organization slug',
    envVar: 'GITHUB_ORG',
    required: true,
  },
  {
    name: GITHUB_SECRET_NAMES.protectedLogins,
    description:
      'Logins that are never removed (break-glass and owner accounts). Comma- or newline-separated. Without it, every revoke is refused.',
    required: false,
  },
]

const DEFAULT_PROTECTED_ROLES = ['admin'] as const
const VALID_REPO_PERMISSIONS = new Set<GitHubRepoPermission>(['pull', 'triage', 'push', 'maintain', 'admin'])

export interface GitHubAdapterOptions {
  fetchFn?: GitHubFetchLike
  apiBaseUrl?: string
  apiVersion?: string
  membersTeamSlug?: string
  addAdminsToMembersTeam?: boolean
  includeOutsideCollaborators?: boolean
  protectedIdentifiers?: readonly string[]
  protectedRoles?: readonly string[]
  bulkRevokeApprovalThreshold?: number
  now?: () => Date
  jwtTtlSeconds?: number
}

function normalizeRole(role?: string): string {
  return typeof role === 'string' ? role.trim().toLowerCase() : ''
}

function normalizeInvitationRole(invitation: GitHubInvitation): string {
  const normalized = normalizeRole(invitation.role ?? undefined)
  if (!normalized || normalized === 'direct_member' || normalized === 'member') {
    return 'member'
  }
  if (normalized === 'admin') {
    return 'admin'
  }
  return normalized
}

// Mirrors parseDesiredGitHubRole. "admin" is an organization owner.
const GITHUB_ROLES: readonly AdapterRole[] = [
  { id: 'member', label: 'Member', privileged: false },
  { id: 'outside_collaborator', label: 'Outside collaborator', privileged: false },
  { id: 'admin', label: 'admin / owner (removal is manual)', privileged: true },
]

type DesiredGitHubRole = 'member' | 'admin' | 'outside_collaborator'

function parseDesiredGitHubRole(desiredRole?: string): DesiredGitHubRole | null {
  const normalized = normalizeRole(desiredRole)
  if (!normalized || normalized === 'member') {
    return 'member'
  }
  if (normalized === 'admin') {
    return 'admin'
  }
  if (normalized === 'outside_collaborator') {
    return 'outside_collaborator'
  }
  return null
}

function parseRepoPermission(value: unknown, fallback: GitHubRepoPermission = 'push'): GitHubRepoPermission {
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase() as GitHubRepoPermission
    if (VALID_REPO_PERMISSIONS.has(normalized)) {
      return normalized
    }
  }
  return fallback
}

function extractTeamSlugs(metadata?: Record<string, unknown>): string[] {
  if (!metadata || !Array.isArray(metadata.teams)) {
    return []
  }
  const seen = new Set<string>()
  const slugs: string[] = []
  for (const entry of metadata.teams) {
    if (typeof entry !== 'string') {
      continue
    }
    const slug = entry.trim()
    const key = slug.toLowerCase()
    if (slug && !seen.has(key)) {
      seen.add(key)
      slugs.push(slug)
    }
  }
  return slugs
}

function extractTeamRole(metadata?: Record<string, unknown>): 'member' | 'maintainer' {
  const raw = metadata?.teamRole
  return typeof raw === 'string' && raw.trim().toLowerCase() === 'maintainer' ? 'maintainer' : 'member'
}

function extractRepoGrants(metadata?: Record<string, unknown>): GitHubRepoGrant[] {
  if (!metadata) {
    return []
  }
  const defaultPermission = parseRepoPermission(metadata.repoPermission, 'push')
  const seen = new Set<string>()
  const grants: GitHubRepoGrant[] = []

  const pushEntry = (entry: unknown) => {
    if (typeof entry === 'string') {
      const repo = entry.trim()
      const key = repo.toLowerCase()
      if (repo && !seen.has(key)) {
        seen.add(key)
        grants.push({ repo, permission: defaultPermission })
      }
      return
    }
    if (entry && typeof entry === 'object') {
      const record = entry as { repo?: unknown; permission?: unknown }
      if (typeof record.repo === 'string') {
        const repo = record.repo.trim()
        const key = repo.toLowerCase()
        if (repo && !seen.has(key)) {
          seen.add(key)
          grants.push({
            repo,
            permission: parseRepoPermission(record.permission, defaultPermission),
          })
        }
      }
    }
  }

  if (Array.isArray(metadata.repoGrants)) {
    for (const entry of metadata.repoGrants) {
      pushEntry(entry)
    }
  }
  if (Array.isArray(metadata.repos)) {
    for (const entry of metadata.repos) {
      pushEntry(entry)
    }
  }

  return grants
}

function extractRepoRevokes(metadata?: Record<string, unknown>, includeGrantFallbacks = false): string[] {
  if (!metadata) {
    return []
  }
  const seen = new Set<string>()
  const repos: string[] = []

  const pushEntry = (entry: unknown) => {
    if (typeof entry === 'string') {
      const repo = entry.trim()
      const key = repo.toLowerCase()
      if (repo && !seen.has(key)) {
        seen.add(key)
        repos.push(repo)
      }
      return
    }
    if (entry && typeof entry === 'object') {
      const record = entry as { repo?: unknown }
      if (typeof record.repo === 'string') {
        const repo = record.repo.trim()
        const key = repo.toLowerCase()
        if (repo && !seen.has(key)) {
          seen.add(key)
          repos.push(repo)
        }
      }
    }
  }

  if (Array.isArray(metadata.repoRevokes)) {
    for (const entry of metadata.repoRevokes) {
      pushEntry(entry)
    }
  }

  if (includeGrantFallbacks && repos.length === 0) {
    if (Array.isArray(metadata.repos)) {
      for (const entry of metadata.repos) {
        pushEntry(entry)
      }
    }
    if (Array.isArray(metadata.repoGrants)) {
      for (const entry of metadata.repoGrants) {
        pushEntry(entry)
      }
    }
  }

  return repos
}

function formatErrorDetails(err: unknown): string {
  if (err instanceof GitHubApiError) {
    return err.message
  }
  if (err instanceof Error) {
    return err.message
  }
  return String(err)
}

async function resolveGitHubCredentials(ctx: AdapterContext): Promise<GitHubAppCredentials> {
  const [appId, installationId, privateKey, org] = await Promise.all([
    ctx.secrets.requireSecret(GITHUB_SECRET_NAMES.appId, 'GITHUB_APP_ID'),
    ctx.secrets.requireSecret(GITHUB_SECRET_NAMES.appInstallationId, 'GITHUB_APP_INSTALLATION_ID'),
    ctx.secrets.requireSecret(GITHUB_SECRET_NAMES.appPrivateKey, 'GITHUB_APP_PRIVATE_KEY'),
    ctx.secrets.requireSecret(GITHUB_SECRET_NAMES.org, 'GITHUB_ORG'),
  ])

  return { appId, installationId, privateKey, org }
}

/**
 * Logins from the vault secret `github.protected_logins`, or null when the secret
 * is missing or blank. An empty list is treated as missing on purpose: a revoke
 * must never run because someone forgot to fill in the break-glass accounts.
 */
async function resolveProtectedLogins(ctx: AdapterContext): Promise<string[] | null> {
  const raw = await ctx.secrets.getSecret(GITHUB_SECRET_NAMES.protectedLogins)
  const logins = (raw ?? '')
    .split(/[\s,]+/)
    .map(normalizeIdentifier)
    .filter(Boolean)
  return logins.length > 0 ? logins : null
}

export function createGitHubAdapter(options: GitHubAdapterOptions = {}): AccessAdapter {
  const protectedIdentifiers = options.protectedIdentifiers ?? []
  const protectedRoles = options.protectedRoles ?? DEFAULT_PROTECTED_ROLES
  const membersTeamSlug =
    options.membersTeamSlug !== undefined ? options.membersTeamSlug.trim() : GITHUB_MEMBERS_TEAM_SLUG
  const addAdminsToMembersTeam = options.addAdminsToMembersTeam ?? false
  const includeOutsideCollaborators = options.includeOutsideCollaborators ?? false
  const now = options.now ?? (() => new Date())

  const baseFetch: GitHubFetchLike = options.fetchFn ?? ((input, init) => globalThis.fetch(input, init))
  const buildClient = (credentials: GitHubAppCredentials, signal?: AbortSignal): GitHubClient =>
    createGitHubClient(credentials, {
      fetchFn: withAbortSignal(baseFetch, signal),
      apiBaseUrl: options.apiBaseUrl,
      apiVersion: options.apiVersion,
      now: () => now().getTime(),
      jwtTtlSeconds: options.jwtTtlSeconds,
    })

  const buildTeamSlugsToSync = (role: 'member' | 'admin', metadata?: Record<string, unknown>): string[] => {
    const skipMembersTeam = metadata?.skipMembersTeam === true
    const shouldIncludeMembersTeam =
      Boolean(membersTeamSlug) &&
      !skipMembersTeam &&
      (role === 'member' || (role === 'admin' && addAdminsToMembersTeam))

    const seen = new Set<string>()
    const slugs: string[] = []
    if (shouldIncludeMembersTeam) {
      seen.add(membersTeamSlug.toLowerCase())
      slugs.push(membersTeamSlug)
    }
    for (const slug of extractTeamSlugs(metadata)) {
      const key = slug.toLowerCase()
      if (!seen.has(key)) {
        seen.add(key)
        slugs.push(slug)
      }
    }
    return slugs
  }

  const adapter: AccessAdapter = {
    id: GITHUB_ADAPTER_ID,
    displayName: 'GitHub Organization',
    mode: 'automated',
    identityKey: 'externalHandle',
    requiredSecrets: GITHUB_REQUIRED_SECRETS,
    roles: GITHUB_ROLES,
    ruleMetadataLists: ['teams'],

    async listResources(ctx, resourceOptions = {}) {
      const credentials = await resolveGitHubCredentials(ctx)
      const client = buildClient(credentials, ctx.signal)
      const teams = await client.listTeams()
      const resources = []
      for (const team of teams) {
        if (!team.slug?.trim()) continue
        const members = resourceOptions.includeMembers ? await client.listTeamMembers(team.slug) : undefined
        resources.push({
          key: team.slug.trim(),
          name: team.name ?? null,
          description: team.description?.trim() || null,
          memberCount: members ? members.length : null,
          ...(members
            ? {
                members: members
                  .filter((member) => member.login)
                  .map((member) => ({ identifier: normalizeIdentifier(member.login) })),
              }
            : {}),
        })
      }
      return { kind: 'team' as const, resources }
    },
    capabilities: {
      canList: true,
      canGrant: true,
      canRevoke: true,
      canUpdateRole: true,
      supportsDryRun: true,
    },

    async listAccess(ctx: AdapterContext): Promise<ActualAccessRecord[]> {
      const credentials = await resolveGitHubCredentials(ctx)
      const client = buildClient(credentials, ctx.signal)

      const [members, adminMembers, invitations, membersTeamMembers, outsideCollaborators] = await Promise.all([
        client.listOrgMembers(),
        client.listOrgMembers('admin'),
        client.listOrgInvitations(),
        membersTeamSlug
          ? client.listTeamMembers(membersTeamSlug).catch((err: unknown) => {
              ctx.logger?.warn(
                `Failed to list GitHub team "${membersTeamSlug}" members; continuing without members-team enrichment`,
                {
                  adapterId: GITHUB_ADAPTER_ID,
                  org: credentials.org,
                  teamSlug: membersTeamSlug,
                  error: formatErrorDetails(err),
                },
              )
              return null
            })
          : Promise.resolve(null),
        includeOutsideCollaborators ? client.listOutsideCollaborators() : Promise.resolve(null),
      ])

      const adminLogins = new Set(
        adminMembers
          .map((member) => member.login?.trim().toLowerCase())
          .filter((login): login is string => Boolean(login)),
      )

      const membersTeamLogins = membersTeamMembers
        ? new Set(
            membersTeamMembers
              .map((member) => member.login?.trim().toLowerCase())
              .filter((login): login is string => Boolean(login)),
          )
        : null

      const records: ActualAccessRecord[] = []
      const seenHandles = new Set<string>()

      for (const member of members) {
        const login = member.login?.trim()
        if (!login) {
          continue
        }
        const normalizedLogin = login.toLowerCase()
        seenHandles.add(normalizedLogin)

        const rawRecord: Record<string, unknown> = {
          ...(member as unknown as Record<string, unknown>),
          ...(membersTeamLogins !== null ? { inMembersTeam: membersTeamLogins.has(normalizedLogin) } : {}),
        }

        records.push({
          externalId: String(member.id ?? login),
          externalHandle: login,
          role: adminLogins.has(normalizedLogin) ? 'admin' : 'member',
          status: 'active',
          raw: rawRecord,
        })
      }

      for (const invitation of invitations) {
        const login =
          typeof invitation.login === 'string' && invitation.login.trim() ? invitation.login.trim() : undefined
        const email =
          typeof invitation.email === 'string' && invitation.email.trim() ? invitation.email.trim() : undefined

        if (login && seenHandles.has(login.toLowerCase())) {
          continue
        }

        if (login) {
          seenHandles.add(login.toLowerCase())
        }

        records.push({
          externalId: String(invitation.id),
          ...(email ? { email } : {}),
          ...(login ? { externalHandle: login } : {}),
          role: normalizeInvitationRole(invitation),
          status: 'pending_invite',
          raw: invitation as unknown as Record<string, unknown>,
        })
      }

      if (outsideCollaborators) {
        for (const collaborator of outsideCollaborators) {
          const login = collaborator.login?.trim()
          if (!login) {
            continue
          }
          const normalizedLogin = login.toLowerCase()
          if (seenHandles.has(normalizedLogin)) {
            continue
          }
          seenHandles.add(normalizedLogin)

          records.push({
            externalId: String(collaborator.id ?? login),
            externalHandle: login,
            role: 'outside_collaborator',
            status: 'active',
            raw: {
              ...(collaborator as unknown as Record<string, unknown>),
              outsideCollaborator: true,
            },
          })
        }
      }

      ctx.logger?.info('Listed GitHub organization access', {
        adapterId: GITHUB_ADAPTER_ID,
        org: credentials.org,
        activeCount: members.length,
        adminCount: adminLogins.size,
        membersTeamCount: membersTeamLogins?.size ?? null,
        pendingInvitesCount: invitations.length,
        outsideCollaboratorsCount: outsideCollaborators?.length ?? 0,
      })

      return records
    },

    async dryRunDiff(desired: DesiredEntitlement[], ctx: AdapterContext): Promise<AccessDiff> {
      const [actual, protectedLogins] = await Promise.all([adapter.listAccess(ctx), resolveProtectedLogins(ctx)])
      return computeAccessDiff({
        adapterId: GITHUB_ADAPTER_ID,
        identityKey: adapter.identityKey,
        desired,
        actual,
        protectedIdentifiers: [...protectedIdentifiers, ...(protectedLogins ?? [])],
        protectedRoles,
        bulkRevokeApprovalThreshold: options.bulkRevokeApprovalThreshold,
        now,
        requiresApproval: (item: AccessDiffItem) =>
          normalizeRole(item.desiredRole) === 'admin' ||
          (item.action === 'revoke' && normalizeRole(item.currentRole) === 'admin'),
      })
    },

    async grantAccess(items: AccessDiffItem[], ctx: AdapterContext): Promise<ProvisioningResult[]> {
      if (items.length === 0) {
        return []
      }

      if (ctx.dryRun) {
        return items.map((item) => ({
          adapterId: GITHUB_ADAPTER_ID,
          action: item.action,
          identifier: item.identifier,
          outcome: 'skipped',
          details: 'Dry-run mode enabled; no GitHub organization or repository changes performed.',
        }))
      }

      const credentials = await resolveGitHubCredentials(ctx)
      const client = buildClient(credentials, ctx.signal)
      const results: ProvisioningResult[] = []

      // Re-checked at write time, not only in the diff: the plan may be old, and a
      // demoted owner cannot be restored by the automation. The live role decides.
      const protectedRoleSet = new Set(protectedRoles.map(normalizeRole))
      let protectedSet: Set<string> | null | undefined
      const refuseProtectedUpdate = async (
        item: AccessDiffItem,
        username: string,
      ): Promise<ProvisioningResult | null> => {
        const refusal = (
          outcome: ProvisioningResult['outcome'],
          details: string,
          code: ProvisioningResult['code'],
        ): ProvisioningResult => ({
          adapterId: GITHUB_ADAPTER_ID,
          action: item.action,
          identifier: item.identifier,
          outcome,
          details,
          code,
        })
        if (protectedSet === undefined) {
          const logins = await resolveProtectedLogins(ctx)
          protectedSet = logins ? new Set([...protectedIdentifiers.map(normalizeIdentifier), ...logins]) : null
        }
        if (!protectedSet) {
          return refusal(
            'failed',
            `Refused: the vault secret "${GITHUB_SECRET_NAMES.protectedLogins}" is missing, so no GitHub role is changed.`,
            'protected_list_missing',
          )
        }
        if (protectedSet.has(normalizeIdentifier(username))) {
          return refusal(
            'skipped',
            `Refused: "${username}" is a protected GitHub account; its role is changed by hand.`,
            'protected',
          )
        }
        const membership = await client.getOrgMembership(username)
        if (membership && protectedRoleSet.has(normalizeRole(membership.role))) {
          return refusal(
            'skipped',
            `Refused: "${username}" is an organization owner; its role is changed by hand.`,
            'protected',
          )
        }
        return null
      }

      for (const item of items) {
        const username = item.identifier.trim()
        if (!username) {
          results.push({
            adapterId: GITHUB_ADAPTER_ID,
            action: item.action,
            identifier: item.identifier,
            outcome: 'failed',
            details: 'Missing GitHub username identifier.',
          })
          continue
        }

        if (item.action === 'update') {
          try {
            const refusal = await refuseProtectedUpdate(item, username)
            if (refusal) {
              results.push(refusal)
              continue
            }
          } catch (err) {
            results.push({
              adapterId: GITHUB_ADAPTER_ID,
              action: item.action,
              identifier: item.identifier,
              outcome: 'failed',
              details: formatErrorDetails(err),
            })
            continue
          }
        }

        const role = parseDesiredGitHubRole(item.desiredRole)
        if (!role) {
          results.push({
            adapterId: GITHUB_ADAPTER_ID,
            action: item.action,
            identifier: item.identifier,
            outcome: 'failed',
            details: `Unsupported GitHub role "${item.desiredRole}". Expected "member", "admin", or "outside_collaborator".`,
          })
          continue
        }

        const repoGrants = extractRepoGrants(item.metadata)

        if (role === 'outside_collaborator') {
          if (repoGrants.length === 0) {
            results.push({
              adapterId: GITHUB_ADAPTER_ID,
              action: item.action,
              identifier: item.identifier,
              outcome: 'failed',
              details: `Outside collaborator grant for "${username}" requires at least one repository in metadata.repoGrants or metadata.repos.`,
            })
            continue
          }

          try {
            for (const grant of repoGrants) {
              await client.addRepoCollaborator(grant.repo, username, grant.permission)
            }

            const repoSummary = repoGrants.map((grant) => `${grant.repo}:${grant.permission}`).join(', ')
            results.push({
              adapterId: GITHUB_ADAPTER_ID,
              action: item.action,
              identifier: item.identifier,
              outcome: 'applied',
              details: `Granted GitHub outside collaborator access for "${username}" on repos [${repoSummary}] in "${credentials.org}" (without org membership).`,
            })
          } catch (err) {
            const message = formatErrorDetails(err)
            ctx.logger?.error('Failed to grant GitHub outside collaborator access', {
              adapterId: GITHUB_ADAPTER_ID,
              identifier: item.identifier,
              error: message,
            })
            results.push({
              adapterId: GITHUB_ADAPTER_ID,
              action: item.action,
              identifier: item.identifier,
              outcome: 'failed',
              details: message,
            })
          }
          continue
        }

        try {
          await client.setOrgMembership(username, role)

          const teamSlugs = buildTeamSlugsToSync(role, item.metadata)
          const teamRole = extractTeamRole(item.metadata)
          for (const teamSlug of teamSlugs) {
            await client.setTeamMembership(teamSlug, username, teamRole)
          }

          for (const grant of repoGrants) {
            await client.addRepoCollaborator(grant.repo, username, grant.permission)
          }

          const teamSuffix = teamSlugs.length > 0 ? ` and synced teams [${teamSlugs.join(', ')}]` : ''
          const repoSuffix =
            repoGrants.length > 0
              ? ` and granted repo access [${repoGrants
                  .map((grant) => `${grant.repo}:${grant.permission}`)
                  .join(', ')}]`
              : ''
          results.push({
            adapterId: GITHUB_ADAPTER_ID,
            action: item.action,
            identifier: item.identifier,
            outcome: 'applied',
            details: `Set GitHub org "${credentials.org}" membership for "${username}" to "${role}"${teamSuffix}${repoSuffix}.`,
          })
        } catch (err) {
          const message = formatErrorDetails(err)
          ctx.logger?.error('Failed to grant GitHub access', {
            adapterId: GITHUB_ADAPTER_ID,
            identifier: item.identifier,
            error: message,
          })
          results.push({
            adapterId: GITHUB_ADAPTER_ID,
            action: item.action,
            identifier: item.identifier,
            outcome: 'failed',
            details: message,
          })
        }
      }

      return results
    },

    async revokeAccess(items: AccessDiffItem[], ctx: AdapterContext): Promise<ProvisioningResult[]> {
      if (items.length === 0) {
        return []
      }

      if (ctx.dryRun) {
        return items.map((item) => ({
          adapterId: GITHUB_ADAPTER_ID,
          action: item.action,
          identifier: item.identifier,
          outcome: 'skipped',
          details: 'Dry-run mode enabled; no GitHub organization or repository revocations performed.',
        }))
      }

      const result = (
        item: AccessDiffItem,
        outcome: ProvisioningResult['outcome'],
        details: string,
        code?: ProvisioningResult['code'],
      ): ProvisioningResult => ({
        adapterId: GITHUB_ADAPTER_ID,
        action: item.action,
        identifier: item.identifier,
        outcome,
        details,
        ...(code ? { code } : {}),
      })

      // Re-checked here, not only in the diff: the plan may be old, and an
      // owner removed by mistake cannot be restored by the automation.
      const protectedLogins = await resolveProtectedLogins(ctx)
      if (!protectedLogins) {
        return items.map((item) =>
          result(
            item,
            'failed',
            `Refused: the vault secret "${GITHUB_SECRET_NAMES.protectedLogins}" is missing, so no GitHub access is removed.`,
            'protected_list_missing',
          ),
        )
      }
      const protectedSet = new Set([...protectedIdentifiers.map(normalizeIdentifier), ...protectedLogins])
      const protectedRoleSet = new Set(protectedRoles.map(normalizeRole))

      const credentials = await resolveGitHubCredentials(ctx)
      const client = buildClient(credentials, ctx.signal)
      const results: ProvisioningResult[] = []

      // A 404 means the access is already gone: the revoke is done, not failed.
      const ignoreMissing = async (work: () => Promise<void>): Promise<boolean> => {
        try {
          await work()
          return true
        } catch (err) {
          if (err instanceof GitHubApiError && err.status === 404) return false
          throw err
        }
      }

      for (const item of items) {
        const identifier = item.identifier.trim()
        if (!identifier) {
          results.push(result(item, 'failed', 'Missing GitHub username identifier for revocation.'))
          continue
        }

        if (protectedSet.has(normalizeIdentifier(identifier))) {
          results.push(result(item, 'skipped', `Refused: "${identifier}" is a protected GitHub account.`, 'protected'))
          continue
        }

        const isOutsideCollaborator = normalizeRole(item.currentRole) === 'outside_collaborator'
        const explicitRepoRevokes = extractRepoRevokes(item.metadata, false)
        const fullOrgRemoval = item.metadata?.removeOrgMembership === true || item.metadata?.fullOrgRemoval === true
        const isEmailInvitation = identifier.includes('@') && Boolean(item.externalId)

        try {
          // The live role decides, not the role recorded when the plan was made.
          if (isEmailInvitation) {
            if (protectedRoleSet.has(normalizeRole(item.currentRole))) {
              results.push(
                result(item, 'skipped', `Refused: the invitation for "${identifier}" is for an owner.`, 'protected'),
              )
              continue
            }
          } else {
            const membership = await client.getOrgMembership(identifier)
            if (membership && protectedRoleSet.has(normalizeRole(membership.role))) {
              results.push(
                result(
                  item,
                  'skipped',
                  `Refused: "${identifier}" is an organization owner; removal is manual.`,
                  'protected',
                ),
              )
              continue
            }
          }

          if (isOutsideCollaborator) {
            const reposToRevoke = extractRepoRevokes(item.metadata, true)
            if (reposToRevoke.length === 0) {
              results.push(
                result(
                  item,
                  'failed',
                  `Outside collaborator revocation for "${identifier}" requires at least one repository in metadata.repoRevokes.`,
                ),
              )
              continue
            }
            let removedAny = false
            for (const repo of reposToRevoke) {
              removedAny = (await ignoreMissing(() => client.removeRepoCollaborator(repo, identifier))) || removedAny
            }
            results.push(
              removedAny
                ? result(
                    item,
                    'applied',
                    `Removed GitHub outside collaborator "${identifier}" from repos [${reposToRevoke.join(', ')}] in "${credentials.org}".`,
                  )
                : result(item, 'skipped', `"${identifier}" had no access to [${reposToRevoke.join(', ')}].`, 'absent'),
            )
            continue
          }

          if (explicitRepoRevokes.length > 0 && !fullOrgRemoval) {
            let removedAny = false
            for (const repo of explicitRepoRevokes) {
              removedAny = (await ignoreMissing(() => client.removeRepoCollaborator(repo, identifier))) || removedAny
            }
            results.push(
              removedAny
                ? result(
                    item,
                    'applied',
                    `Removed GitHub repository collaborator access for "${identifier}" on repos [${explicitRepoRevokes.join(', ')}] in "${credentials.org}".`,
                  )
                : result(
                    item,
                    'skipped',
                    `"${identifier}" had no access to [${explicitRepoRevokes.join(', ')}].`,
                    'absent',
                  ),
            )
            continue
          }

          if (isEmailInvitation) {
            const cancelled = await ignoreMissing(() => client.cancelOrgInvitation(item.externalId as string))
            results.push(
              cancelled
                ? result(
                    item,
                    'applied',
                    `Cancelled pending GitHub org invitation ${item.externalId} for "${identifier}".`,
                  )
                : result(item, 'skipped', `The GitHub invitation for "${identifier}" no longer exists.`, 'absent'),
            )
            continue
          }

          const removed = await ignoreMissing(() => client.removeOrgMembership(identifier))
          for (const repo of explicitRepoRevokes) {
            await ignoreMissing(() => client.removeRepoCollaborator(repo, identifier))
          }
          const repoSuffix =
            explicitRepoRevokes.length > 0 ? ` and removed repo access [${explicitRepoRevokes.join(', ')}]` : ''
          results.push(
            removed
              ? result(
                  item,
                  'applied',
                  `Removed GitHub org "${credentials.org}" membership/invitation for "${identifier}"${repoSuffix}.`,
                )
              : result(item, 'skipped', `"${identifier}" is not a member of "${credentials.org}".`, 'absent'),
          )
        } catch (err) {
          const message = formatErrorDetails(err)
          ctx.logger?.error('Failed to revoke GitHub access', {
            adapterId: GITHUB_ADAPTER_ID,
            identifier: item.identifier,
            error: message,
          })
          results.push(result(item, 'failed', message))
        }
      }

      return results
    },

    async healthCheck(ctx: AdapterContext): Promise<AdapterHealthCheckResult> {
      try {
        const credentials = await resolveGitHubCredentials(ctx)
        const client = buildClient(credentials, ctx.signal)
        await client.getInstallationToken()
        const orgInfo = await client.getOrg()
        return {
          ok: true,
          details: `Verified GitHub App installation access to organization "${orgInfo.login || credentials.org}".`,
        }
      } catch (err) {
        return {
          ok: false,
          details: formatErrorDetails(err),
        }
      }
    },
  }

  return adapter
}

export const githubAdapter: AccessAdapter = createGitHubAdapter()
