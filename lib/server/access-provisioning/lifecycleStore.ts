import 'server-only'

// Storage for the lifecycle queue (`supabase/migrations/2026-12-16_12_access_provisioning_lifecycle.sql`).
// Only the trigger on members_main adds events. The server claims, finishes and
// releases them, each with a compare-and-set, so two processors never plan the same
// event and a change merged in while one was planning is never lost.

export const TRACKED_MEMBER_COLUMNS = [
  'Status',
  'Role',
  'Department',
  'TBC Email',
  'University Email',
  'GitHub',
] as const

export type MemberEventKind = 'insert' | 'update' | 'delete'

export interface MemberEventRow {
  id: string
  member_id: number
  kind: MemberEventKind
  changed_columns: string[]
  old_status: string | null
  new_status: string | null
  old_role: string | null
  new_role: string | null
  old_department: string | null
  new_department: string | null
  snapshot_tbc_email: string | null
  snapshot_university_email: string | null
  snapshot_github: string | null
  created_at: string
  changed_at: string
  change_count: number
  claimed_at: string | null
  processed_at: string | null
  run_id: string | null
  superseded_by: string | null
}

export interface MemberEventStore {
  /** Unprocessed events, the longest-settled first. */
  listPending(limit: number): Promise<MemberEventRow[]>
  /**
   * Claims the unprocessed events of these members that no processor holds, or whose
   * claim is older than `staleBefore`. Returns what was claimed, as it was then.
   */
  claim(memberIds: readonly number[], at: string, staleBefore: string): Promise<MemberEventRow[]>
  /**
   * Marks a claimed event processed and clears its snapshot, but only if no change was
   * merged into it since it was claimed. False when one was.
   */
  finish(event: Pick<MemberEventRow, 'id' | 'change_count'>, runId: string | null, at: string): Promise<boolean>
  /**
   * Gives claimed events back, so the next cycle processes them. `runId` records the
   * run that already planned part of them.
   */
  release(eventIds: readonly string[], runId?: string | null): Promise<void>
  /** Records which later run cancelled these runs' actions for these members. */
  markSuperseded(runIds: readonly string[], memberIds: readonly number[], supersededBy: string): Promise<void>
}

class MemberEventStoreError extends Error {
  constructor(readonly operation: string) {
    super(`Could not ${operation} lifecycle events.`)
    this.name = 'MemberEventStoreError'
  }
}

const EVENTS = 'access_provisioning_member_events'
const EVENT_COLUMNS =
  'id, member_id, kind, changed_columns, old_status, new_status, old_role, new_role, old_department, new_department, snapshot_tbc_email, snapshot_university_email, snapshot_github, created_at, changed_at, change_count, claimed_at, processed_at, run_id, superseded_by'

type Result<T> = PromiseLike<{ data: T | null; error: unknown }>

interface EventFilter<T> extends Result<T[]> {
  eq(column: string, value: unknown): EventFilter<T>
  in(column: string, values: readonly unknown[]): EventFilter<T>
  is(column: string, value: null): EventFilter<T>
  lt(column: string, value: string): EventFilter<T>
  order(column: string, options: { ascending: boolean }): EventFilter<T>
  limit(count: number): EventFilter<T>
  select(columns: string): EventFilter<T>
}

/** The parts of the Supabase client the store uses. Pass the service-role client. */
export interface MemberEventClient {
  from<T>(table: string): {
    select(columns: string): EventFilter<T>
    update(patch: object): EventFilter<T>
  }
}

async function run<T>(operation: string, query: Result<T[]>): Promise<T[]> {
  const { data, error } = await query
  if (error) throw new MemberEventStoreError(operation)
  return data ?? []
}

export function createSupabaseMemberEventStore(client: MemberEventClient): MemberEventStore {
  const events = () => client.from<MemberEventRow>(EVENTS)
  const normalize = (row: MemberEventRow): MemberEventRow => ({ ...row, member_id: Number(row.member_id) })
  return {
    async listPending(limit) {
      const rows = await run(
        'read',
        events().select(EVENT_COLUMNS).is('processed_at', null).order('changed_at', { ascending: true }).limit(limit),
      )
      return rows.map(normalize)
    },
    async claim(memberIds, at, staleBefore) {
      if (memberIds.length === 0) return []
      const free = await run(
        'claim',
        events()
          .update({ claimed_at: at })
          .in('member_id', memberIds)
          .is('processed_at', null)
          .is('claimed_at', null)
          .select(EVENT_COLUMNS),
      )
      const stale = await run(
        'claim',
        events()
          .update({ claimed_at: at })
          .in('member_id', memberIds)
          .is('processed_at', null)
          .lt('claimed_at', staleBefore)
          .select(EVENT_COLUMNS),
      )
      return [...free, ...stale].map(normalize)
    },
    async finish(event, runId, at) {
      const rows = await run(
        'finish',
        events()
          .update({
            processed_at: at,
            run_id: runId,
            claimed_at: null,
            snapshot_tbc_email: null,
            snapshot_university_email: null,
            snapshot_github: null,
          })
          .eq('id', event.id)
          .is('processed_at', null)
          .eq('change_count', event.change_count)
          .select('id'),
      )
      return rows.length === 1
    },
    async release(eventIds, runId) {
      if (eventIds.length === 0) return
      const patch = runId ? { claimed_at: null, run_id: runId } : { claimed_at: null }
      await run('release', events().update(patch).in('id', eventIds).is('processed_at', null).select('id'))
    },
    async markSuperseded(runIds, memberIds, supersededBy) {
      if (runIds.length === 0 || memberIds.length === 0) return
      await run(
        'mark',
        events()
          .update({ superseded_by: supersededBy })
          .in('run_id', runIds)
          .in('member_id', memberIds)
          .is('superseded_by', null)
          .select('id'),
      )
    },
  }
}

type IdentifierColumn = 'TBC Email' | 'University Email' | 'GitHub'
const IDENTIFIER_SNAPSHOTS = [
  ['TBC Email', 'snapshot_tbc_email'],
  ['University Email', 'snapshot_university_email'],
  ['GitHub', 'snapshot_github'],
] as const satisfies readonly (readonly [IdentifierColumn, keyof MemberEventRow])[]

/** A members_main change as the trigger sees it, for the in-memory store. */
interface MemberChange {
  memberId: number
  kind: MemberEventKind
  changedColumns?: readonly string[]
  before?: {
    Status?: string | null
    Role?: string | null
    Department?: string | null
    'TBC Email'?: string | null
    'University Email'?: string | null
    GitHub?: string | null
  }
  after?: { Status?: string | null; Role?: string | null; Department?: string | null }
}

/** In-memory store that merges changes like the trigger does, for tests. */
export function createMemoryMemberEventStore(now: () => Date = () => new Date()): MemberEventStore & {
  events: MemberEventRow[]
  record(change: MemberChange): void
} {
  const events: MemberEventRow[] = []
  let sequence = 0
  const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T
  const pendingFor = (memberId: number) => events.find((row) => row.member_id === memberId && row.processed_at === null)

  return {
    events,
    record(change) {
      const at = now().toISOString()
      const deleted = change.kind === 'delete'
      const changed = change.changedColumns ?? []
      // Old identifiers: all of them for a delete, the changed ones for an update.
      const former = (column: IdentifierColumn) =>
        deleted || (change.kind === 'update' && changed.includes(column)) ? (change.before?.[column] ?? null) : null
      const snapshot = Object.fromEntries(
        IDENTIFIER_SNAPSHOTS.map(([column, field]) => [field, former(column)]),
      ) as Pick<MemberEventRow, (typeof IDENTIFIER_SNAPSHOTS)[number][1]>
      const after = deleted ? {} : (change.after ?? {})
      const existing = pendingFor(change.memberId)
      if (!existing) {
        events.push({
          id: `00000000-0000-4000-9000-${String(++sequence).padStart(12, '0')}`,
          member_id: change.memberId,
          kind: change.kind,
          changed_columns: [...(change.changedColumns ?? [])].sort(),
          old_status: change.kind === 'insert' ? null : (change.before?.Status ?? null),
          new_status: after.Status ?? null,
          old_role: change.kind === 'insert' ? null : (change.before?.Role ?? null),
          new_role: after.Role ?? null,
          old_department: change.kind === 'insert' ? null : (change.before?.Department ?? null),
          new_department: after.Department ?? null,
          ...snapshot,
          created_at: at,
          changed_at: at,
          change_count: 1,
          claimed_at: null,
          processed_at: null,
          run_id: null,
          superseded_by: null,
        })
        return
      }
      // Keep the identifier from before the FIRST pending change; a new member had none.
      const merged = Object.fromEntries(
        IDENTIFIER_SNAPSHOTS.map(([column, field]) => [
          field,
          existing.kind === 'insert'
            ? deleted
              ? snapshot[field]
              : null
            : existing.changed_columns.includes(column)
              ? existing[field]
              : snapshot[field],
        ]),
      )
      Object.assign(existing, {
        kind: deleted ? 'delete' : existing.kind === 'insert' || existing.kind === 'delete' ? 'insert' : 'update',
        changed_columns: [...new Set([...existing.changed_columns, ...(change.changedColumns ?? [])])].sort(),
        new_status: after.Status ?? null,
        new_role: after.Role ?? null,
        new_department: after.Department ?? null,
        ...merged,
        changed_at: at,
        change_count: existing.change_count + 1,
      })
    },
    async listPending(limit) {
      return copy(
        events
          .filter((row) => row.processed_at === null)
          .sort((a, b) => a.changed_at.localeCompare(b.changed_at))
          .slice(0, limit),
      )
    },
    async claim(memberIds, at, staleBefore) {
      const claimed: MemberEventRow[] = []
      for (const row of events) {
        if (!memberIds.includes(row.member_id) || row.processed_at !== null) continue
        if (row.claimed_at !== null && Date.parse(row.claimed_at) >= Date.parse(staleBefore)) continue
        row.claimed_at = at
        claimed.push(copy(row))
      }
      return claimed
    },
    async finish(event, runId, at) {
      const row = events.find((candidate) => candidate.id === event.id)
      if (!row || row.processed_at !== null || row.change_count !== event.change_count) return false
      Object.assign(row, {
        processed_at: at,
        run_id: runId,
        claimed_at: null,
        snapshot_tbc_email: null,
        snapshot_university_email: null,
        snapshot_github: null,
      })
      return true
    },
    async release(eventIds, runId) {
      for (const row of events) {
        if (!eventIds.includes(row.id) || row.processed_at !== null) continue
        row.claimed_at = null
        if (runId) row.run_id = runId
      }
    },
    async markSuperseded(runIds, memberIds, supersededBy) {
      for (const row of events) {
        if (
          row.run_id &&
          runIds.includes(row.run_id) &&
          memberIds.includes(row.member_id) &&
          row.superseded_by === null
        ) {
          row.superseded_by = supersededBy
        }
      }
    },
  }
}
