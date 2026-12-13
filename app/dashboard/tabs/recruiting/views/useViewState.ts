'use client'

import { useCallback, useMemo } from 'react'
import useSWR from 'swr'
import type { RecruitingSavedViewRow } from '@/lib/recruiting/types'
import { useWorkspaceUrl } from './useWorkspaceUrl'
import {
  baseStateForView,
  BUILTIN_VIEW_BY_ID,
  decodeViewState,
  DEFAULT_VIEW_ID,
  encodeViewState,
  isSameViewState,
  viewStateToConfig,
  type ViewState,
} from './viewState'

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { cache: 'no-store', ...init, headers: { 'Content-Type': 'application/json', ...init?.headers } })
  const payload = await response.json().catch(() => null)
  if (!response.ok || !payload?.ok) throw new Error(payload?.message ?? 'The request failed. Try again.')
  return payload as T
}

export const VIEWS_KEY = '/api/recruiting/views'

/** Active view id + state from the URL, and saved-view CRUD. */
export function useViewState(initialViews: RecruitingSavedViewRow[], viewerId: number) {
  const { searchParams, update } = useWorkspaceUrl()
  const { data, mutate } = useSWR(VIEWS_KEY, (url: string) => request<{ views: RecruitingSavedViewRow[] }>(url).then((body) => body.views), {
    fallbackData: initialViews,
    revalidateOnMount: false,
    revalidateOnFocus: true,
  })
  const savedViews = useMemo(() => data ?? [], [data])
  const requestedId = searchParams.get('view')
  const viewId = requestedId && (BUILTIN_VIEW_BY_ID[requestedId] || savedViews.some((item) => item.id === requestedId)) ? requestedId : DEFAULT_VIEW_ID
  const base = useMemo(() => baseStateForView(viewId, savedViews), [viewId, savedViews])
  const encoded = searchParams.get('vs')
  const state = useMemo(() => decodeViewState(encoded, base), [encoded, base])
  const modified = !isSameViewState(state, base)
  const activeSaved = savedViews.find((item) => item.id === viewId) ?? null
  const canUpdateActive = activeSaved?.owner_member_id === viewerId

  const setState = useCallback((next: ViewState | ((current: ViewState) => ViewState)) => {
    const value = typeof next === 'function' ? next(state) : next
    update({ vs: encodeViewState(value, base) })
  }, [base, state, update])

  const selectView = useCallback((id: string) => {
    update({ view: id === DEFAULT_VIEW_ID ? null : id, vs: null }, 'push')
  }, [update])

  const resetView = useCallback(() => update({ vs: null }), [update])

  const createView = useCallback(async (name: string, shared: boolean) => {
    const position = savedViews.filter((item) => item.owner_member_id === viewerId).length
    const body = await request<{ view: RecruitingSavedViewRow }>(VIEWS_KEY, {
      method: 'POST',
      body: JSON.stringify({ name, shared, position, config: viewStateToConfig(state) }),
    })
    await mutate((views = []) => [...views, body.view], { revalidate: false })
    update({ view: body.view.id, vs: null }, 'push')
    return body.view
  }, [mutate, savedViews, state, update, viewerId])

  const updateView = useCallback(async (id: string, changes: { name?: string; shared?: boolean; config?: ViewState }) => {
    const body = await request<{ view: RecruitingSavedViewRow }>(`${VIEWS_KEY}/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ ...changes, config: changes.config ? viewStateToConfig(changes.config) : undefined }),
    })
    await mutate((views = []) => views.map((item) => (item.id === id ? body.view : item)), { revalidate: false })
    if (changes.config && id === viewId) update({ vs: null })
    return body.view
  }, [mutate, update, viewId])

  const deleteView = useCallback(async (id: string) => {
    await request(`${VIEWS_KEY}/${id}`, { method: 'DELETE' })
    await mutate((views = []) => views.filter((item) => item.id !== id), { revalidate: false })
    if (id === viewId) update({ view: null, vs: null }, 'push')
  }, [mutate, update, viewId])

  return { viewId, state, base, modified, savedViews, activeSaved, canUpdateActive, setState, selectView, resetView, createView, updateView, deleteView }
}
