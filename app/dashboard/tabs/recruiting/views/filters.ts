// Filter builder model: a root AND/OR group of rules and nested groups, with type-aware operators
// (plan 8.3), plus the quick-filter chips. Pure so it can be unit tested and stored in views/URLs.
import {
  normalizeDepartmentName,
  RECRUITING_REQUIRED_REVIEWS,
  RECRUITING_WAITING_RED_DAYS,
  type RecruitingDepartment,
} from '@/lib/recruiting/constants'
import { getColumn, type ColumnKind, type ColumnValue } from './columns'
import type { RecruitingRow, RecruitingViewContext } from './rowModel'

export type FilterOperator =
  | 'contains' | 'not_contains' | 'is' | 'is_not' | 'is_any_of'
  | 'eq' | 'neq' | 'gt' | 'gte' | 'lt' | 'lte'
  | 'before' | 'after' | 'on'
  | 'is_true' | 'is_false'
  | 'is_me' | 'is_not_me' | 'contains_me' | 'count_gte'
  | 'is_empty' | 'is_not_empty'

export type FilterRule = { kind: 'rule'; column: string; operator: FilterOperator; value?: string | number | string[] | null }
export type FilterGroup = { kind: 'group'; conjunction: 'and' | 'or'; children: (FilterRule | FilterGroup)[] }

export const OPERATOR_LABELS: Record<FilterOperator, string> = {
  contains: 'contains', not_contains: 'does not contain', is: 'is', is_not: 'is not', is_any_of: 'is any of',
  eq: '=', neq: '≠', gt: '>', gte: '≥', lt: '<', lte: '≤',
  before: 'is before', after: 'is after', on: 'is on',
  is_true: 'is yes', is_false: 'is no',
  is_me: 'is me', is_not_me: 'is not me', contains_me: 'includes me', count_gte: 'count ≥',
  is_empty: 'is empty', is_not_empty: 'is not empty',
}

export const OPERATORS_BY_KIND: Record<ColumnKind, FilterOperator[]> = {
  text: ['contains', 'not_contains', 'is', 'is_not', 'is_empty', 'is_not_empty'],
  number: ['eq', 'neq', 'gte', 'lte', 'gt', 'lt', 'is_empty', 'is_not_empty'],
  date: ['before', 'after', 'on', 'is_empty', 'is_not_empty'],
  boolean: ['is_true', 'is_false', 'is_empty'],
  enum: ['is', 'is_not', 'is_any_of', 'is_empty', 'is_not_empty'],
  member: ['is_me', 'is_not_me', 'is', 'is_not', 'is_empty', 'is_not_empty'],
  members: ['contains_me', 'contains', 'not_contains', 'count_gte', 'is_empty', 'is_not_empty'],
  tags: ['contains', 'not_contains', 'is_empty', 'is_not_empty'],
}

/** Operators that need no value. */
export const VALUELESS_OPERATORS = new Set<FilterOperator>(['is_true', 'is_false', 'is_me', 'is_not_me', 'contains_me', 'is_empty', 'is_not_empty'])

export const emptyFilter = (): FilterGroup => ({ kind: 'group', conjunction: 'and', children: [] })

export function isFilterEmpty(group: FilterGroup | null | undefined): boolean {
  return !group || group.children.every((child) => (child.kind === 'group' ? isFilterEmpty(child) : false))
}

export function countRules(group: FilterGroup): number {
  return group.children.reduce((sum, child) => sum + (child.kind === 'group' ? countRules(child) : 1), 0)
}

const isEmptyValue = (value: ColumnValue) =>
  value === null || value === undefined || value === '' || (Array.isArray(value) && value.length === 0)

const lower = (value: unknown) => String(value ?? '').toLowerCase()

const dayOf = (iso: string) => iso.slice(0, 10)

function normalizeColumnId(columnId: string): string {
  if (!columnId.startsWith('dept:')) return columnId
  const normalized = normalizeDepartmentName(columnId.slice(5))
  return normalized ? `dept:${normalized}` : columnId
}

function normalizeDepartmentTarget(target: unknown): string {
  const raw = String(target ?? '')
  return normalizeDepartmentName(raw) ?? raw
}

/** Evaluates one rule. Rules with a missing value (still being edited) match everything. */
export function matchesRule(row: RecruitingRow, rule: FilterRule, context: RecruitingViewContext): boolean {
  const columnId = normalizeColumnId(rule.column)
  const column = getColumn(columnId)
  if (!column) return true
  const value = column.value(row, context)
  const target = rule.value
  const needsValue = !VALUELESS_OPERATORS.has(rule.operator)
  if (needsValue && (target === undefined || target === null || target === '' || (Array.isArray(target) && target.length === 0))) return true

  if (columnId === 'top_department') {
    switch (rule.operator) {
      case 'is_empty': return row.topDepartments.length === 0
      case 'is_not_empty': return row.topDepartments.length > 0
      case 'is': return row.topDepartments.includes(normalizeDepartmentTarget(target) as RecruitingDepartment)
      case 'is_not': return !row.topDepartments.includes(normalizeDepartmentTarget(target) as RecruitingDepartment)
      case 'is_any_of': {
        const options = (Array.isArray(target) ? target : [target]).map(normalizeDepartmentTarget)
        return row.topDepartments.some((dept) => options.includes(dept))
      }
      default: break
    }
  }

  if (columnId === 'final_department') {
    switch (rule.operator) {
      case 'is': return String(value ?? '') === normalizeDepartmentTarget(target)
      case 'is_not': return String(value ?? '') !== normalizeDepartmentTarget(target)
      case 'is_any_of': {
        const options = (Array.isArray(target) ? target : [target]).map(normalizeDepartmentTarget)
        return value !== null && options.includes(String(value))
      }
      default: break
    }
  }

  switch (rule.operator) {
    case 'is_empty': return isEmptyValue(value)
    case 'is_not_empty': return !isEmptyValue(value)
    case 'is_true': return value === true
    case 'is_false': return value === false
    case 'is_me': return value === context.viewerId
    case 'is_not_me': return value !== context.viewerId
    case 'contains_me': return Array.isArray(value) && (value as number[]).includes(context.viewerId)
    case 'count_gte': return Array.isArray(value) && value.length >= Number(target)
    case 'contains':
      if (Array.isArray(value)) return (value as (string | number)[]).some((entry) => String(entry) === String(target))
      return lower(value).includes(lower(target))
    case 'not_contains':
      if (Array.isArray(value)) return !(value as (string | number)[]).some((entry) => String(entry) === String(target))
      return !lower(value).includes(lower(target))
    case 'is':
      if (column.kind === 'member') return value === Number(target)
      if (column.kind === 'text') return lower(value).trim() === lower(target).trim()
      return String(value ?? '') === String(target)
    case 'is_not':
      if (column.kind === 'member') return value !== Number(target)
      if (column.kind === 'text') return lower(value).trim() !== lower(target).trim()
      return String(value ?? '') !== String(target)
    case 'is_any_of': {
      const options = Array.isArray(target) ? target.map(String) : [String(target)]
      return value !== null && options.includes(String(value))
    }
    case 'eq': return typeof value === 'number' && value === Number(target)
    case 'neq': return typeof value !== 'number' || value !== Number(target)
    case 'gt': return typeof value === 'number' && value > Number(target)
    case 'gte': return typeof value === 'number' && value >= Number(target)
    case 'lt': return typeof value === 'number' && value < Number(target)
    case 'lte': return typeof value === 'number' && value <= Number(target)
    case 'before': return typeof value === 'string' && dayOf(value) < String(target)
    case 'after': return typeof value === 'string' && dayOf(value) > String(target)
    case 'on': return typeof value === 'string' && dayOf(value) === String(target)
  }
}

export function matchesGroup(row: RecruitingRow, group: FilterGroup, context: RecruitingViewContext): boolean {
  const children = group.children.filter((child) => child.kind === 'rule' || !isFilterEmpty(child))
  if (!children.length) return true
  const test = (child: FilterRule | FilterGroup) =>
    child.kind === 'group' ? matchesGroup(row, child, context) : matchesRule(row, child, context)
  return group.conjunction === 'or' ? children.some(test) : children.every(test)
}

// ---------------------------------------------------------------------------------------------
// Quick-filter chips
// ---------------------------------------------------------------------------------------------

export type QuickChip = {
  id: string
  label: string
  test: (row: RecruitingRow, context: RecruitingViewContext) => boolean
}

const isActive = (row: RecruitingRow) => row.item.outcome === null

export const QUICK_CHIPS: QuickChip[] = [
  { id: 'needs_my_review', label: 'Needs my review', test: (row) => isActive(row) && row.item.stage === 'applied' && row.item.my_review_state === null },
  { id: 'under_2_reviews', label: `Fewer than ${RECRUITING_REQUIRED_REVIEWS} reviews`, test: (row) => isActive(row) && row.item.review_count < RECRUITING_REQUIRED_REVIEWS },
  { id: 'potential_2', label: 'Potential ≥ 2', test: (row) => row.potentialCount >= 2 },
  { id: 'knockout', label: 'Has knockout warning', test: (row) => row.knockout },
  { id: 'owner_me', label: "I'm the owner", test: (row, context) => row.item.owner_member_id === context.viewerId },
  { id: 'waiting_us_7', label: `Waiting on us ${RECRUITING_WAITING_RED_DAYS}+ days`, test: (row) => row.indicators.waitingOn === 'board' && (row.indicators.daysWaiting ?? 0) >= RECRUITING_WAITING_RED_DAYS },
]

export const QUICK_CHIP_BY_ID: Record<string, QuickChip> = Object.fromEntries(QUICK_CHIPS.map((chip) => [chip.id, chip]))

/** Free-text search over name, email, reference, subject, university and top departments. */
export function matchesSearch(row: RecruitingRow, search: string): boolean {
  const query = search.trim().toLowerCase()
  if (!query) return true
  const { item } = row
  return [item.full_name, item.email, item.reference, item.subject, item.university, item.university_other, row.topDepartment]
    .some((value) => value?.toLowerCase().includes(query))
}

export function filterRows(
  rows: RecruitingRow[],
  options: { filter: FilterGroup; chips: string[]; search: string; includeTests?: boolean },
  context: RecruitingViewContext,
): RecruitingRow[] {
  const chips = options.chips.map((id) => QUICK_CHIP_BY_ID[id]).filter(Boolean)
  const includeTests = options.includeTests === true
  return rows.filter(
    (row) =>
      (includeTests || row.item.is_test !== true) &&
      matchesSearch(row, options.search) &&
      chips.every((chip) => chip.test(row, context)) &&
      matchesGroup(row, options.filter, context),
  )
}

/** Drops rules whose column or operator is unknown (e.g. from an old saved view or a hand-edited URL). */
export function sanitizeFilter(input: unknown, depth = 0): FilterGroup {
  const group = emptyFilter()
  if (!input || typeof input !== 'object') return group
  const raw = input as Partial<FilterGroup>
  group.conjunction = raw.conjunction === 'or' ? 'or' : 'and'
  for (const child of Array.isArray(raw.children) ? raw.children.slice(0, 30) : []) {
    if (!child || typeof child !== 'object') continue
    if (child.kind === 'group' && depth < 2) group.children.push(sanitizeFilter(child, depth + 1))
    if (child.kind === 'rule') {
      const columnId = typeof child.column === 'string' ? normalizeColumnId(child.column) : ''
      const column = getColumn(columnId)
      if (!column || !OPERATORS_BY_KIND[column.kind].includes(child.operator)) continue
      let value = child.value
      if (columnId === 'top_department' || columnId === 'final_department') {
        if (typeof value === 'string') value = normalizeDepartmentName(value) ?? value
        else if (Array.isArray(value)) value = value.map((entry) => (typeof entry === 'string' ? (normalizeDepartmentName(entry) ?? entry) : entry))
      }
      const okValue = value === undefined || value === null || typeof value === 'string' || typeof value === 'number' ||
        (Array.isArray(value) && value.every((entry) => typeof entry === 'string'))
      group.children.push({ kind: 'rule', column: columnId, operator: child.operator, ...(okValue && value !== undefined ? { value } : {}) })
    }
  }
  return group
}
