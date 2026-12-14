import {
  GOVERNANCE_ROWS,
  RULEBOOK_GROUP_LABELS,
  RULE_METADATA_LIST_KEYS,
  STALE_RULE_MESSAGE,
  subjectAllowsAdvisors,
  type MemberCounts,
  type RuleChange,
  type RuleMetadataListKey,
  type RuleMetadataPatch,
  type RulePreview,
  type RulePreviewEntry,
  type RulePreviewKind,
  type RuleSubjectType,
  type RulebookGroup,
  type RulebookPlatform,
  type RulebookRow,
  type RulebookRowGroup,
  type RulebookRule,
} from "@/lib/accessRules"
import {
  isActivePolicyMember,
  isAdvisorMember,
  resolveGovernanceRole,
  type PolicyMember,
} from "./policy"
import {
  evaluateEntitlementsFromStoredRules,
  type StoredAccessGrant,
  type StoredAccessRule,
} from "./rulesStore"
import type { DesiredEntitlement } from "./types"

/**
 * Pure logic behind the access rulebook editor: matrix rows, validation of one
 * rule change, and an in-memory preview of its effect. No I/O and no platform calls.
 */

export type RulebookMember = PolicyMember & { Name?: string | null }

export class RuleChangeError extends Error {
  readonly status: number
  constructor(message: string, status = 400) {
    super(message)
    this.name = "RuleChangeError"
    this.status = status
  }
}

const SUBJECT_TYPES: readonly RuleSubjectType[] = ["default", "governance_role", "department"]
const LEADERSHIP_ROLES = new Set<string>(["head_of_it", "president", "vice_president"])
/**
 * Department values that name a leadership position. Those members are covered by
 * the Leadership rows, so they only get a department row once a rule exists for them.
 */
const LEADERSHIP_DEPARTMENT_VALUES = new Set(["president", "vice president"])

const MAX_SUBJECT_LENGTH = 200
const MAX_ROLE_LENGTH = 100
const MAX_LIST_ITEMS = 100
const MAX_LIST_ITEM_LENGTH = 254

const normalize = (value: unknown) =>
  typeof value === "string" ? value.trim().toLowerCase() : ""

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value)

function departmentParts(member: PolicyMember): string[] {
  const raw = member.Department ?? member.department
  if (typeof raw !== "string") return []
  const seen = new Set<string>()
  const parts: string[] = []
  for (const part of raw.split(/[,;/]/)) {
    const value = part.trim()
    const key = value.toLowerCase()
    if (value && !seen.has(key)) {
      seen.add(key)
      parts.push(value)
    }
  }
  return parts
}

function countMembers(members: readonly PolicyMember[]): MemberCounts {
  let activeMembers = 0
  let advisors = 0
  for (const member of members) {
    if (isActivePolicyMember(member)) activeMembers += 1
    else if (isAdvisorMember(member)) advisors += 1
  }
  return { activeMembers, advisors }
}

/**
 * Matrix rows: everyone, the governance roles in fixed order, then every department
 * that members use or that already has a rule. Counts only, never names.
 */
export function buildRulebookRows(
  members: readonly PolicyMember[],
  rules: readonly StoredAccessRule[],
): { groups: RulebookGroup[]; rows: RulebookRow[] } {
  const rows: RulebookRow[] = [
    {
      subjectType: "default",
      subjectValue: "*",
      label: RULEBOOK_GROUP_LABELS.everyone,
      group: "everyone",
      ...countMembers(members),
    },
  ]

  const governanceRoles = new Map(members.map((member) => [member, resolveGovernanceRole(member)]))
  for (const row of GOVERNANCE_ROWS) {
    rows.push({
      subjectType: "governance_role",
      subjectValue: row.value,
      label: row.label,
      group: row.group,
      ...countMembers(members.filter((member) => governanceRoles.get(member) === row.value)),
    })
  }

  const departments = new Map<string, { value: string; fromRule: boolean; members: PolicyMember[] }>()
  for (const member of members) {
    for (const part of departmentParts(member)) {
      const key = part.toLowerCase()
      const entry = departments.get(key) ?? { value: part, fromRule: false, members: [] }
      entry.members.push(member)
      departments.set(key, entry)
    }
  }
  for (const rule of rules) {
    if (rule.subject_type !== "department") continue
    const value = rule.subject_value.trim()
    const key = value.toLowerCase()
    const entry = departments.get(key)
    // Saving must hit the stored row, so a rule's spelling wins over the members' spelling.
    if (!entry) departments.set(key, { value, fromRule: true, members: [] })
    else if (!entry.fromRule) Object.assign(entry, { value, fromRule: true })
  }

  const departmentRows = [...departments.entries()]
    .filter(([key, entry]) => entry.fromRule || !LEADERSHIP_DEPARTMENT_VALUES.has(key))
    .map(([, entry]): RulebookRow => ({
      subjectType: "department",
      subjectValue: entry.value,
      label: entry.value,
      group: "departments",
      ...countMembers(entry.members),
    }))
    .sort((a, b) => a.label.localeCompare(b.label))
  rows.push(...departmentRows)

  const departmentKeys = new Set(departmentRows.map((row) => row.subjectValue.toLowerCase()))
  const inGroup: Record<RulebookRowGroup, (member: PolicyMember) => boolean> = {
    everyone: () => true,
    leadership: (member) => LEADERSHIP_ROLES.has(governanceRoles.get(member) ?? ""),
    board: (member) => governanceRoles.get(member) === "board_member",
    departments: (member) => departmentParts(member).some((part) => departmentKeys.has(part.toLowerCase())),
  }
  const groups = (Object.keys(inGroup) as RulebookRowGroup[]).map((id) => ({
    id,
    label: RULEBOOK_GROUP_LABELS[id],
    ...countMembers(members.filter(inGroup[id])),
  }))

  return { groups, rows }
}

export function toRulebookRule(rule: StoredAccessRule): RulebookRule {
  return {
    id: rule.id,
    platformId: rule.platform_id,
    subjectType: rule.subject_type,
    subjectValue: rule.subject_value,
    targetRole: rule.target_role?.trim() || null,
    enabled: rule.enabled,
    version: rule.version,
    metadata: isPlainObject(rule.metadata) ? rule.metadata : {},
    updatedAt: rule.updated_at ?? null,
  }
}

/** The stored rule behind one matrix cell. Departments match like the evaluator: case-insensitively. */
export function findStoredRule(
  rules: readonly StoredAccessRule[],
  platformId: string,
  subjectType: RuleSubjectType,
  subjectValue: string,
): StoredAccessRule | undefined {
  const candidates = rules.filter(
    (rule) => rule.platform_id === platformId && rule.subject_type === subjectType,
  )
  if (subjectType !== "department") {
    return candidates.find((rule) => rule.subject_value === subjectValue)
  }
  return (
    candidates.find((rule) => rule.subject_value.trim() === subjectValue.trim()) ??
    candidates.find((rule) => normalize(rule.subject_value) === normalize(subjectValue))
  )
}

function findRow(rows: readonly RulebookRow[], subjectType: RuleSubjectType, subjectValue: string) {
  return rows.find(
    (row) =>
      row.subjectType === subjectType &&
      (subjectType === "department"
        ? normalize(row.subjectValue) === normalize(subjectValue)
        : row.subjectValue === subjectValue),
  )
}

function parseList(key: RuleMetadataListKey, value: unknown): string[] {
  if (!Array.isArray(value) || value.length > MAX_LIST_ITEMS) {
    throw new RuleChangeError(`${key} must be a list of at most ${MAX_LIST_ITEMS} entries.`)
  }
  const seen = new Set<string>()
  const list: string[] = []
  for (const item of value) {
    const text = typeof item === "string" ? item.trim() : ""
    if (!text || text.length > MAX_LIST_ITEM_LENGTH) {
      throw new RuleChangeError(`Every ${key} entry must be text of 1 to ${MAX_LIST_ITEM_LENGTH} characters.`)
    }
    if (!seen.has(text.toLowerCase())) {
      seen.add(text.toLowerCase())
      list.push(text)
    }
  }
  return list
}

/** Checks the request's shape. Rulebook-specific checks happen in `validateRuleChange`. */
export function parseRuleChange(body: unknown): RuleChange {
  if (!isPlainObject(body)) throw new RuleChangeError("Send the rule change as a JSON object.")
  const { platformId, subjectType, subjectValue, targetRole, enabled, expectedVersion, metadataPatch } = body

  if (typeof platformId !== "string" || !platformId.trim()) throw new RuleChangeError("Choose a platform.")
  if (!SUBJECT_TYPES.includes(subjectType as RuleSubjectType)) throw new RuleChangeError("Unknown rule row.")
  if (typeof subjectValue !== "string" || !subjectValue.trim() || subjectValue.length > MAX_SUBJECT_LENGTH) {
    throw new RuleChangeError("Unknown rule row.")
  }
  if (targetRole !== null && (typeof targetRole !== "string" || targetRole.length > MAX_ROLE_LENGTH)) {
    throw new RuleChangeError("Choose a role from the list, or Not set.")
  }
  if (typeof enabled !== "boolean") throw new RuleChangeError("Say whether the rule is enabled.")
  if (expectedVersion !== null && !(Number.isInteger(expectedVersion) && (expectedVersion as number) >= 1)) {
    throw new RuleChangeError("Reload the rules and try again.")
  }

  const patch: RuleMetadataPatch = {}
  if (metadataPatch !== undefined) {
    if (!isPlainObject(metadataPatch)) throw new RuleChangeError("Unsupported rule settings.")
    for (const [key, value] of Object.entries(metadataPatch)) {
      if (key === "allowAdvisors") {
        if (typeof value !== "boolean") throw new RuleChangeError("Include advisors must be on or off.")
        patch.allowAdvisors = value
      } else if ((RULE_METADATA_LIST_KEYS as readonly string[]).includes(key)) {
        patch[key as RuleMetadataListKey] = parseList(key as RuleMetadataListKey, value)
      } else {
        throw new RuleChangeError("Only advisors, groups, teams, collections and teamspaces can be edited here.")
      }
    }
  }

  return {
    platformId: platformId.trim(),
    subjectType: subjectType as RuleSubjectType,
    subjectValue: subjectValue.trim(),
    targetRole: typeof targetRole === "string" && targetRole.trim() ? targetRole.trim() : null,
    enabled,
    metadataPatch: patch,
    expectedVersion: expectedVersion as number | null,
  }
}

/** Checks the change against the role catalog, the matrix rows and the platform's metadata lists. */
export function validateRuleChange(
  change: RuleChange,
  context: {
    platform: RulebookPlatform | undefined
    rows: readonly RulebookRow[]
    existing: StoredAccessRule | undefined
  },
): RulebookRow {
  const { platform, rows, existing } = context
  if (!platform) throw new RuleChangeError("Unknown platform.")
  if (change.targetRole !== null && !platform.roles.some((role) => role.id === change.targetRole)) {
    throw new RuleChangeError(`"${change.targetRole}" is not a ${platform.name} role.`)
  }
  const row = findRow(rows, change.subjectType, change.subjectValue)
  if (!row) throw new RuleChangeError("This row is not in the rulebook.")
  if (change.metadataPatch.allowAdvisors !== undefined && !subjectAllowsAdvisors(change.subjectType)) {
    throw new RuleChangeError("Advisors can only be included on department and everyone rules.")
  }
  for (const key of RULE_METADATA_LIST_KEYS) {
    if (change.metadataPatch[key] === undefined) continue
    const stored = existing && isPlainObject(existing.metadata) ? existing.metadata[key] : undefined
    if (!platform.metadataLists.includes(key) && !Array.isArray(stored)) {
      throw new RuleChangeError(`${platform.name} rules have no ${key}.`)
    }
  }
  return row
}

/** Applies the edited keys and keeps every other stored metadata key unchanged. */
export function mergeRuleMetadata(
  current: Record<string, unknown>,
  patch: RuleMetadataPatch,
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...current }
  if (patch.allowAdvisors === true) next.allowAdvisors = true
  else if (patch.allowAdvisors === false) delete next.allowAdvisors
  for (const key of RULE_METADATA_LIST_KEYS) {
    const list = patch[key]
    if (list === undefined || (list.length === 0 && !(key in current))) continue
    next[key] = list
  }
  return next
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`
  if (isPlainObject(value)) {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`)
      .join(",")}}`
  }
  return JSON.stringify(value) ?? "null"
}

export interface RuleSavePlan {
  /** The rule as it would be stored, with the subject spelled as the stored row spells it. */
  proposed: StoredAccessRule
  unchanged: boolean
}

/**
 * Rejects a change made against an outdated version, then builds the rule to write.
 * The RPC has no expected-version parameter, so this check is the only guard.
 */
export function planRuleSave(
  change: RuleChange,
  existing: StoredAccessRule | undefined,
  row: RulebookRow,
): RuleSavePlan {
  if ((existing?.version ?? null) !== change.expectedVersion) {
    throw new RuleChangeError(STALE_RULE_MESSAGE, 409)
  }
  if (!existing && change.targetRole === null) {
    throw new RuleChangeError("Choose a role to create this rule.")
  }
  const currentMetadata = existing && isPlainObject(existing.metadata) ? existing.metadata : {}
  const metadata = mergeRuleMetadata(currentMetadata, change.metadataPatch)
  const proposed: StoredAccessRule = {
    id: existing?.id ?? "proposed-rule",
    platform_id: change.platformId,
    subject_type: change.subjectType,
    subject_value: existing?.subject_value ?? row.subjectValue,
    target_role: change.targetRole,
    metadata,
    enabled: change.enabled,
    version: (existing?.version ?? 0) + 1,
  }
  const unchanged = Boolean(
    existing &&
      (existing.target_role?.trim() || null) === change.targetRole &&
      existing.enabled === change.enabled &&
      stableJson(currentMetadata) === stableJson(metadata),
  )
  return { proposed, unchanged }
}

function accessLists(entitlement: DesiredEntitlement | undefined): string[] {
  const metadata = entitlement?.metadata ?? {}
  const values = new Map<string, string>()
  for (const key of RULE_METADATA_LIST_KEYS) {
    const list = metadata[key]
    if (!Array.isArray(list)) continue
    for (const item of list) {
      if (typeof item === "string" && item.trim()) values.set(item.trim().toLowerCase(), item.trim())
    }
  }
  return [...values.values()]
}

const KIND_ORDER: Record<RulePreviewKind, number> = { lose: 0, role: 1, details: 2, gain: 3 }

/**
 * Evaluates every member with the current rules and with the proposed rule, in
 * memory, and lists who gains, loses or changes access on that platform.
 */
export function previewRuleChange(options: {
  members: readonly RulebookMember[]
  rules: readonly StoredAccessRule[]
  grants: readonly StoredAccessGrant[]
  proposed: StoredAccessRule
  replacesId?: string
  now?: () => Date
}): RulePreview {
  const { members, rules, grants, proposed, replacesId, now } = options
  const platformId = proposed.platform_id
  const nextRules = replacesId
    ? rules.map((rule) => (rule.id === replacesId ? proposed : rule))
    : [...rules, proposed]
  const byMember = (list: DesiredEntitlement[]) => new Map(list.map((item) => [item.memberId, item]))
  const before = byMember(evaluateEntitlementsFromStoredRules(members, rules, grants, platformId, { now }))
  const after = byMember(evaluateEntitlementsFromStoredRules(members, nextRules, grants, platformId, { now }))

  const counts: Record<RulePreviewKind, number> = { gain: 0, lose: 0, role: 0, details: 0 }
  const entries: RulePreviewEntry[] = []
  for (const member of members) {
    const was = before.get(member.id)
    const will = after.get(member.id)
    if (!was && !will) continue
    const beforeLists = accessLists(was)
    const afterLists = accessLists(will)
    const added = afterLists.filter((item) => !beforeLists.some((old) => normalize(old) === normalize(item)))
    const removed = beforeLists.filter((item) => !afterLists.some((next) => normalize(next) === normalize(item)))

    let kind: RulePreviewKind | null = null
    if (!was) kind = "gain"
    else if (!will) kind = "lose"
    else if (normalize(was.targetRole) !== normalize(will.targetRole)) kind = "role"
    else if (added.length || removed.length) kind = "details"
    if (!kind) continue

    counts[kind] += 1
    entries.push({
      name: member.Name?.trim() || `Member #${member.id}`,
      memberStatus: (member.Status ?? member.status)?.trim() || null,
      kind,
      beforeRole: was?.targetRole ?? null,
      afterRole: will?.targetRole ?? null,
      added,
      removed,
    })
  }

  entries.sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || a.name.localeCompare(b.name))
  return { counts, entries }
}
