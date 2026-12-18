'use client'

import { useCallback, useEffect, useReducer, useRef } from 'react'
import {
  CHECKED_PLATFORMS,
  type AccessConnections,
  type AccessOverviewResult,
  type CheckedPlatformId,
} from '@/lib/accessOverview'
import { loadAccessData } from '../loadAccessData'
import { subscribeChangesRan } from '../runEvents'

export type CheckState<T> = {
  data?: T
  /** Why the last check failed, ready to show. */
  failure?: string
  loading: boolean
}

type State = {
  connections: CheckState<AccessConnections>
  platforms: Record<CheckedPlatformId, CheckState<AccessOverviewResult>>
}

type Target = 'connections' | CheckedPlatformId
type Action =
  | { type: 'start'; target: Target }
  | { type: 'done'; target: Target; data: AccessConnections | AccessOverviewResult }
  | { type: 'fail'; target: Target; failure: string }

const initialState = (): State => ({
  connections: { loading: true },
  platforms: Object.fromEntries(CHECKED_PLATFORMS.map(({ id }) => [id, { loading: true }])) as State['platforms'],
})

function reducer(state: State, action: Action): State {
  const current = action.target === 'connections' ? state.connections : state.platforms[action.target]
  // The previous result stays visible while a check runs again.
  const next: CheckState<unknown> =
    action.type === 'start'
      ? { ...current, loading: true }
      : action.type === 'done'
        ? { data: action.data, loading: false }
        : { data: current.data, failure: action.failure, loading: false }
  return action.target === 'connections'
    ? { ...state, connections: next as State['connections'] }
    : { ...state, platforms: { ...state.platforms, [action.target]: next } }
}

const nameOf = (id: CheckedPlatformId) => CHECKED_PLATFORMS.find((platform) => platform.id === id)?.name ?? id

function describeFailure(target: Target, error: unknown) {
  const name = target === 'connections' ? 'The connections' : nameOf(target)
  if (error instanceof Error && error.name === 'TimeoutError') return `${name} took too long to answer.`
  return error instanceof Error && error.message ? error.message : `${name} could not be checked.`
}

const urlFor = (target: Target) => `/api/access-overview/${target}`

/**
 * Starts every platform check at once. Each result arrives on its own, so the summary
 * fills in row by row. Repeat page opens are answered from the server's short cache;
 * `refresh` asks the platform again.
 */
export function usePlatformAccess() {
  const [state, dispatch] = useReducer(reducer, undefined, initialState)
  // Only the newest request per target may write, so a slow first check cannot
  // overwrite a later refresh.
  const latest = useRef(new Map<Target, number>())

  const run = useCallback(async (target: Target, refresh: boolean) => {
    const ticket = (latest.current.get(target) ?? 0) + 1
    latest.current.set(target, ticket)
    try {
      const data = await loadAccessData<AccessConnections | AccessOverviewResult>(
        `${urlFor(target)}${refresh ? '?refresh=1' : ''}`,
      )
      if (latest.current.get(target) !== ticket) return
      if (target !== 'connections' && 'status' in data && data.status === 'failed') {
        const failure = data.reason === 'timeout' ? `${nameOf(target)} took too long to answer.` : `${nameOf(target)} could not be checked.`
        dispatch({ type: 'fail', target, failure })
      } else {
        dispatch({ type: 'done', target, data })
      }
    } catch (error) {
      if (latest.current.get(target) === ticket) dispatch({ type: 'fail', target, failure: describeFailure(target, error) })
    }
  }, [])

  useEffect(() => {
    // Initial state is already "loading"; these only write once each answer arrives.
    void run('connections', false)
    for (const { id } of CHECKED_PLATFORMS) void run(id, false)
  }, [run])

  const refresh = useCallback((target: Target) => {
    dispatch({ type: 'start', target })
    void run(target, true)
  }, [run])

  const refreshAll = useCallback(() => {
    refresh('connections')
    for (const { id } of CHECKED_PLATFORMS) refresh(id)
  }, [refresh])

  // Running changes in the Changes tab checks every platform again straight away.
  useEffect(() => subscribeChangesRan(refreshAll), [refreshAll])

  return { ...state, refresh, refreshAll }
}

export type PlatformAccess = ReturnType<typeof usePlatformAccess>
