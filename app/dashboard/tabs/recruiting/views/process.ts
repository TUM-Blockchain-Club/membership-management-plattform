// Multi-sort and group-by for the applications views. Empty values always sort last.
import { RECRUITING_STATUSES } from '@/lib/recruiting/indicators'
import { getColumn, labelForValue, type ColumnValue } from './columns'
import type { RecruitingRow, RecruitingViewContext } from './rowModel'

export type SortRule = { id: string; desc: boolean }

const isEmpty = (value: ColumnValue) => value === null || value === undefined || value === '' || (Array.isArray(value) && value.length === 0)

function compareValues(a: ColumnValue, b: ColumnValue, kind: string, context: RecruitingViewContext): number {
  if (Array.isArray(a) || Array.isArray(b)) return (Array.isArray(a) ? a.length : 0) - (Array.isArray(b) ? b.length : 0)
  if (typeof a === 'number' && typeof b === 'number') return a - b
  if (typeof a === 'boolean' && typeof b === 'boolean') return Number(a) - Number(b)
  if (kind === 'date') return Date.parse(String(a)) - Date.parse(String(b))
  if (kind === 'member') {
    const name = (value: ColumnValue) => (typeof value === 'number' ? context.members[value]?.name ?? '' : '')
    return name(a).localeCompare(name(b), 'en', { sensitivity: 'base' })
  }
  return String(a).localeCompare(String(b), 'en', { sensitivity: 'base', numeric: true })
}

/** Stable multi-column sort; unknown columns are ignored. */
export function sortRows(rows: RecruitingRow[], sorts: SortRule[], context: RecruitingViewContext): RecruitingRow[] {
  const rules = sorts.map((sort) => ({ sort, column: getColumn(sort.id) })).filter((rule) => rule.column)
  if (!rules.length) return rows
  return rows
    .map((row, index) => ({ row, index, values: rules.map(({ column }) => column!.value(row, context)) }))
    .sort((left, right) => {
      for (let i = 0; i < rules.length; i++) {
        const a = left.values[i]
        const b = right.values[i]
        const emptyA = isEmpty(a)
        const emptyB = isEmpty(b)
        if (emptyA || emptyB) {
          if (emptyA && emptyB) continue
          return emptyA ? 1 : -1
        }
        const result = compareValues(a, b, rules[i].column!.kind, context)
        if (result !== 0) return rules[i].sort.desc ? -result : result
      }
      return left.index - right.index
    })
    .map((entry) => entry.row)
}

export type RowGroup = { key: string; label: string; rows: RecruitingRow[] }

/** Groups rows by a column's value, in the column's option order (status order for Status). */
export function groupRows(rows: RecruitingRow[], columnId: string | null, context: RecruitingViewContext): RowGroup[] {
  const column = columnId ? getColumn(columnId) : undefined
  if (!column) return [{ key: '__all', label: 'All', rows }]
  const groups = new Map<string, RowGroup>()
  for (const row of rows) {
    const value = column.value(row, context)
    const key = isEmpty(value) ? '__empty' : Array.isArray(value) ? String(value.length) : String(value)
    const label = Array.isArray(value) ? `${value.length}` : labelForValue(column, value, context)
    const group = groups.get(key)
    if (group) group.rows.push(row)
    else groups.set(key, { key, label, rows: [row] })
  }
  const order = column.id === 'status' ? [...RECRUITING_STATUSES] : column.options?.map((option) => option.value)
  const rank = (key: string) => {
    if (key === '__empty') return Number.MAX_SAFE_INTEGER
    if (column.kind === 'boolean') return key === 'true' ? 0 : 1
    const index = order?.indexOf(key) ?? -1
    return index === -1 ? Number.MAX_SAFE_INTEGER - 1 : index
  }
  return [...groups.values()].sort((a, b) => rank(a.key) - rank(b.key) || a.label.localeCompare(b.label))
}
