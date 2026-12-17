import 'server-only'
import { PLATFORMS } from '@/lib/accessOverview'
import { RESOURCE_KIND_BY_LIST, type AccessResource, type AccessResourceList } from '@/lib/accessRules'
import { defaultAdapterRegistry, getAccessVaultAdminClient } from '@/lib/server/access-provisioning'
import { normalizeGitHubHandle } from '@/lib/server/access-provisioning/policy'
import type { AccessAdapter, AdapterResourceSnapshot } from '@/lib/server/access-provisioning/types'
import { AccessOverviewError, createVaultSecrets, requireAccessOverviewSession } from '@/lib/server/accessOverview'
import { getSupabaseAdminClient } from '@/lib/server/supabaseAdmin'

// Google groups and GitHub teams the Rules tab offers in its pickers, and who was in each when
// the platform was last read. Reading only: nothing is ever written to a platform from here.

/**
 * Platforms whose resources that exist when the list is first read are hidden, except the
 * ones the migration lists. Resources created later are offered automatically.
 */
const HIDE_UNLISTED_ON_FIRST_READ = new Set(['google-workspace'])

type Client = Awaited<ReturnType<typeof requireAccessOverviewSession>>['client']

type StoredResource = {
  resource_key: string
  name: string | null
  description: string | null
  member_count: number | null
  hidden: boolean
  missing_since: string | null
}

class ResourceStoreError extends Error {
  constructor(
    readonly table: string,
    readonly code?: string,
  ) {
    super(`Could not use ${table}.`)
    this.name = 'ResourceStoreError'
  }
}

function resourceAdapter(platformId: string): { adapter: AccessAdapter; kind: AccessResourceList['kind'] } {
  if (!PLATFORMS.some((platform) => platform.id === platformId)) throw new AccessOverviewError('Unknown platform.', 404)
  const adapter = defaultAdapterRegistry.require(platformId)
  const list = adapter.ruleMetadataLists?.[0]
  if (!adapter.listResources || !list) throw new AccessOverviewError('This platform has no list to pick from.', 404)
  return { adapter, kind: RESOURCE_KIND_BY_LIST[list] }
}

async function readStored(client: Client, platformId: string, kind: string) {
  const [resources, settings, memberships] = await Promise.all([
    client
      .from('access_provisioning_resources')
      .select('resource_key, name, description, member_count, hidden, missing_since')
      .eq('platform_id', platformId)
      .eq('kind', kind),
    client
      .from('access_provisioning_resource_settings')
      .select('baseline_read_at')
      .eq('platform_id', platformId)
      .eq('kind', kind),
    client
      .from('access_provisioning_resource_memberships')
      .select('resource_key, member_id')
      .eq('platform_id', platformId)
      .eq('kind', kind)
      .not('member_id', 'is', null),
  ])
  if (resources.error) throw new ResourceStoreError('access_provisioning_resources', resources.error.code)
  if (settings.error) throw new ResourceStoreError('access_provisioning_resource_settings', settings.error.code)
  if (memberships.error)
    throw new ResourceStoreError('access_provisioning_resource_memberships', memberships.error.code)
  const readAt = (settings.data?.[0] as { baseline_read_at?: string | null } | undefined)?.baseline_read_at ?? null
  return {
    resources: (resources.data ?? []) as StoredResource[],
    readAt,
    memberships: (memberships.data ?? []) as { resource_key: string; member_id: number }[],
  }
}

function toList(
  platformId: string,
  kind: AccessResourceList['kind'],
  stored: Awaited<ReturnType<typeof readStored>>,
): AccessResourceList {
  const resources: AccessResource[] = stored.resources
    .filter((resource) => !resource.hidden && !resource.missing_since)
    .map((resource) => ({
      key: resource.resource_key,
      name: resource.name,
      description: resource.description,
      memberCount: resource.member_count,
    }))
    .sort((a, b) => a.key.localeCompare(b.key))
  const memberships: Record<string, string[]> = {}
  for (const row of stored.memberships) (memberships[String(row.member_id)] ??= []).push(row.resource_key)
  return { platformId, kind, resources, readAt: stored.readAt, memberships }
}

/** The stored list. Never calls the platform. */
export async function loadAccessResources(platformId: string): Promise<AccessResourceList> {
  const { client } = await requireAccessOverviewSession()
  const { kind } = resourceAdapter(platformId)
  return toList(platformId, kind, await readStored(client, platformId, kind))
}

/**
 * Reads the platform's groups or teams, and who is in each, and stores both. The read is
 * the platform's own read-only API; the database writes go through the service role
 * after the permission check, like the run log.
 */
export async function refreshAccessResources(platformId: string, signal?: AbortSignal): Promise<AccessResourceList> {
  const { client } = await requireAccessOverviewSession()
  const { adapter, kind } = resourceAdapter(platformId)
  const vault = getAccessVaultAdminClient()
  if (!vault) throw new AccessOverviewError('Platform credentials are not connected.', 503)
  const store = getSupabaseAdminClient()
  if (!store) throw new AccessOverviewError('The server cannot record what it read.', 503)

  let snapshot: AdapterResourceSnapshot
  try {
    snapshot = await adapter.listResources!({ secrets: createVaultSecrets(vault), signal }, { includeMembers: true })
  } catch (error) {
    console.error('Access resources read failed', {
      platformId,
      error: error instanceof Error ? error.name : 'Unknown',
    })
    const stored = toList(platformId, kind, await readStored(client, platformId, kind))
    return { ...stored, error: `Could not read ${adapter.displayName}. The list below is the last one stored.` }
  }

  const before = await readStored(client, platformId, kind)
  const known = new Map(before.resources.map((resource) => [resource.resource_key.toLowerCase(), resource]))
  const firstRead = before.readAt === null
  const now = new Date().toISOString()
  const seen = new Set<string>()

  const rows = snapshot.resources.map((resource) => {
    const key = resource.key.trim()
    seen.add(key.toLowerCase())
    const existing = known.get(key.toLowerCase())
    return {
      platform_id: platformId,
      kind,
      resource_key: existing?.resource_key ?? key,
      name: resource.name ?? existing?.name ?? null,
      description: resource.description ?? null,
      member_count: resource.members?.length ?? resource.memberCount ?? null,
      hidden: existing ? existing.hidden : firstRead && HIDE_UNLISTED_ON_FIRST_READ.has(platformId),
      missing_since: null,
      last_seen_at: now,
      members_synced_at: resource.members ? now : null,
    }
  })
  const write = async (table: string, run: PromiseLike<{ error: { code?: string } | null }>) => {
    const { error } = await run
    if (error) throw new ResourceStoreError(table, error.code)
  }
  if (rows.length) {
    await write(
      'access_provisioning_resources',
      store
        .from('access_provisioning_resources')
        .upsert(rows as never, { onConflict: 'platform_id,kind,resource_key' }),
    )
  }
  const gone = before.resources.filter(
    (resource) => !seen.has(resource.resource_key.toLowerCase()) && !resource.missing_since,
  )
  for (const resource of gone) {
    await write(
      'access_provisioning_resources',
      store
        .from('access_provisioning_resources')
        .update({ missing_since: now } as never)
        .eq('platform_id', platformId)
        .eq('kind', kind)
        .eq('resource_key', resource.resource_key),
    )
  }

  // Who is in each resource, matched to members by club email (Google) or GitHub login.
  const members = await client.from('members_main').select('id, "TBC Email", GitHub')
  if (members.error) throw new ResourceStoreError('members_main', members.error.code)
  const memberIds = new Map<string, number>()
  for (const member of (members.data ?? []) as { id: number; 'TBC Email'?: string | null; GitHub?: string | null }[]) {
    const identifier =
      kind === 'team' ? normalizeGitHubHandle(member.GitHub)?.toLowerCase() : member['TBC Email']?.trim().toLowerCase()
    if (identifier) memberIds.set(identifier, member.id)
  }
  for (const [index, resource] of snapshot.resources.entries()) {
    if (!resource.members) continue
    const key = rows[index].resource_key
    await write(
      'access_provisioning_resource_memberships',
      store
        .from('access_provisioning_resource_memberships')
        .delete()
        .eq('platform_id', platformId)
        .eq('kind', kind)
        .eq('resource_key', key),
    )
    const unique = new Map(resource.members.map((member) => [member.identifier.trim().toLowerCase(), member]))
    const membershipRows = [...unique.entries()].map(([identifier, member]) => ({
      platform_id: platformId,
      kind,
      resource_key: key,
      identifier,
      member_id: memberIds.get(identifier) ?? null,
      role: member.role ?? null,
      observed_at: now,
    }))
    if (membershipRows.length) {
      await write(
        'access_provisioning_resource_memberships',
        store.from('access_provisioning_resource_memberships').insert(membershipRows as never),
      )
    }
  }
  await write(
    'access_provisioning_resource_settings',
    store
      .from('access_provisioning_resource_settings')
      .upsert({ platform_id: platformId, kind, baseline_read_at: before.readAt ?? now } as never, {
        onConflict: 'platform_id,kind',
      }),
  )

  return toList(platformId, kind, await readStored(client, platformId, kind))
}

/** Saves a human-readable label for a stored resource (useful when a platform encrypts names, e.g. Vaultwarden). */
export async function renameAccessResource(platformId: string, body: unknown): Promise<AccessResourceList> {
  const session = await requireAccessOverviewSession()
  if (!session.signedIn) {
    throw new AccessOverviewError('Naming items needs a signed-in session.', 403)
  }
  const { kind } = resourceAdapter(platformId)
  const input = body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : {}
  const key = typeof input.key === 'string' ? input.key.trim() : ''
  if (!key) throw new AccessOverviewError('Choose an item to name.', 400)
  if (input.name !== null && input.name !== undefined && typeof input.name !== 'string') {
    throw new AccessOverviewError('Name must be text.', 400)
  }
  const trimmedName = typeof input.name === 'string' ? input.name.trim() : ''
  if (trimmedName.length > 120) throw new AccessOverviewError('Name can have at most 120 characters.', 400)
  const nextName = trimmedName || null

  const before = await readStored(session.client, platformId, kind)
  const existing = before.resources.find((resource) => resource.resource_key.toLowerCase() === key.toLowerCase())
  if (!existing) throw new AccessOverviewError('Item not found.', 404)

  const store = getSupabaseAdminClient()
  if (!store) throw new AccessOverviewError('The server cannot save the name.', 503)
  const { error } = await store
    .from('access_provisioning_resources')
    .update({ name: nextName } as never)
    .eq('platform_id', platformId)
    .eq('kind', kind)
    .eq('resource_key', existing.resource_key)
  if (error) throw new ResourceStoreError('access_provisioning_resources', error.code)

  return toList(platformId, kind, await readStored(session.client, platformId, kind))
}

/** Maps an error to a response. Logs only the error type and database code. */
export function describeAccessResourcesError(error: unknown, action: string) {
  if (error instanceof AccessOverviewError) return { status: error.status, message: error.message }
  console.error('Access resources request failed', {
    action,
    error: error instanceof Error ? error.name : 'Unknown',
    ...(error instanceof ResourceStoreError ? { table: error.table, code: error.code } : {}),
  })
  return { status: 500, message: action === 'refresh' ? 'Could not read the platform.' : 'Could not load the list.' }
}
