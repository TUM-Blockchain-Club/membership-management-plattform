// Column registry for the applications views (plan 8.3). Pure: every column says how to read its
// value for filtering/sorting/grouping and how to print it (CSV, group labels). Cell rendering
// lives in ../table/cells.tsx.
import { RECRUITING_CV_STATUSES, RECRUITING_DEPARTMENTS, RECRUITING_FINAL_DEPARTMENTS, RECRUITING_SOURCES } from '@/lib/recruiting/constants'
import { RECRUITING_STATUSES, RECRUITING_STATUS_LABELS } from '@/lib/recruiting/indicators'
import { RECRUITING_WARNING_LABELS, type RecruitingWarningKey } from '@/lib/recruiting/knockouts'
import { RECOMMENDATION_LABELS } from '@/lib/recruiting/rubric'
import { RECRUITING_REQUIRED_REVIEWS, RECRUITING_RECOMMENDATIONS } from '@/lib/recruiting/constants'
import { memberName, type RecruitingRow, type RecruitingViewContext } from './rowModel'

export type ColumnKind = 'text' | 'number' | 'date' | 'boolean' | 'enum' | 'member' | 'members' | 'tags'

export type ColumnValue = string | number | boolean | null | number[] | string[]

export type ColumnOption = { value: string; label: string }

export type RecruitingColumn = {
  id: string
  label: string
  kind: ColumnKind
  /** Value used by filters, sorting and grouping. Dates are ISO strings; members are ids. */
  value: (row: RecruitingRow, context: RecruitingViewContext) => ColumnValue
  /** Human-readable text (CSV, group headers). */
  format?: (row: RecruitingRow, context: RecruitingViewContext) => string
  options?: ColumnOption[]
  width: number
  minWidth?: number
  groupable?: boolean
  /** Always visible (cannot be hidden). */
  required?: boolean
}

const yesNo = (value: boolean | null) => (value === null ? '' : value ? 'Yes' : 'No')
const dateOnly = (value: string | null) => (value ? value.slice(0, 10) : '')

export const STATUS_OPTIONS: ColumnOption[] = RECRUITING_STATUSES.map((value) => ({ value, label: RECRUITING_STATUS_LABELS[value] }))
const DEPARTMENT_OPTIONS: ColumnOption[] = RECRUITING_DEPARTMENTS.map((value) => ({ value, label: value }))
const FINAL_DEPARTMENT_OPTIONS: ColumnOption[] = RECRUITING_FINAL_DEPARTMENTS.map((value) => ({ value, label: value }))
const WARNING_OPTIONS: ColumnOption[] = (Object.keys(RECRUITING_WARNING_LABELS) as RecruitingWarningKey[]).map((value) => ({
  value,
  label: RECRUITING_WARNING_LABELS[value].label,
}))
const SOURCE_LABELS: Record<string, string> = { website: 'Website', manual: 'Added manually', import: 'Imported' }
const CV_LABELS: Record<string, string> = { ok: 'OK', pending_check: 'Being checked', invalid: 'Invalid', missing: 'Missing' }

export function departmentColumnId(department: string): string {
  return `dept:${department}`
}

export const RECRUITING_COLUMNS: RecruitingColumn[] = [
  { id: 'name', label: 'Name', kind: 'text', width: 200, minWidth: 140, required: true, value: (r) => r.item.full_name },
  { id: 'status', label: 'Status', kind: 'enum', width: 130, groupable: true, options: STATUS_OPTIONS, value: (r) => r.indicators.status, format: (r) => r.indicators.statusLabel },
  { id: 'warnings', label: 'Warnings', kind: 'tags', width: 170, options: WARNING_OPTIONS, value: (r) => r.warnings.map((w) => w.key), format: (r) => r.warnings.map((w) => w.label).join('; ') },
  { id: 'knockout', label: 'Knockout warning', kind: 'boolean', width: 110, groupable: true, value: (r) => r.knockout, format: (r) => yesNo(r.knockout) },
  { id: 'reviews', label: 'Reviews', kind: 'number', width: 90, value: (r) => r.item.review_count, format: (r) => `${r.item.review_count}/${RECRUITING_REQUIRED_REVIEWS}` },
  { id: 'my_review', label: 'My review', kind: 'enum', width: 110, groupable: true,
    options: [{ value: 'submitted', label: 'Reviewed' }, { value: 'skipped', label: 'Skipped' }, { value: 'none', label: 'Not yet' }],
    value: (r) => r.item.my_review_state ?? 'none',
    format: (r) => (r.item.my_review_state === 'submitted' ? 'Reviewed' : r.item.my_review_state === 'skipped' ? 'Skipped' : 'Not yet') },
  { id: 'average_score', label: 'Avg. score', kind: 'number', width: 100, value: (r) => r.item.average_score, format: (r) => (r.item.average_score === null ? '' : r.item.average_score.toFixed(2)) },
  { id: 'recommendation', label: 'Recommendations', kind: 'number', width: 150,
    // Sorts by net support: yes votes minus no votes (strong votes count double).
    value: (r) => {
      const t = r.item.recommendation_tally
      return t ? t.strong_yes * 2 + t.yes - t.no - t.strong_no * 2 : null
    },
    format: (r) => {
      const t = r.item.recommendation_tally
      return t ? RECRUITING_RECOMMENDATIONS.filter((key) => t[key] > 0).map((key) => `${RECOMMENDATION_LABELS[key]}: ${t[key]}`).join(', ') : ''
    } },
  { id: 'potential', label: 'Potential', kind: 'members', width: 130, value: (r) => r.item.potential_mark_member_ids,
    format: (r, c) => r.item.potential_mark_member_ids.map((id) => memberName(c, id)).join('; ') },
  { id: 'owner', label: 'Owner', kind: 'member', width: 150, groupable: true, value: (r) => r.item.owner_member_id, format: (r, c) => memberName(c, r.item.owner_member_id) },
  { id: 'co_interviewers', label: 'Co-interviewer', kind: 'members', width: 150, value: (r) => r.item.co_interviewer_member_ids,
    format: (r, c) => r.item.co_interviewer_member_ids.map((id) => memberName(c, id)).join('; ') },
  { id: 'email', label: 'Email', kind: 'text', width: 220, value: (r) => r.item.email },
  { id: 'top_department', label: 'Top department', kind: 'enum', width: 150, groupable: true, options: DEPARTMENT_OPTIONS, value: (r) => r.topDepartment },
  ...RECRUITING_DEPARTMENTS.map<RecruitingColumn>((department) => ({
    id: departmentColumnId(department), label: department, kind: 'number', width: 110,
    value: (r) => r.item.department_ratings?.[department] ?? null,
  })),
  { id: 'university', label: 'University', kind: 'enum', width: 120, groupable: true,
    options: [{ value: 'TUM', label: 'TUM' }, { value: 'LMU', label: 'LMU' }, { value: 'Other', label: 'Other' }],
    value: (r) => r.item.university, format: (r) => (r.item.university === 'Other' && r.item.university_other ? `Other (${r.item.university_other})` : r.item.university ?? '') },
  { id: 'subject', label: 'Subject', kind: 'text', width: 180, value: (r) => r.item.subject },
  { id: 'degree', label: 'Degree', kind: 'enum', width: 110, groupable: true,
    options: ['Bachelor', 'Master', 'PhD', 'Other'].map((value) => ({ value, label: value })),
    value: (r) => r.item.degree, format: (r) => (r.item.degree === 'Other' && r.item.degree_other ? `Other (${r.item.degree_other})` : r.item.degree ?? '') },
  { id: 'semester', label: 'Semester', kind: 'enum', width: 100, groupable: true,
    options: [...['1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11+'].map((value) => ({ value, label: value })), { value: 'not_enrolled', label: 'Not enrolled' }],
    value: (r) => r.item.semester, format: (r) => (r.item.semester === 'not_enrolled' ? 'Not enrolled' : r.item.semester ?? '') },
  { id: 'hours_per_week', label: 'Hours/week', kind: 'number', width: 100, value: (r) => r.item.hours_per_week },
  { id: 'in_munich', label: 'In Munich', kind: 'boolean', width: 100, groupable: true, value: (r) => r.item.in_munich, format: (r) => yesNo(r.item.in_munich) },
  { id: 'onboarding_available', label: 'Onboarding', kind: 'boolean', width: 110, groupable: true, value: (r) => r.item.onboarding_available, format: (r) => yesNo(r.item.onboarding_available) },
  { id: 'hackathon_before', label: 'Hackathon', kind: 'boolean', width: 100, groupable: true, value: (r) => r.item.hackathon_before, format: (r) => yesNo(r.item.hackathon_before) },
  { id: 'source', label: 'Source', kind: 'enum', width: 130, groupable: true,
    options: RECRUITING_SOURCES.map((value) => ({ value, label: SOURCE_LABELS[value] })), value: (r) => r.item.source, format: (r) => SOURCE_LABELS[r.item.source] ?? r.item.source },
  { id: 'submitted_at', label: 'Applied on', kind: 'date', width: 120, value: (r) => r.item.submitted_at, format: (r) => dateOnly(r.item.submitted_at) },
  { id: 'days_since_applied', label: 'Days since applied', kind: 'number', width: 100, value: (r) => r.indicators.daysSinceApplied },
  { id: 'interview_at', label: 'Interview', kind: 'date', width: 150, value: (r) => r.item.interview_at, format: (r) => (r.item.interview_at ? r.item.interview_at.slice(0, 16).replace('T', ' ') : '') },
  { id: 'last_reply', label: 'Last reply (days)', kind: 'number', width: 110, value: (r) => r.indicators.daysSinceLastReply },
  { id: 'waiting_on', label: 'Waiting on', kind: 'enum', width: 120, groupable: true,
    options: [{ value: 'board', label: 'Us' }, { value: 'applicant', label: 'Applicant' }],
    value: (r) => r.indicators.waitingOn, format: (r) => (r.indicators.waitingOn === 'board' ? 'Us' : r.indicators.waitingOn === 'applicant' ? 'Applicant' : '') },
  { id: 'days_waiting', label: 'Days waiting', kind: 'number', width: 100, value: (r) => r.indicators.daysWaiting },
  { id: 'follow_up_count', label: 'Follow-ups', kind: 'number', width: 100, value: (r) => r.item.follow_up_count },
  { id: 'unresponsive', label: 'Unresponsive', kind: 'boolean', width: 110, groupable: true, value: (r) => r.indicators.unresponsive, format: (r) => yesNo(r.indicators.unresponsive) },
  { id: 'cv_status', label: 'CV', kind: 'enum', width: 110, groupable: true,
    options: RECRUITING_CV_STATUSES.map((value) => ({ value, label: CV_LABELS[value] })), value: (r) => r.item.cv_status, format: (r) => CV_LABELS[r.item.cv_status] ?? r.item.cv_status },
  { id: 'final_department', label: 'Final department', kind: 'enum', width: 150, groupable: true, options: FINAL_DEPARTMENT_OPTIONS, value: (r) => r.item.final_department },
  { id: 'reference', label: 'Reference', kind: 'text', width: 140, value: (r) => r.item.reference },
]

export const COLUMN_BY_ID: Record<string, RecruitingColumn> = Object.fromEntries(RECRUITING_COLUMNS.map((column) => [column.id, column]))

export const ALL_COLUMN_IDS = RECRUITING_COLUMNS.map((column) => column.id)

export const DEFAULT_VISIBLE_COLUMNS = [
  'name', 'status', 'warnings', 'reviews', 'average_score', 'potential', 'owner', 'top_department',
  'university', 'submitted_at', 'waiting_on', 'days_waiting', 'cv_status',
]

export function getColumn(id: string): RecruitingColumn | undefined {
  return COLUMN_BY_ID[id]
}

/** Display text of a column for one row. */
export function formatColumn(column: RecruitingColumn, row: RecruitingRow, context: RecruitingViewContext): string {
  if (column.format) return column.format(row, context)
  const value = column.value(row, context)
  if (value === null || value === undefined) return ''
  if (Array.isArray(value)) return value.join('; ')
  if (typeof value === 'boolean') return yesNo(value)
  if (column.kind === 'enum') return column.options?.find((option) => option.value === value)?.label ?? String(value)
  return String(value)
}

/** Human label for a raw value (filter chips, group headers). */
export function labelForValue(column: RecruitingColumn, value: ColumnValue, context: RecruitingViewContext): string {
  if (value === null || value === undefined || value === '') return 'Empty'
  if (typeof value === 'boolean') return value ? 'Yes' : 'No'
  if (column.kind === 'member' && typeof value === 'number') return memberName(context, value)
  if (column.options) return column.options.find((option) => option.value === value)?.label ?? String(value)
  return String(value)
}
