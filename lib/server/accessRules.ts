import 'server-only'
import { PLATFORMS } from '@/lib/accessOverview'
import type { AccessRulebook, RulePreview, RuleSaveResult, RulebookPlatform } from '@/lib/accessRules'
import { defaultAdapterRegistry, type StoredAccessGrant, type StoredAccessRule } from '@/lib/server/access-provisioning'
import {
  RuleChangeError,
  buildRulebookCells,
  buildRulebookRows,
  findStoredRule,
  parseRuleChange,
  planRuleSave,
  previewRuleChange,
  toRulebookRule,
  validateRuleChange,
  type RulebookMember,
} from '@/lib/server/access-provisioning/rulebook'
import { AccessOverviewError, invalidateAccessChecks, requireAccessOverviewSession } from '@/lib/server/accessOverview'

// The rulebook shares the Platform Access permission (can_manage_access_provisioning), never
// the board's Admin Access permission. It reads only the database and never calls a platform.

const RULE_COLUMNS = 'id, platform_id, subject_type, subject_value, target_role, metadata, enabled, version, updated_at'
const GRANT_COLUMNS = 'id, member_id, platform_id, role, metadata, active, expires_at'
// Rows list members by name so each can have its own rule; the API is for access managers only.
const MEMBER_COLUMNS = 'id, Name, Status, Role, Department'

type Client = Awaited<ReturnType<typeof requireAccessOverviewSession>>['client']

class LoadError extends Error {
  constructor(
    readonly table: string,
    readonly code?: string,
  ) {
    super(`Could not load ${table}.`)
    this.name = 'LoadError'
  }
}

function rulebookPlatforms(): RulebookPlatform[] {
  return PLATFORMS.map(({ id, name }) => {
    const adapter = defaultAdapterRegistry.require(id)
    return {
      id,
      name,
      mode: adapter.mode,
      roles: adapter.roles.map((role) => ({ ...role })),
      metadataLists: [...(adapter.ruleMetadataLists ?? [])],
      // Platforms that can read their own groups or teams offer them in a picker.
      resourceLists: adapter.listResources ? [...(adapter.ruleMetadataLists ?? [])] : [],
      ...(adapter.ruleSeats ? { ruleSeats: [...adapter.ruleSeats] } : {}),
      ...(adapter.derivedFrom
        ? {
            derivedFrom: {
              platformId: adapter.derivedFrom.platformId,
              role: adapter.derivedFrom.role,
              ...(adapter.derivedFrom.exceptRoles ? { exceptRoles: [...adapter.derivedFrom.exceptRoles] } : {}),
            },
          }
        : {}),
    }
  })
}

/** Derived platforms (Pitch) with the name of the platform they follow, for the matrix cells. */
function derivedPlatforms(platforms: readonly RulebookPlatform[]) {
  return Object.fromEntries(
    platforms.flatMap((platform) => {
      if (!platform.derivedFrom) return []
      const source = platforms.find((item) => item.id === platform.derivedFrom?.platformId)
      return [[platform.id, { ...platform.derivedFrom, sourceName: source?.name ?? platform.derivedFrom.platformId }]]
    }),
  )
}

const asObject = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}

async function loadMembers(client: Client, columns: string): Promise<RulebookMember[]> {
  const { data, error } = await client.from('members_main').select(columns)
  if (error) throw new LoadError('members_main', error.code)
  return (data ?? []) as unknown as RulebookMember[]
}

async function loadRules(client: Client): Promise<StoredAccessRule[]> {
  const { data, error } = await client.from('access_provisioning_rules').select(RULE_COLUMNS)
  if (error) throw new LoadError('access_provisioning_rules', error.code)
  return ((data ?? []) as unknown as StoredAccessRule[]).map((rule) => ({ ...rule, metadata: asObject(rule.metadata) }))
}

async function loadActiveGrants(client: Client, platformId?: string): Promise<StoredAccessGrant[]> {
  let query = client.from('access_provisioning_grants').select(GRANT_COLUMNS).eq('active', true)
  if (platformId) query = query.eq('platform_id', platformId)
  const { data, error } = await query
  if (error) throw new LoadError('access_provisioning_grants', error.code)
  return ((data ?? []) as unknown as StoredAccessGrant[]).map((grant) => ({
    ...grant,
    metadata: asObject(grant.metadata),
  }))
}

export async function loadAccessRulebook(): Promise<AccessRulebook> {
  const { client } = await requireAccessOverviewSession()
  const [members, rules, grants] = await Promise.all([
    loadMembers(client, MEMBER_COLUMNS),
    loadRules(client),
    loadActiveGrants(client),
  ])
  const platforms = rulebookPlatforms()
  const known = new Set<string>(platforms.map((platform) => platform.id))
  const { groups, rows } = buildRulebookRows(members, rules)
  return {
    platforms,
    groups,
    rows,
    cells: buildRulebookCells(
      rows,
      members,
      rules,
      grants,
      platforms.map((platform) => platform.id),
      {
        derived: derivedPlatforms(platforms),
      },
    ),
    // Rules for retired platforms without an adapter (Strapi) cannot be edited, so they are left out.
    rules: rules.filter((rule) => known.has(rule.platform_id)).map(toRulebookRule),
  }
}

/** Parses and validates one change against fresh data, including the version check. */
async function prepareChange(client: Client, body: unknown) {
  const change = parseRuleChange(body)
  const platform = rulebookPlatforms().find((item) => item.id === change.platformId)
  if (!platform) throw new RuleChangeError('Unknown platform.')
  const [members, rules] = await Promise.all([loadMembers(client, MEMBER_COLUMNS), loadRules(client)])
  const { rows } = buildRulebookRows(members, rules)
  const existing = findStoredRule(rules, change.platformId, change.subjectType, change.subjectValue)
  const row = validateRuleChange(change, { platform, rows, existing })
  return { change, members, rules, existing, plan: planRuleSave(change, existing, row) }
}

export async function previewAccessRuleChange(body: unknown): Promise<RulePreview> {
  const { client } = await requireAccessOverviewSession()
  const { change, members, rules, existing, plan } = await prepareChange(client, body)
  const grants = await loadActiveGrants(client, change.platformId)
  return previewRuleChange({ members, rules, grants, proposed: plan.proposed, replacesId: existing?.id })
}

export async function saveAccessRule(body: unknown): Promise<RuleSaveResult> {
  const { client, signedIn } = await requireAccessOverviewSession()
  // upsert_access_provisioning_rule requires auth.uid(); the local bypass has no session.
  if (!signedIn)
    throw new RuleChangeError('Saving rules needs a signed-in session. The local bypass can only view them.', 403)

  const { change, existing, plan } = await prepareChange(client, body)
  if (existing && plan.unchanged) return { rule: toRulebookRule(existing), concurrentChange: false }

  const { data, error } = await client.rpc('upsert_access_provisioning_rule', {
    p_platform_id: plan.proposed.platform_id,
    p_subject_type: plan.proposed.subject_type,
    p_subject_value: plan.proposed.subject_value,
    p_target_role: plan.proposed.target_role,
    p_metadata: plan.proposed.metadata,
    p_enabled: plan.proposed.enabled,
  })
  if (error) {
    if (error.code === '42501')
      throw new RuleChangeError('Only people with Access Management access can change rules.', 403)
    if (error.code === '22023') throw new RuleChangeError('The database rejected this rule.')
    // public.access_management_require_manager(): nobody would be able to open this page.
    if (error.code === '23514') throw new RuleChangeError(error.message, 409)
    throw new LoadError('upsert_access_provisioning_rule', error.code)
  }

  const saved = { ...(data as StoredAccessRule), metadata: asObject((data as StoredAccessRule | null)?.metadata) }
  // The Platform access tab must compare against the new rule, not a cached check.
  invalidateAccessChecks(change.platformId)
  // The version check runs just before the RPC. A write that lands in between still wins,
  // but it shows up here as a version jump, and the editor says so.
  return { rule: toRulebookRule(saved), concurrentChange: saved.version !== (change.expectedVersion ?? 0) + 1 }
}

/** Maps an error to a response. Logs only the error type and database code, never member data. */
export function describeAccessRulesError(error: unknown, action: string, fallback: string) {
  if (error instanceof AccessOverviewError || error instanceof RuleChangeError) {
    return { status: error.status, message: error.message }
  }
  console.error('Access rules request failed', {
    action,
    error: error instanceof Error ? error.name : 'Unknown',
    ...(error instanceof LoadError ? { table: error.table, code: error.code } : {}),
  })
  return { status: 500, message: fallback }
}
