import 'server-only'

import {
  BOARD_ROW,
  LEADERSHIP_SEATS,
  NON_ACTIVE_STATUSES,
  RULEBOOK_GROUP_LABELS,
  RULE_METADATA_LIST_KEYS,
  STALE_RULE_MESSAGE,
  ruleSubjectAllowed,
  subjectKeyOf,
  type AccessSummary,
  type RuleChange,
  type RuleMetadataListKey,
  type RuleMetadataPatch,
  type RulePreview,
  type RulePreviewEntry,
  type RulePreviewKind,
  type RuleSubjectType,
  type RulebookCell,
  type RulebookGroup,
  type RulebookPlatform,
  type RulebookRow,
  type RulebookRowGroup,
  type RulebookRule,
} from '@/lib/accessRules'
import { resolveBoardPosition, resolveMemberStatus, type PolicyMember } from './policy'
import {
  NO_ACCESS_METADATA_KEY,
  REPLACE_LISTS_METADATA_KEY,
  evaluateEntitlementsFromStoredRules,
  indexStoredRules,
  isNoAccessRule,
  resolveMemberAccess,
  type ResolvedMemberAccess,
  type StoredAccessGrant,
  type StoredAccessRule,
} from './rulesStore'
import type { DesiredEntitlement } from './types'

/**
 * Pure logic behind the access rulebook editor: the row tree, what each cell gives and
 * inherits, validation of one rule change, and an in-memory preview of its effect.
 * No I/O and no platform calls.
 */

export type RulebookMember = PolicyMember & { Name?: string | null }

export class RuleChangeError extends Error {
  readonly status: number
  constructor(message: string, status = 400) {
    super(message)
    this.name = 'RuleChangeError'
    this.status = status
  }
}

const SUBJECT_TYPES: readonly RuleSubjectType[] = ['default', 'governance_role', 'department', 'status', 'member']
/**
 * Department values that name a leadership position. Those members are covered by
 * the Leadership rows, so they only get a department row once a rule exists for them.
 */
const LEADERSHIP_DEPARTMENT_VALUES = new Set(['president', 'vice president'])

const MAX_SUBJECT_LENGTH = 200
const MAX_ROLE_LENGTH = 100
const MAX_LIST_ITEMS = 100
const MAX_LIST_ITEM_LENGTH = 254

const normalize = (value: unknown) => (typeof value === 'string' ? value.trim().toLowerCase() : '')

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value)

function departmentParts(member: PolicyMember): string[] {
  const raw = member.Department ?? member.department
  if (typeof raw !== 'string') return []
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

const memberName = (member: RulebookMember) => member.Name?.trim() || `Member #${member.id}`
const byName = (a: RulebookMember, b: RulebookMember) => memberName(a).localeCompare(memberName(b))

/** "Head of Legal & Finance" for a department, "Head of legal and finance" from a stored seat. */
function seatLabel(position: string, department?: string) {
  if (department?.trim()) return `Head of ${department.trim()}`
  const words = position.replace(/^head_of_/, '').replace(/_/g, ' ')
  return `Head of ${position === 'head_of_it' ? 'IT' : words.charAt(0).toUpperCase() + words.slice(1)}`
}

/**
 * The matrix rows, as a tree:
 * - Active members (the `default` rule), listing every active member;
 * - Leadership: President and Vice President, each listing its holder;
 * - Board members, listing one row per department head seat, each listing its holder;
 * - Departments, each listing its active members;
 * - one row per other status, listing its members.
 * Seats and departments that have a rule but no member stay listed.
 */
export function buildRulebookRows(
  members: readonly RulebookMember[],
  rules: readonly StoredAccessRule[],
): { groups: RulebookGroup[]; rows: RulebookRow[] } {
  const rows: RulebookRow[] = []
  const memberCounts = new Map<RulebookRowGroup, Set<number>>()
  const count = (group: RulebookRowGroup, list: readonly RulebookMember[]) => {
    const set = memberCounts.get(group) ?? new Set<number>()
    for (const member of list) set.add(member.id)
    memberCounts.set(group, set)
  }

  const addRow = (row: Omit<RulebookRow, 'subjectKey' | 'childCount' | 'depth'> & { depth?: number }) => {
    const parent = row.parentId ? rows.find((item) => item.id === row.parentId) : undefined
    const full: RulebookRow = {
      ...row,
      subjectKey: subjectKeyOf(row.subjectType, row.subjectValue),
      depth: row.depth ?? (parent ? parent.depth + 1 : 0),
      childCount: 0,
    }
    if (parent) parent.childCount += 1
    rows.push(full)
    return full
  }

  const addMembers = (
    parent: RulebookRow,
    list: readonly RulebookMember[],
    describe: (member: RulebookMember) => string | undefined,
  ) => {
    for (const member of [...list].sort(byName)) {
      addRow({
        id: `${parent.id}>member:${member.id}`,
        subjectType: 'member',
        subjectValue: String(member.id),
        label: memberName(member),
        description: describe(member),
        group: parent.group,
        parentId: parent.id,
        memberCount: 1,
      })
    }
  }

  const status = new Map(members.map((member) => [member, resolveMemberStatus(member)]))
  const active = members.filter((member) => status.get(member) === 'Active')
  const positions = new Map(active.map((member) => [member, resolveBoardPosition(member)]))
  const departmentsOf = (member: RulebookMember) => departmentParts(member).join(', ') || undefined
  const describeMember = (member: RulebookMember) =>
    [status.get(member) ?? ((member.Status ?? member.status)?.trim() || 'No status'), departmentsOf(member)]
      .filter(Boolean)
      .join(' · ')

  // Active members.
  const activeRow = addRow({
    id: 'default:*',
    subjectType: 'default',
    subjectValue: '*',
    label: RULEBOOK_GROUP_LABELS.active,
    group: 'active',
    parentId: null,
    memberCount: active.length,
  })
  addMembers(activeRow, active, departmentsOf)
  count('active', active)

  // Leadership seats.
  for (const seat of LEADERSHIP_SEATS) {
    const holders = active.filter((member) => positions.get(member) === seat.value)
    const row = addRow({
      id: `governance_role:${seat.value}`,
      subjectType: 'governance_role',
      subjectValue: seat.value,
      label: seat.label,
      description: holders.map(memberName).join(', ') || 'Vacant',
      group: 'leadership',
      parentId: null,
      depth: 0,
      memberCount: holders.length,
    })
    addMembers(row, holders, departmentsOf)
    count('leadership', holders)
  }

  // Board and the department head seats.
  const heads = active.filter((member) => {
    const position = positions.get(member)
    return position !== null && position !== undefined && position !== 'president' && position !== 'vice_president'
  })
  const boardOnly = active.filter((member) => {
    const position = positions.get(member)
    return position === null && normalize(member.Role ?? member.role) === 'board member'
  })
  const boardRow = addRow({
    id: `governance_role:${BOARD_ROW.value}`,
    subjectType: 'governance_role',
    subjectValue: BOARD_ROW.value,
    label: BOARD_ROW.label,
    group: 'board',
    parentId: null,
    memberCount: heads.length + boardOnly.length,
  })
  count('board', [...heads, ...boardOnly])
  const seats = new Map<string, { label: string; holders: RulebookMember[] }>()
  for (const member of heads) {
    const position = positions.get(member) as string
    const department = (member.Department ?? member.department ?? '').trim()
    const seat = seats.get(position) ?? { label: seatLabel(position, department), holders: [] }
    seat.holders.push(member)
    seats.set(position, seat)
  }
  for (const rule of rules) {
    if (rule.subject_type !== 'governance_role') continue
    const value = rule.subject_value.trim()
    if (value.startsWith('head_of_') && !seats.has(value)) seats.set(value, { label: seatLabel(value), holders: [] })
  }
  for (const [position, seat] of [...seats.entries()].sort((a, b) => a[1].label.localeCompare(b[1].label))) {
    const row = addRow({
      id: `governance_role:${position}`,
      subjectType: 'governance_role',
      subjectValue: position,
      label: seat.label,
      description: seat.holders.map(memberName).join(', ') || 'Vacant',
      group: 'board',
      parentId: boardRow.id,
      memberCount: seat.holders.length,
    })
    addMembers(row, seat.holders, departmentsOf)
  }
  // Board members without a department have no seat, so they are listed directly.
  addMembers(boardRow, boardOnly, () => 'Board member without a department')

  // Departments, with their active members.
  const departments = new Map<string, { value: string; fromRule: boolean; members: RulebookMember[] }>()
  for (const member of active) {
    for (const part of departmentParts(member)) {
      const key = part.toLowerCase()
      const entry = departments.get(key) ?? { value: part, fromRule: false, members: [] }
      entry.members.push(member)
      departments.set(key, entry)
    }
  }
  for (const member of members) {
    // A department only non-active members name still gets a row, so its rule stays reachable.
    for (const part of departmentParts(member)) {
      const key = part.toLowerCase()
      if (!departments.has(key)) departments.set(key, { value: part, fromRule: false, members: [] })
    }
  }
  for (const rule of rules) {
    if (rule.subject_type !== 'department') continue
    const value = rule.subject_value.trim()
    const key = value.toLowerCase()
    const entry = departments.get(key)
    // Saving must hit the stored row, so a rule's spelling wins over the members' spelling.
    if (!entry) departments.set(key, { value, fromRule: true, members: [] })
    else if (!entry.fromRule) Object.assign(entry, { value, fromRule: true })
  }
  const departmentEntries = [...departments.entries()]
    .filter(([key, entry]) => entry.fromRule || !LEADERSHIP_DEPARTMENT_VALUES.has(key))
    .sort((a, b) => a[1].value.localeCompare(b[1].value))
  for (const [, entry] of departmentEntries) {
    const row = addRow({
      id: `department:${entry.value.toLowerCase()}`,
      subjectType: 'department',
      subjectValue: entry.value,
      label: entry.value,
      group: 'departments',
      parentId: null,
      memberCount: entry.members.length,
    })
    addMembers(row, entry.members, (member) => {
      const position = positions.get(member)
      return position
        ? position === 'president'
          ? 'President'
          : position === 'vice_president'
            ? 'Vice President'
            : 'Head'
        : undefined
    })
    count('departments', entry.members)
  }

  // Every other status.
  for (const value of NON_ACTIVE_STATUSES) {
    const list = members.filter((member) => status.get(member) === value)
    const row = addRow({
      id: `status:${value}`,
      subjectType: 'status',
      subjectValue: value,
      label: value,
      group: 'statuses',
      parentId: null,
      memberCount: list.length,
    })
    addMembers(row, list, describeMember)
    count('statuses', list)
  }

  const groups = (Object.keys(RULEBOOK_GROUP_LABELS) as RulebookRowGroup[]).map((id) => ({
    id,
    label: RULEBOOK_GROUP_LABELS[id],
    memberCount: memberCounts.get(id)?.size ?? 0,
  }))
  return { groups, rows }
}

const LEVEL_LABELS = {
  member: "this member's own rule",
  explicit_grant: 'a personal grant',
  board: BOARD_ROW.label,
} as const

function sourceLabel(
  access: ResolvedMemberAccess,
  rowLabel: (subjectKey: string) => string | undefined,
): string | null {
  if (!access.level) return null
  const fromRow =
    access.rule && access.level !== 'member'
      ? rowLabel(subjectKeyOf(access.rule.subject_type, access.rule.subject_value))
      : undefined
  if (fromRow) return fromRow
  if (access.level === 'member' || access.level === 'explicit_grant' || access.level === 'board')
    return LEVEL_LABELS[access.level]
  const value = access.rule?.subject_value ?? ''
  if (access.level === 'status') return access.rule?.subject_type === 'default' ? RULEBOOK_GROUP_LABELS.active : value
  if (access.level === 'position') {
    return LEADERSHIP_SEATS.find((seat) => seat.value === value)?.label ?? seatLabel(value)
  }
  return value
}

function listsOf(metadata: Record<string, unknown>): AccessSummary['lists'] {
  const lists: AccessSummary['lists'] = {}
  for (const key of RULE_METADATA_LIST_KEYS) {
    const list = metadata[key]
    if (Array.isArray(list) && list.length) lists[key] = list.filter((item): item is string => typeof item === 'string')
  }
  return lists
}

const summarize = (
  access: ResolvedMemberAccess,
  rowLabel: (subjectKey: string) => string | undefined,
): AccessSummary => ({
  role: access.role,
  source: sourceLabel(access, rowLabel),
  lists: access.role ? listsOf(access.metadata) : {},
})

const sameLists = (a: AccessSummary['lists'], b: AccessSummary['lists']) =>
  RULE_METADATA_LIST_KEYS.every((key) => {
    const left = (a[key] ?? []).map(normalize).sort()
    const right = (b[key] ?? []).map(normalize).sort()
    return left.length === right.length && left.every((item, index) => item === right[index])
  })

const sameAccess = (a: AccessSummary, b: AccessSummary) =>
  normalize(a.role) === normalize(b.role) && sameLists(a.lists, b.lists)

/** Which row a row inherits from, for the rows that are not members. */
function parentSubjectKey(row: RulebookRow): string | null {
  if (row.subjectType === 'governance_role') {
    return row.subjectValue.startsWith('head_of_')
      ? subjectKeyOf('governance_role', BOARD_ROW.value)
      : subjectKeyOf('default', '*')
  }
  return row.subjectType === 'department' ? subjectKeyOf('default', '*') : null
}

/**
 * What every row gives on every platform, with and without its own rule. Member rows
 * run the real evaluator; the other rows follow the row they inherit from, so a
 * department or seat whose rule differs from the row above it is highlighted, and so
 * is a member whose personal grant changes what the rules give.
 */
export function buildRulebookCells(
  rows: readonly RulebookRow[],
  members: readonly RulebookMember[],
  rules: readonly StoredAccessRule[],
  grants: readonly StoredAccessGrant[],
  platformIds: readonly string[],
  options: {
    now?: () => Date
    /** Platforms that mirror another one's cells (Pitch follows Google Workspace). */
    derived?: Readonly<
      Record<string, { platformId: string; role: string; sourceName: string; exceptRoles?: readonly string[] }>
    >
  } = {},
): Record<string, Partial<Record<string, RulebookCell>>> {
  const cells: Record<string, Partial<Record<string, RulebookCell>>> = {}
  const membersById = new Map(members.map((member) => [String(member.id), member]))
  const subjectRows = new Map<string, RulebookRow>()
  for (const row of rows) if (!subjectRows.has(row.subjectKey)) subjectRows.set(row.subjectKey, row)

  const derived = options.derived ?? {}
  for (const platformId of platformIds) {
    if (derived[platformId]) continue
    const index = indexStoredRules(rules, grants, platformId, options.now)
    const rulesOnly = indexStoredRules(rules, [], platformId, options.now)
    const groupCells = new Map<string, RulebookCell>()

    const groupCell = (row: RulebookRow): RulebookCell => {
      const cached = groupCells.get(row.subjectKey)
      if (cached) return cached
      const parentKey = parentSubjectKey(row)
      const parentRow = parentKey ? subjectRows.get(parentKey) : undefined
      const inherited: AccessSummary = parentRow
        ? groupCell(parentRow).effective
        : { role: null, source: null, lists: {} }
      const rule = index.byKey.get(`${row.subjectType}|${normalize(row.subjectValue)}`)
      const role = rule?.target_role?.trim() || null
      let cell: RulebookCell
      if (rule && (role || isNoAccessRule(rule))) {
        const lists = role ? listsOf(isPlainObject(rule.metadata) ? rule.metadata : {}) : {}
        const merged: AccessSummary['lists'] = {}
        for (const key of RULE_METADATA_LIST_KEYS) {
          const all = [...(inherited.role ? (inherited.lists[key] ?? []) : []), ...(lists[key] ?? [])]
          const unique = [...new Map(all.map((item) => [normalize(item), item])).values()]
          if (role && unique.length) merged[key] = unique
        }
        const effective = { role, source: row.label, lists: merged }
        cell = { effective, inherited, differs: Boolean(parentRow) && normalize(role) !== normalize(inherited.role) }
      } else {
        cell = { effective: inherited, inherited, differs: false }
      }
      groupCells.set(row.subjectKey, cell)
      return cell
    }

    for (const [key, row] of subjectRows) {
      const target = (cells[key] ??= {})
      if (row.subjectType !== 'member') {
        target[platformId] = groupCell(row)
        continue
      }
      const member = membersById.get(row.subjectValue)
      if (!member) continue
      const rowLabel = (subjectKey: string) => subjectRows.get(subjectKey)?.label
      const effective = summarize(resolveMemberAccess(member, index), rowLabel)
      const inherited = summarize(resolveMemberAccess(member, index, { skipMember: true }), rowLabel)
      const hasRule = index.byKey.has(`member|${normalize(row.subjectValue)}`)
      const withoutGrant = summarize(resolveMemberAccess(member, rulesOnly), rowLabel)
      const granted = !sameAccess(effective, withoutGrant)
      target[platformId] = {
        effective,
        inherited,
        differs: granted || (hasRule && !sameAccess(effective, inherited)),
        ...(granted ? { withoutGrant } : {}),
      }
    }
  }

  // A derived platform has no rules: each cell shows what its source platform's cell gives.
  for (const platformId of platformIds) {
    const access = derived[platformId]
    if (!access) continue
    const excepted = new Set((access.exceptRoles ?? []).map((role) => role.trim().toUpperCase()))
    const mirror = (summary: AccessSummary): AccessSummary =>
      summary.role && !excepted.has(summary.role.trim().toUpperCase())
        ? { role: access.role, source: access.sourceName, lists: {} }
        : { role: null, source: null, lists: {} }
    for (const target of Object.values(cells)) {
      const sourceCell = target?.[access.platformId]
      if (!target || !sourceCell) continue
      const effective = mirror(sourceCell.effective)
      const inherited = mirror(sourceCell.inherited)
      const withoutGrant = sourceCell.withoutGrant && mirror(sourceCell.withoutGrant)
      const granted = withoutGrant !== undefined && effective.role !== withoutGrant.role
      target[platformId] = {
        effective,
        inherited,
        differs: granted || (sourceCell.differs && effective.role !== inherited.role),
        ...(granted ? { withoutGrant } : {}),
      }
    }
  }
  return cells
}

export function toRulebookRule(rule: StoredAccessRule): RulebookRule {
  return {
    id: rule.id,
    platformId: rule.platform_id,
    subjectType: rule.subject_type,
    subjectValue: rule.subject_value,
    targetRole: rule.target_role?.trim() || null,
    noAccess: isNoAccessRule(rule),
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
  const candidates = rules.filter((rule) => rule.platform_id === platformId && rule.subject_type === subjectType)
  if (subjectType !== 'department') {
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
      (subjectType === 'department'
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
    const text = typeof item === 'string' ? item.trim() : ''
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
  if (!isPlainObject(body)) throw new RuleChangeError('Send the rule change as a JSON object.')
  const { platformId, subjectType, subjectValue, targetRole, noAccess, enabled, expectedVersion, metadataPatch } = body

  if (typeof platformId !== 'string' || !platformId.trim()) throw new RuleChangeError('Choose a platform.')
  if (!SUBJECT_TYPES.includes(subjectType as RuleSubjectType)) throw new RuleChangeError('Unknown rule row.')
  if (typeof subjectValue !== 'string' || !subjectValue.trim() || subjectValue.length > MAX_SUBJECT_LENGTH) {
    throw new RuleChangeError('Unknown rule row.')
  }
  if (targetRole !== null && (typeof targetRole !== 'string' || targetRole.length > MAX_ROLE_LENGTH)) {
    throw new RuleChangeError('Choose a role from the list, or Not set.')
  }
  if (noAccess !== undefined && typeof noAccess !== 'boolean') throw new RuleChangeError('No access must be on or off.')
  if (typeof enabled !== 'boolean') throw new RuleChangeError('Say whether the rule is enabled.')
  if (expectedVersion !== null && !(Number.isInteger(expectedVersion) && (expectedVersion as number) >= 1)) {
    throw new RuleChangeError('Reload the rules and try again.')
  }

  const patch: RuleMetadataPatch = {}
  if (metadataPatch !== undefined) {
    if (!isPlainObject(metadataPatch)) throw new RuleChangeError('Unsupported rule settings.')
    for (const [key, value] of Object.entries(metadataPatch)) {
      if (key === 'replaceLists') {
        if (typeof value !== 'boolean') throw new RuleChangeError('Replace inherited lists must be on or off.')
        patch.replaceLists = value
      } else if ((RULE_METADATA_LIST_KEYS as readonly string[]).includes(key)) {
        patch[key as RuleMetadataListKey] = parseList(key as RuleMetadataListKey, value)
      } else {
        throw new RuleChangeError('Only groups, teams, collections and teamspaces can be edited here.')
      }
    }
  }

  const role = typeof targetRole === 'string' && targetRole.trim() ? targetRole.trim() : null
  return {
    platformId: platformId.trim(),
    subjectType: subjectType as RuleSubjectType,
    subjectValue: subjectValue.trim(),
    targetRole: role,
    noAccess: role === null && noAccess === true,
    enabled,
    metadataPatch: patch,
    expectedVersion: expectedVersion as number | null,
  }
}

const derivedSourceName = (platformId: string) => (platformId === 'google-workspace' ? 'Google Workspace' : platformId)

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
  if (!platform) throw new RuleChangeError('Unknown platform.')
  if (platform.derivedFrom) {
    throw new RuleChangeError(
      `${platform.name} follows ${derivedSourceName(platform.derivedFrom.platformId)} and has no rules of its own.`,
    )
  }
  if (change.targetRole !== null) {
    const role = platform.roles.find((item) => item.id === change.targetRole)
    // A disabled role is refused unless the stored rule already has it, so other edits still save.
    const keeps = existing?.target_role?.trim() === change.targetRole
    if (!role) throw new RuleChangeError(`"${change.targetRole}" is not a ${platform.name} role.`)
    if (role.disabled && !keeps)
      throw new RuleChangeError(role.note ?? `${role.label} can't be assigned on ${platform.name}.`)
  }
  const row = findRow(rows, change.subjectType, change.subjectValue)
  if (!row) throw new RuleChangeError('This row is not in the rulebook.')
  if (!ruleSubjectAllowed(platform, change.subjectType, row.subjectValue)) {
    throw new RuleChangeError(`${platform.name} can only be set for its seats or a single member.`)
  }
  if (change.metadataPatch.replaceLists !== undefined && change.subjectType !== 'member') {
    throw new RuleChangeError("Only a member's rule can replace the lists it inherits.")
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
  options: { noAccess?: boolean } = {},
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...current }
  // Replaced by status and member rules; dropped on the next save of any rule that still has it.
  delete next.allowAdvisors
  if (options.noAccess) next[NO_ACCESS_METADATA_KEY] = true
  else delete next[NO_ACCESS_METADATA_KEY]
  if (patch.replaceLists === true) next[REPLACE_LISTS_METADATA_KEY] = true
  else if (patch.replaceLists === false) delete next[REPLACE_LISTS_METADATA_KEY]
  for (const key of RULE_METADATA_LIST_KEYS) {
    const list = patch[key]
    if (list === undefined || (list.length === 0 && !(key in current))) continue
    next[key] = list
  }
  return next
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`
  if (isPlainObject(value)) {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`)
      .join(',')}}`
  }
  return JSON.stringify(value) ?? 'null'
}

interface RuleSavePlan {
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
  const adjustsLists =
    change.subjectType === 'member' &&
    RULE_METADATA_LIST_KEYS.some(
      (key) => (change.metadataPatch[key]?.length ?? 0) > 0 || change.metadataPatch.replaceLists,
    )
  if (!existing && change.targetRole === null && !change.noAccess && !adjustsLists) {
    throw new RuleChangeError('Choose a role or No access to create this rule.')
  }
  const currentMetadata = existing && isPlainObject(existing.metadata) ? existing.metadata : {}
  const metadata = mergeRuleMetadata(currentMetadata, change.metadataPatch, { noAccess: change.noAccess })
  const proposed: StoredAccessRule = {
    id: existing?.id ?? 'proposed-rule',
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
      if (typeof item === 'string' && item.trim()) values.set(item.trim().toLowerCase(), item.trim())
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
  const nextRules = replacesId ? rules.map((rule) => (rule.id === replacesId ? proposed : rule)) : [...rules, proposed]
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
    if (!was) kind = 'gain'
    else if (!will) kind = 'lose'
    else if (normalize(was.targetRole) !== normalize(will.targetRole)) kind = 'role'
    else if (added.length || removed.length) kind = 'details'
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
