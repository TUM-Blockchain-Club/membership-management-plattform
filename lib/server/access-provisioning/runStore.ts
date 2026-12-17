import 'server-only'

// Storage for the run log (`supabase/migrations/2026-12-16_07_access_provisioning_runs.sql`). Every status
// change is a compare-and-set: it applies only while the row still has one of the
// expected statuses, so two requests can never both claim the same action.

export const RUN_TRIGGERS = ['manual', 'joiner', 'lifecycle'] as const
export type RunTrigger = (typeof RUN_TRIGGERS)[number]

export const RUN_STATUSES = ['planned', 'executing', 'finished', 'cancelled'] as const
export type RunStatus = (typeof RUN_STATUSES)[number]

export type ActionKind = 'grant' | 'revoke' | 'update'
export type ActionClassification = 'auto' | 'approval' | 'manual'

export const ACTION_STATUSES = [
  'pending_approval',
  'approved',
  'rejected',
  'executing',
  'succeeded',
  'failed',
  'skipped',
  'open',
  'done',
  'cancelled',
] as const
export type ActionStatus = (typeof ACTION_STATUSES)[number]

/** Statuses of work that is not finished. At most one per change (unique index). */
export const UNFINISHED_ACTION_STATUSES = [
  'pending_approval',
  'approved',
  'executing',
  'open',
] as const satisfies readonly ActionStatus[]

export interface RunRow {
  id: string
  trigger: RunTrigger
  started_by: number | null
  platform_ids: string[]
  status: RunStatus
  action_count: number
  auto_count: number
  approval_count: number
  manual_count: number
  succeeded_count: number
  failed_count: number
  skipped_count: number
  created_at: string
  started_at: string | null
  finished_at: string | null
  cancelled_at: string | null
  cancelled_by: number | null
  updated_at: string
}

export interface ActionRow {
  id: string
  run_id: string
  member_id: number | null
  platform_id: string
  action: ActionKind
  role: string | null
  previous_role: string | null
  identifier: string
  classification: ActionClassification
  classification_reasons: string[]
  status: ActionStatus
  reason: string | null
  decided_by: number | null
  decided_at: string | null
  executed_by: number | null
  executed_at: string | null
  error_code: string | null
  created_at: string
  updated_at: string
}

export type NewRunRow = Pick<RunRow, 'trigger' | 'started_by' | 'platform_ids'> &
  Partial<Pick<RunRow, 'action_count' | 'auto_count' | 'approval_count' | 'manual_count'>>

export type NewActionRow = Omit<
  ActionRow,
  | 'id'
  | 'run_id'
  | 'decided_by'
  | 'decided_at'
  | 'executed_by'
  | 'executed_at'
  | 'error_code'
  | 'created_at'
  | 'updated_at'
>

export type RunPatch = Partial<Omit<RunRow, 'id' | 'created_at'>>
export type ActionPatch = Partial<Omit<ActionRow, 'id' | 'run_id' | 'created_at'>>

export interface ActionFilter {
  id?: string
  runId?: string
  statuses?: readonly ActionStatus[]
  platformIds?: readonly string[]
  memberIds?: readonly number[]
  errorCode?: string
  /** Default: oldest first. */
  newestFirst?: boolean
  limit?: number
}

export interface RunStore {
  insertRun(row: NewRunRow): Promise<RunRow>
  /** Fails with code `duplicate_action` when a change is already queued in another run. */
  insertActions(runId: string, rows: readonly NewActionRow[]): Promise<ActionRow[]>
  getRun(id: string): Promise<RunRow | null>
  listRuns(limit: number): Promise<RunRow[]>
  listActions(filter: ActionFilter): Promise<ActionRow[]>
  /** Applies only while the run's status is one of `from`; null when it was not. */
  updateRun(id: string, from: readonly RunStatus[], patch: RunPatch): Promise<RunRow | null>
  /** Applies only to rows whose status is one of `from`; returns the changed rows. */
  updateActions(
    filter: Pick<ActionFilter, 'id' | 'runId'>,
    from: readonly ActionStatus[],
    patch: ActionPatch,
  ): Promise<ActionRow[]>
}

export class RunStoreError extends Error {
  constructor(
    readonly code: 'duplicate_action' | 'store_failed',
    readonly table: string,
  ) {
    super(code === 'duplicate_action' ? 'A change is already queued.' : `Could not write ${table}.`)
    this.name = 'RunStoreError'
  }
}

const RUN_COLUMNS =
  'id, trigger, started_by, platform_ids, status, action_count, auto_count, approval_count, manual_count, succeeded_count, failed_count, skipped_count, created_at, started_at, finished_at, cancelled_at, cancelled_by, updated_at'
const ACTION_COLUMNS =
  'id, run_id, member_id, platform_id, action, role, previous_role, identifier, classification, classification_reasons, status, reason, decided_by, decided_at, executed_by, executed_at, error_code, created_at, updated_at'

type QueryResult<T> = PromiseLike<{ data: T | null; error: { code?: string } | null }>

interface FilterBuilder<T> extends QueryResult<T[]> {
  eq(column: string, value: unknown): FilterBuilder<T>
  in(column: string, values: readonly unknown[]): FilterBuilder<T>
  order(column: string, options: { ascending: boolean }): FilterBuilder<T>
  limit(count: number): FilterBuilder<T>
  /** After an update: return the changed rows. */
  select(columns: string): FilterBuilder<T>
}

interface TableBuilder<T> {
  select(columns: string): FilterBuilder<T>
  insert(rows: object | object[]): { select(columns: string): QueryResult<T[]> }
  update(patch: object): FilterBuilder<T>
}

/** The parts of the Supabase client the store uses. Pass the service-role client. */
export interface RunStoreClient {
  from<T>(table: string): TableBuilder<T>
}

const RUNS = 'access_provisioning_runs'
const ACTIONS = 'access_provisioning_actions'

async function rows<T>(table: string, query: QueryResult<T[]>): Promise<T[]> {
  const { data, error } = await query
  if (error) {
    throw new RunStoreError(error.code === '23505' ? 'duplicate_action' : 'store_failed', table)
  }
  return data ?? []
}

export function createSupabaseRunStore(client: RunStoreClient, now: () => Date = () => new Date()): RunStore {
  const stamp = () => ({ updated_at: now().toISOString() })
  const runs = () => client.from<RunRow>(RUNS)
  const actions = () => client.from<ActionRow>(ACTIONS)

  const filterActions = (query: FilterBuilder<ActionRow>, filter: ActionFilter) => {
    let next = query
    if (filter.id) next = next.eq('id', filter.id)
    if (filter.runId) next = next.eq('run_id', filter.runId)
    if (filter.statuses) next = next.in('status', filter.statuses)
    if (filter.platformIds) next = next.in('platform_id', filter.platformIds)
    if (filter.memberIds) next = next.in('member_id', filter.memberIds)
    if (filter.errorCode) next = next.eq('error_code', filter.errorCode)
    return next
  }

  return {
    async insertRun(row) {
      const [run] = await rows(RUNS, runs().insert(row).select(RUN_COLUMNS))
      if (!run) throw new RunStoreError('store_failed', RUNS)
      return run
    },
    async insertActions(runId, newRows) {
      if (newRows.length === 0) return []
      return rows(
        ACTIONS,
        actions()
          .insert(newRows.map((row) => ({ ...row, run_id: runId })))
          .select(ACTION_COLUMNS),
      )
    },
    async getRun(id) {
      const [run] = await rows(RUNS, runs().select(RUN_COLUMNS).eq('id', id).limit(1))
      return run ?? null
    },
    async listRuns(limit) {
      return rows(RUNS, runs().select(RUN_COLUMNS).order('created_at', { ascending: false }).limit(limit))
    },
    async listActions(filter) {
      const query = filterActions(actions().select(ACTION_COLUMNS), filter)
        .order('created_at', { ascending: !filter.newestFirst })
        .limit(filter.limit ?? 500)
      return rows(ACTIONS, query)
    },
    async updateRun(id, from, patch) {
      const [run] = await rows(
        RUNS,
        runs()
          .update({ ...patch, ...stamp() })
          .eq('id', id)
          .in('status', from)
          .select(RUN_COLUMNS),
      )
      return run ?? null
    },
    async updateActions(filter, from, patch) {
      if (!filter.id && !filter.runId) throw new Error('updateActions needs an id or a run id.')
      const query = filterActions(actions().update({ ...patch, ...stamp() }), {
        ...filter,
        statuses: from,
      }).select(ACTION_COLUMNS)
      return rows(ACTIONS, query)
    },
  }
}

/** In-memory store with the same rules as the tables, for tests. */
export function createMemoryRunStore(now: () => Date = () => new Date()): RunStore & {
  runs: RunRow[]
  actions: ActionRow[]
} {
  const runs: RunRow[] = []
  const actions: ActionRow[] = []
  let sequence = 0
  const nextId = () => `00000000-0000-4000-8000-${String(++sequence).padStart(12, '0')}`
  const iso = () => now().toISOString()
  const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T
  const unfinished = new Set<string>(UNFINISHED_ACTION_STATUSES)
  const changeKey = (row: Pick<ActionRow, 'platform_id' | 'action' | 'identifier'>) =>
    `${row.platform_id}\0${row.action}\0${row.identifier.toLowerCase()}`
  const assertUnique = (candidate: ActionRow, ignoreId?: string) => {
    if (!unfinished.has(candidate.status)) return
    const clash = actions.some(
      (row) => row.id !== ignoreId && unfinished.has(row.status) && changeKey(row) === changeKey(candidate),
    )
    if (clash) throw new RunStoreError('duplicate_action', ACTIONS)
  }
  const matches = (row: ActionRow, filter: ActionFilter) =>
    (!filter.id || row.id === filter.id) &&
    (!filter.runId || row.run_id === filter.runId) &&
    (!filter.statuses || filter.statuses.includes(row.status)) &&
    (!filter.platformIds || filter.platformIds.includes(row.platform_id)) &&
    (!filter.memberIds || (row.member_id !== null && filter.memberIds.includes(row.member_id))) &&
    (!filter.errorCode || row.error_code === filter.errorCode)

  return {
    runs,
    actions,
    async insertRun(row) {
      const run: RunRow = {
        id: nextId(),
        status: 'planned',
        action_count: 0,
        auto_count: 0,
        approval_count: 0,
        manual_count: 0,
        succeeded_count: 0,
        failed_count: 0,
        skipped_count: 0,
        started_at: null,
        finished_at: null,
        cancelled_at: null,
        cancelled_by: null,
        created_at: iso(),
        updated_at: iso(),
        ...copy(row),
      }
      runs.push(run)
      return copy(run)
    },
    async insertActions(runId, newRows) {
      const created = newRows.map((row) => ({
        id: nextId(),
        run_id: runId,
        decided_by: null,
        decided_at: null,
        executed_by: null,
        executed_at: null,
        error_code: null,
        created_at: iso(),
        updated_at: iso(),
        ...copy(row),
      }))
      // All or nothing, like one INSERT statement.
      const staged: ActionRow[] = []
      for (const row of created) {
        assertUnique(row)
        if (
          staged.some(
            (other) =>
              unfinished.has(other.status) && unfinished.has(row.status) && changeKey(other) === changeKey(row),
          )
        ) {
          throw new RunStoreError('duplicate_action', ACTIONS)
        }
        staged.push(row)
      }
      actions.push(...staged)
      return copy(staged)
    },
    async getRun(id) {
      const run = runs.find((row) => row.id === id)
      return run ? copy(run) : null
    },
    async listRuns(limit) {
      return copy([...runs].reverse().slice(0, limit))
    },
    async listActions(filter) {
      const found = actions.filter((row) => matches(row, filter))
      return copy((filter.newestFirst ? found.reverse() : found).slice(0, filter.limit ?? 500))
    },
    async updateRun(id, from, patch) {
      const run = runs.find((row) => row.id === id)
      if (!run || !from.includes(run.status)) return null
      const next = { ...run, ...copy(patch), updated_at: iso() }
      if (next.status === 'finished' && !next.finished_at) throw new Error('finished_at required')
      if (next.status === 'cancelled' && !next.cancelled_at) throw new Error('cancelled_at required')
      Object.assign(run, next)
      return copy(run)
    },
    async updateActions(filter, from, patch) {
      const changed: ActionRow[] = []
      for (const row of actions) {
        if (!matches(row, { ...filter, statuses: from })) continue
        const next = { ...row, ...copy(patch), updated_at: iso() }
        assertUnique(next, row.id)
        Object.assign(row, next)
        changed.push(copy(row))
      }
      return changed
    },
  }
}
