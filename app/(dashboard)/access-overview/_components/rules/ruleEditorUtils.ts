import {
  RULE_METADATA_LIST_KEYS,
  NO_ACCESS_LABEL,
  type AccessSummary,
  type RuleChange,
  type RuleMetadataListKey,
  type RulebookCell,
  type RulebookPlatform,
  type RulebookRow,
  type RulebookRule,
} from '@/lib/accessRules'
import { roleLabel } from './rulebookCells'

export const NOT_SET = '__not_set__'
export const NO_ACCESS = '__no_access__'
/** Settings the editor manages itself, so they are not listed as other settings. */
export const MANAGED_KEYS = new Set(['noAccess', 'replaceLists', 'allowAdvisors'])

export type Lists = Partial<Record<RuleMetadataListKey, string[]>>

export type Draft = {
  /** NOT_SET, NO_ACCESS or a role id. */
  choice: string
  enabled: boolean
  /** Member rules only: the lists below replace the inherited ones. */
  replaceLists: boolean
  lists: Lists
}

export type RequestError = { message: string; stale: boolean }

export type EditorProps = {
  platform: RulebookPlatform
  row: RulebookRow
  rule: RulebookRule | undefined
  cell: RulebookCell | undefined
  /** Platforms that follow this one (Pitch follows Google Workspace). */
  followers?: RulebookPlatform[]
  onSaved: () => void
  onReload: () => void
}

export const stringList = (value: unknown) =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []

export const lower = (value: string) => value.toLowerCase()
export const without = (list: readonly string[], remove: readonly string[]) =>
  list.filter((item) => !remove.some((other) => lower(other) === lower(item)))
export const union = (...lists: (readonly string[])[]) => {
  const seen = new Map<string, string>()
  for (const item of lists.flat()) if (!seen.has(lower(item))) seen.set(lower(item), item)
  return [...seen.values()]
}

/** The lists this platform's adapter reads, plus any list a stored rule already has. */
export const editableLists = (platform: RulebookPlatform, rule: RulebookRule | undefined) =>
  RULE_METADATA_LIST_KEYS.filter((key) => platform.metadataLists.includes(key) || Array.isArray(rule?.metadata[key]))

export const formatDate = (value: string) =>
  new Date(value).toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' })

export function describeSummary(platform: RulebookPlatform, summary: AccessSummary, nameOf?: (key: string) => string) {
  const value = summary.role ? roleLabel(platform, summary.role) : NO_ACCESS_LABEL
  if (!summary.source) return summary.role ? value : `${NO_ACCESS_LABEL}, as no rule applies`
  const lists = Object.values(summary.lists)
    .flat()
    .map((item) => nameOf?.(item) ?? item)
  return `${value}, from ${summary.source}${lists.length ? ` (${lists.join(', ')})` : ''}`
}

export async function sendRuleChange<T>(
  method: 'POST' | 'PUT',
  change: RuleChange,
): Promise<{ data: T } | { error: RequestError }> {
  const url = method === 'POST' ? '/api/access-rules/preview' : '/api/access-rules'
  try {
    const response = await fetch(url, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(change),
      cache: 'no-store',
      signal: AbortSignal.timeout(30_000),
    })
    const payload = await response.json().catch(() => null)
    if (response.ok && payload) return { data: payload as T }
    return { error: { message: payload?.error || 'Something went wrong. Try again.', stale: response.status === 409 } }
  } catch {
    return { error: { message: 'Could not reach the server. Check your connection and try again.', stale: false } }
  }
}
