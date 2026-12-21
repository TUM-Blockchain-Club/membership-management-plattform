// View state (table/board, columns, widths, sorts, filters, chips, group-by, density, search), the
// built-in shared views, saved-view config conversion and the URL round-trip.
//
// URL: `?view=<built-in key or saved view id>` selects a view; `&vs=<base64url JSON>` carries the
// changes on top of it, so any filtered state can be shared as a link. `?app=<id>` (side panel)
// and `?cycle=` are independent of the view.
import { normalizeDepartmentName } from '@/lib/recruiting/constants'
import type { RecruitingSavedViewConfig, RecruitingSavedViewRow } from '@/lib/recruiting/types'
import { ALL_COLUMN_IDS, COLUMN_BY_ID, DEFAULT_VISIBLE_COLUMNS } from './columns'
import { emptyFilter, QUICK_CHIP_BY_ID, sanitizeFilter, type FilterGroup } from './filters'
import type { SortRule } from './process'

export type ViewType = 'table' | 'board'
export type Density = 'compact' | 'comfortable'

export type ViewState = {
  type: ViewType
  /** Visible columns in display order. */
  columns: string[]
  widths: Record<string, number>
  sorts: SortRule[]
  filter: FilterGroup
  chips: string[]
  groupBy: string | null
  density: Density
  search: string
}

export const DEFAULT_VIEW_STATE: ViewState = {
  type: 'table',
  columns: DEFAULT_VISIBLE_COLUMNS,
  widths: {},
  sorts: [{ id: 'submitted_at', desc: true }],
  filter: emptyFilter(),
  chips: [],
  groupBy: null,
  density: 'compact',
  search: '',
}

export type BuiltinView = { id: string; name: string; state: ViewState }

const rule = (column: string, operator: string, value?: string | number | string[]) =>
  ({ kind: 'rule' as const, column, operator, ...(value !== undefined ? { value } : {}) }) as FilterGroup['children'][number]
const where = (...children: FilterGroup['children']): FilterGroup => ({ kind: 'group', conjunction: 'and', children })
const view = (id: string, name: string, state: Partial<ViewState>): BuiltinView => ({ id, name, state: { ...DEFAULT_VIEW_STATE, ...state } })

/** Built-in shared views (plan 8.3), defined in code so every semester has them. */
export const BUILTIN_VIEWS: BuiltinView[] = [
  view('all', 'All', {}),
  view('needs-review', 'Needs review', {
    filter: where(rule('status', 'is', 'needs_review')),
    sorts: [{ id: 'reviews', desc: false }, { id: 'submitted_at', desc: false }],
    columns: ['name', 'status', 'warnings', 'reviews', 'my_review', 'top_department', 'university', 'submitted_at', 'days_since_applied'],
  }),
  view('potential', 'Potential', {
    filter: where(rule('potential', 'is_not_empty')),
    sorts: [{ id: 'potential', desc: true }, { id: 'average_score', desc: true }],
    columns: ['name', 'status', 'potential', 'average_score', 'recommendation', 'reviews', 'top_department', 'warnings', 'owner'],
  }),
  view('knockouts', 'Knockout warnings', {
    filter: where(rule('knockout', 'is_true')),
    columns: ['name', 'status', 'warnings', 'in_munich', 'degree', 'semester', 'university', 'submitted_at'],
  }),
  view('invited', 'Invited', {
    filter: where(rule('status', 'is', 'invited')),
    sorts: [{ id: 'days_waiting', desc: true }],
    columns: ['name', 'status', 'owner', 'waiting_on', 'days_waiting', 'last_reply', 'follow_up_count', 'unresponsive'],
  }),
  view('interviews', 'Interviews', {
    filter: where(rule('status', 'is_any_of', ['scheduled', 'interviewed'])),
    sorts: [{ id: 'interview_at', desc: false }],
    groupBy: 'status',
    columns: ['name', 'status', 'interview_at', 'owner', 'co_interviewers', 'potential', 'average_score', 'waiting_on', 'days_waiting'],
  }),
  view('waiting-on-us', 'Waiting on us', {
    filter: where(rule('waiting_on', 'is', 'board')),
    sorts: [{ id: 'days_waiting', desc: true }],
    columns: ['name', 'status', 'waiting_on', 'days_waiting', 'owner', 'reviews', 'potential', 'submitted_at'],
  }),
  view('decided', 'Decided', {
    filter: where(rule('status', 'is_any_of', ['accepted', 'rejected', 'withdrawn'])),
    groupBy: 'status',
    columns: ['name', 'status', 'final_department', 'owner', 'waiting_on', 'days_waiting', 'last_reply', 'unresponsive'],
  }),
]

export const BUILTIN_VIEW_BY_ID: Record<string, BuiltinView> = Object.fromEntries(BUILTIN_VIEWS.map((item) => [item.id, item]))
export const DEFAULT_VIEW_ID = 'all'

// ---------------------------------------------------------------------------------------------
// Sanitising (saved configs and URLs come from outside)
// ---------------------------------------------------------------------------------------------

const MIN_WIDTH = 60
const MAX_WIDTH = 800

function normalizeColumnId(id: string): string {
  if (!id.startsWith('dept:')) return id
  const normalized = normalizeDepartmentName(id.slice(5))
  return normalized ? `dept:${normalized}` : id
}

export function sanitizeViewState(input: unknown, fallback: ViewState = DEFAULT_VIEW_STATE): ViewState {
  if (!input || typeof input !== 'object') return fallback
  const raw = input as Partial<Record<keyof ViewState, unknown>>
  const columns = Array.isArray(raw.columns)
    ? [...new Set(raw.columns.filter((id): id is string => typeof id === 'string').map(normalizeColumnId).filter((id) => id in COLUMN_BY_ID))]
    : [...fallback.columns]
  if (!columns.includes('name')) columns.unshift('name')
  const widths: Record<string, number> = {}
  if (raw.widths && typeof raw.widths === 'object') {
    for (const [rawId, width] of Object.entries(raw.widths as Record<string, unknown>)) {
      const id = normalizeColumnId(rawId)
      if (id in COLUMN_BY_ID && typeof width === 'number' && Number.isFinite(width)) widths[id] = Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, Math.round(width)))
    }
  }
  const sorts = Array.isArray(raw.sorts)
    ? raw.sorts
        .filter((sort): sort is SortRule => !!sort && typeof sort === 'object' && typeof (sort as SortRule).id === 'string')
        .map((sort) => ({ id: normalizeColumnId(sort.id), desc: Boolean(sort.desc) }))
        .filter((sort) => sort.id in COLUMN_BY_ID)
        .slice(0, 5)
    : fallback.sorts
  const chips = Array.isArray(raw.chips) ? raw.chips.filter((id): id is string => typeof id === 'string' && id in QUICK_CHIP_BY_ID) : fallback.chips
  const groupBy = typeof raw.groupBy === 'string' && COLUMN_BY_ID[raw.groupBy]?.groupable ? raw.groupBy : raw.groupBy === null ? null : fallback.groupBy
  return {
    type: raw.type === 'board' ? 'board' : raw.type === 'table' ? 'table' : fallback.type,
    columns,
    widths,
    sorts,
    filter: raw.filter === undefined ? fallback.filter : sanitizeFilter(raw.filter),
    chips: [...new Set(chips)],
    groupBy,
    density: raw.density === 'comfortable' ? 'comfortable' : raw.density === 'compact' ? 'compact' : fallback.density,
    search: typeof raw.search === 'string' ? raw.search.slice(0, 200) : fallback.search,
  }
}

export function viewStateToConfig(state: ViewState): RecruitingSavedViewConfig {
  return {
    type: state.type,
    columns: state.columns,
    columnWidths: state.widths,
    sorts: state.sorts,
    filter: state.filter,
    groupBy: state.groupBy,
    chips: state.chips,
    density: state.density,
    search: state.search,
  }
}

export function configToViewState(config: RecruitingSavedViewConfig | null | undefined): ViewState {
  if (!config) return DEFAULT_VIEW_STATE
  return sanitizeViewState({ ...config, widths: config.columnWidths })
}

/** The base state of a view id (built-in or saved); unknown ids fall back to "All". */
export function baseStateForView(viewId: string | null, savedViews: RecruitingSavedViewRow[]): ViewState {
  if (viewId && BUILTIN_VIEW_BY_ID[viewId]) return BUILTIN_VIEW_BY_ID[viewId].state
  const saved = viewId ? savedViews.find((item) => item.id === viewId) : undefined
  return saved ? configToViewState(saved.config) : BUILTIN_VIEW_BY_ID[DEFAULT_VIEW_ID].state
}

// ---------------------------------------------------------------------------------------------
// URL encoding
// ---------------------------------------------------------------------------------------------

function toBase64Url(text: string): string {
  const bytes = new TextEncoder().encode(text)
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function fromBase64Url(value: string): string {
  const base64 = value.replace(/-/g, '+').replace(/_/g, '/')
  const binary = atob(base64 + '='.repeat((4 - (base64.length % 4)) % 4))
  return new TextDecoder().decode(Uint8Array.from(binary, (char) => char.charCodeAt(0)))
}

/** Only the keys that differ from the base view go into the URL, keeping links short. */
export function encodeViewState(state: ViewState, base: ViewState): string | null {
  const diff: Partial<ViewState> = {}
  for (const key of Object.keys(state) as (keyof ViewState)[]) {
    if (JSON.stringify(state[key]) !== JSON.stringify(base[key])) (diff as Record<string, unknown>)[key] = state[key]
  }
  return Object.keys(diff).length ? toBase64Url(JSON.stringify(diff)) : null
}

export function decodeViewState(encoded: string | null | undefined, base: ViewState): ViewState {
  if (!encoded) return base
  try {
    const diff = JSON.parse(fromBase64Url(encoded))
    if (!diff || typeof diff !== 'object') return base
    return sanitizeViewState({ ...base, ...diff }, base)
  } catch {
    return base
  }
}

export function isSameViewState(a: ViewState, b: ViewState): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

/** Column ids in the order the column menu shows them: visible first (in order), then hidden. */
export function columnMenuOrder(state: ViewState): string[] {
  return [...state.columns, ...ALL_COLUMN_IDS.filter((id) => !state.columns.includes(id))]
}

export function moveColumn(columns: string[], id: string, offset: -1 | 1): string[] {
  const index = columns.indexOf(id)
  const target = index + offset
  if (index === -1 || target < 0 || target >= columns.length) return columns
  const next = [...columns]
  ;[next[index], next[target]] = [next[target], next[index]]
  return next
}
