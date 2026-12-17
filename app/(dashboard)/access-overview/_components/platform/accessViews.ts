// Pure transforms for the Platform access tab. No React, so they are unit-tested directly.
import {
  CHECKED_PLATFORMS,
  type AccessOverviewEntry,
  type AccessOverviewResult,
  type AccessOverviewSummary,
  type CheckedPlatformId,
} from '@/lib/accessOverview'

export const ISSUE_CATEGORIES = ['missing', 'remove', 'wrongRole', 'unmatched', 'protectedAccounts'] as const
export type IssueCategory = (typeof ISSUE_CATEGORIES)[number]

export const CATEGORY_LABELS: Record<IssueCategory, string> = {
  missing: 'Missing',
  remove: 'Should lose',
  wrongRole: 'Wrong role',
  unmatched: "Can't be matched",
  protectedAccounts: 'Protected',
}

/** Categories that need someone to act. Protected accounts are owners the engine never touches. */
export const ACTION_CATEGORIES: readonly IssueCategory[] = ['missing', 'remove', 'wrongRole', 'unmatched']

/** One person in one list. Google Workspace lists a person once per group; this merges them. */
export type PersonRow = {
  key: string
  memberKey: number | null
  name: string | null
  memberStatus: string | null
  department: string | null
  account: string | null
  groups: string[]
  currentRole?: string
  expectedRole?: string
  missingField?: string
}

/** Stable across checks: the member id, or the platform account for people who are not members. */
const personKey = (entry: Pick<AccessOverviewEntry, 'memberKey' | 'account' | 'name'>) =>
  entry.memberKey !== null
    ? `member:${entry.memberKey}`
    : `account:${(entry.account ?? entry.name ?? '').trim().toLowerCase()}`

export function groupByPerson(entries: readonly AccessOverviewEntry[]): PersonRow[] {
  const rows = new Map<string, PersonRow>()
  for (const entry of entries) {
    const key = personKey(entry)
    let row = rows.get(key)
    if (!row) {
      row = {
        key,
        memberKey: entry.memberKey,
        name: entry.name,
        memberStatus: entry.memberStatus,
        department: entry.department ?? null,
        account: entry.account,
        groups: [],
        ...(entry.currentRole ? { currentRole: entry.currentRole } : {}),
        ...(entry.expectedRole ? { expectedRole: entry.expectedRole } : {}),
        ...(entry.missingField ? { missingField: entry.missingField } : {}),
      }
      rows.set(key, row)
    }
    if (entry.group && !row.groups.includes(entry.group)) row.groups.push(entry.group)
  }
  // The server sorts by name, then group, so the first-seen order is already by name.
  return [...rows.values()]
}

type PlatformCounts = Record<IssueCategory, number> & { correct: number }

/** People, not memberships: someone missing three Google groups counts once. */
export function countPeople(summary: AccessOverviewSummary): PlatformCounts {
  const counts = { correct: summary.correctMemberKeys.length } as PlatformCounts
  for (const category of ISSUE_CATEGORIES) counts[category] = groupByPerson(summary[category]).length
  return counts
}

const normalize = (value: string) => value.trim().toLowerCase()

export function filterPersonRows(rows: readonly PersonRow[], query: string): PersonRow[] {
  const needle = normalize(query)
  if (!needle) return [...rows]
  return rows.filter((row) =>
    [row.name, row.account, ...row.groups].some((value) => value && value.toLowerCase().includes(needle)),
  )
}

// ── By member ────────────────────────────────────────────────────────────────

/** `none`: nothing to have and nothing held. `unknown`: the platform has not been checked. */
export type MemberCellStatus = 'correct' | IssueCategory | 'none' | 'unknown'

export type MemberCell = { status: MemberCellStatus; groups: string[] }

export type DirectoryMember = { id: number; Name?: string | null; Status?: string | null }

export type MemberRow = {
  key: string
  memberKey: number | null
  name: string
  memberStatus: string | null
  /** False for a platform account that matches no member row. */
  isMember: boolean
  cells: Record<CheckedPlatformId, MemberCell>
  hasIssue: boolean
}

// When one person is in several lists on one platform, the cell shows the one to act on first.
const SEVERITY: readonly IssueCategory[] = ['unmatched', 'remove', 'wrongRole', 'missing', 'protectedAccounts']
const rank = (status: MemberCellStatus) => {
  const index = SEVERITY.indexOf(status as IssueCategory)
  return index === -1 ? SEVERITY.length : index
}

export function buildMemberRows(
  results: Partial<Record<CheckedPlatformId, AccessOverviewResult | undefined>>,
  directory: readonly DirectoryMember[],
): MemberRow[] {
  const byId = new Map(directory.map((member) => [member.id, member]))
  const checked = CHECKED_PLATFORMS.filter(({ id }) => results[id]?.status === 'checked')
  const rows = new Map<
    string,
    MemberRow & { entryName: string | null; entryStatus: string | null; account: string | null }
  >()

  const rowFor = (key: string, seed: Pick<AccessOverviewEntry, 'memberKey' | 'name' | 'memberStatus' | 'account'>) => {
    let row = rows.get(key)
    if (!row) {
      const cells = {} as Record<CheckedPlatformId, MemberCell>
      for (const { id } of CHECKED_PLATFORMS) {
        cells[id] = { status: checked.some((platform) => platform.id === id) ? 'none' : 'unknown', groups: [] }
      }
      row = {
        key,
        memberKey: seed.memberKey,
        name: '',
        memberStatus: null,
        isMember: seed.memberKey !== null,
        cells,
        hasIssue: false,
        entryName: seed.name,
        entryStatus: seed.memberStatus,
        account: seed.account,
      }
      rows.set(key, row)
    }
    row.entryName ??= seed.name
    row.entryStatus ??= seed.memberStatus
    row.account ??= seed.account
    return row
  }

  for (const { id } of checked) {
    const result = results[id] as AccessOverviewSummary
    for (const memberKey of result.correctMemberKeys) {
      const row = rowFor(`member:${memberKey}`, { memberKey, name: null, memberStatus: null, account: null })
      row.cells[id] = { status: 'correct', groups: [] }
    }
    for (const category of ISSUE_CATEGORIES) {
      for (const entry of result[category]) {
        const row = rowFor(personKey(entry), entry)
        const cell = row.cells[id]
        if (rank(category) < rank(cell.status))
          row.cells[id] = { status: category, groups: entry.group ? [entry.group] : [] }
        else if (cell.status === category && entry.group && !cell.groups.includes(entry.group))
          cell.groups.push(entry.group)
      }
    }
  }

  return [...rows.values()]
    .map(({ entryName, entryStatus, account, ...row }) => {
      const directoryMember = row.memberKey === null ? undefined : byId.get(row.memberKey)
      return {
        ...row,
        name:
          directoryMember?.Name?.trim() ||
          entryName ||
          account ||
          (row.memberKey === null ? 'Unknown account' : `Member #${row.memberKey}`),
        memberStatus: directoryMember?.Status?.trim() || entryStatus,
        hasIssue: Object.values(row.cells).some((cell) => ACTION_CATEGORIES.includes(cell.status as IssueCategory)),
      }
    })
    .sort((a, b) => a.name.localeCompare(b.name))
}

export function filterMemberRows(
  rows: readonly MemberRow[],
  { query, onlyIssues }: { query: string; onlyIssues: boolean },
): MemberRow[] {
  const needle = normalize(query)
  return rows.filter((row) => (!onlyIssues || row.hasIssue) && (!needle || row.name.toLowerCase().includes(needle)))
}
