'use client'

import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import dynamic from 'next/dynamic'
import useSWR from 'swr'
import type { RowSelectionState } from '@tanstack/react-table'
import { DownloadIcon, RotateCcwIcon, SaveIcon, StarIcon, UserPlusIcon, XIcon } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import type { RecruitingFormDefinition } from '@/lib/recruiting/formDefinition'
import type { RecruitingAction } from '@/lib/recruiting/pipeline'
import type {
  RecruitingApplicationListItem,
  RecruitingApplicationsResponse,
  RecruitingSavedViewRow,
} from '@/lib/recruiting/types'
import { BulkRejectButton } from '../actions/BulkRejectButton'
import { ApplicationPanel } from '../panel/ApplicationPanel'
import { buildCsv, downloadCsv } from '../views/csv'
import { filterRows } from '../views/filters'
import { groupRows, sortRows } from '../views/process'
import { buildRows, type RecruitingRow, type RecruitingViewContext } from '../views/rowModel'
import { useViewState } from '../views/useViewState'
import { useWorkspaceUrl } from '../views/useWorkspaceUrl'
import { ViewTabs } from '../views/ViewTabs'
import { ViewToolbar } from '../views/ViewToolbar'
import { ApplicationsTable } from './ApplicationsTable'

// Loaded on first use (board layout, "Add applicant") so the table view stays within the JS budget
// of `pnpm bench:pages:browser`: the board brings dnd-kit, the manual form every field type.
const ApplicationsBoard = dynamic(() => import('../board/ApplicationsBoard').then((module) => module.ApplicationsBoard), { ssr: false })
const ManualAddDialog = dynamic(() => import('../manual/ManualAddDialog').then((module) => module.ManualAddDialog), { ssr: false })

async function loadApplications(url: string): Promise<RecruitingApplicationsResponse> {
  const response = await fetch(url, { cache: 'no-store' })
  const payload = await response.json().catch(() => null)
  if (!response.ok || !payload?.ok) throw new Error(payload?.message ?? 'Applications could not be loaded.')
  return payload
}

export const applicationsKey = (cycleId: string) => `/api/recruiting/applications?cycle=${encodeURIComponent(cycleId)}`

function isTypingTarget(target: EventTarget | null) {
  const element = target as HTMLElement | null
  if (!element) return false
  return element.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(element.tagName) || element.getAttribute('role') === 'combobox'
}

const anyOverlayOpen = () => Boolean(document.querySelector('[role="dialog"][data-state="open"], [role="menu"], [role="listbox"], [data-radix-popper-content-wrapper]'))

export type ApplicationsWorkspaceProps = {
  initial: RecruitingApplicationsResponse
  savedViews: RecruitingSavedViewRow[]
  formDefinition: RecruitingFormDefinition | null
  /**
   * Extra bulk actions (E6's "Reject selected"); receives the selected rows and a function that clears the selection.
   * Renders inside the fixed-height (h-9), non-wrapping bulk row: use `size="sm"` buttons and `shrink-0` wrappers.
   */
  bulkActionsSlot?: (selected: RecruitingApplicationListItem[], clearSelection: () => void, refresh: () => void) => ReactNode
}

export function ApplicationsWorkspace({ initial, savedViews: initialViews, formDefinition, bulkActionsSlot }: ApplicationsWorkspaceProps) {
  const key = applicationsKey(initial.cycle.id)
  const { data, mutate, error } = useSWR(key, loadApplications, {
    fallbackData: initial,
    revalidateOnMount: false,
    refreshInterval: 30_000,
    revalidateOnFocus: true,
    keepPreviousData: true,
  })
  const response = data ?? initial
  const viewerId = response.viewer.member_id
  const views = useViewState(initialViews, viewerId)
  const { state, setState } = views
  const { searchParams, update } = useWorkspaceUrl()
  const activeId = searchParams.get('app')

  // "now" advances with each data refresh so day counters stay current without an idle timer.
  const now = useMemo(() => new Date(), [response]) // eslint-disable-line react-hooks/exhaustive-deps
  const context: RecruitingViewContext = useMemo(() => ({ viewerId, members: response.members, now }), [viewerId, response.members, now])
  const rows = useMemo(() => buildRows(response.items, now), [response.items, now])
  const visible = useMemo(
    () => sortRows(filterRows(rows, { filter: state.filter, chips: state.chips, search: state.search }, context), state.sorts, context),
    [rows, state.filter, state.chips, state.search, state.sorts, context],
  )
  const groups = useMemo(() => (state.groupBy ? groupRows(visible, state.groupBy, context) : null), [visible, state.groupBy, context])
  // Panel navigation follows what is on screen (group order when grouped).
  const ordered = useMemo(() => (groups ? groups.flatMap((group) => group.rows) : visible), [groups, visible])

  const [selection, setSelection] = useState<RowSelectionState>({})
  const [pendingMarks, setPendingMarks] = useState<Set<string>>(new Set())
  const [manualOpen, setManualOpen] = useState(false)
  // Mounted from the first open on (keeps the draft when the dialog is closed and reopened).
  const [manualUsed, setManualUsed] = useState(false)
  if (manualOpen && !manualUsed) setManualUsed(true)
  const [bulkBusy, setBulkBusy] = useState(false)
  const selectedItems = useMemo(() => response.items.filter((item) => selection[item.id]), [response.items, selection])
  const clearSelection = useCallback(() => setSelection({}), [])

  const activeRow = activeId ? rows.find((row) => row.id === activeId) ?? null : null
  const activeIndex = activeRow ? ordered.findIndex((row) => row.id === activeRow.id) : -1

  const open = useCallback((id: string | null) => {
    update({ app: id, intent: null }, activeId && id ? 'replace' : 'push')
  }, [activeId, update])

  const navigate = useCallback((offset: -1 | 1) => {
    if (!ordered.length) return
    const index = activeIndex === -1 ? (offset === 1 ? 0 : ordered.length - 1) : activeIndex + offset
    const next = ordered[Math.max(0, Math.min(ordered.length - 1, index))]
    if (next && next.id !== activeId) update({ app: next.id, intent: null })
  }, [activeId, activeIndex, ordered, update])

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || isTypingTarget(event.target)) return
      if (event.key === 'Escape' && activeId && !anyOverlayOpen()) {
        event.preventDefault()
        open(null)
      } else if ((event.key === 'j' || event.key === 'k') && !anyOverlayOpen()) {
        if (!activeId) return
        event.preventDefault()
        navigate(event.key === 'j' ? 1 : -1)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [activeId, navigate, open])

  const refresh = useCallback(() => { void mutate() }, [mutate])

  const togglePotential = useCallback(async (row: RecruitingRow) => {
    setPendingMarks((current) => new Set(current).add(row.id))
    const marked = row.item.potential_mark_member_ids.includes(viewerId)
    // Optimistic: flip the viewer's mark locally, then confirm with the server's answer.
    await mutate((current) => current && {
      ...current,
      items: current.items.map((item) => item.id !== row.id ? item : {
        ...item,
        potential_mark_member_ids: marked ? item.potential_mark_member_ids.filter((id) => id !== viewerId) : [...item.potential_mark_member_ids, viewerId],
      }),
    }, { revalidate: false })
    try {
      const result = await fetch(`/api/recruiting/applications/${row.id}/marks`, { method: 'POST' })
      const payload = await result.json().catch(() => null)
      if (!result.ok || !payload?.ok) throw new Error(payload?.message ?? 'The mark could not be saved.')
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : 'The mark could not be saved.')
    } finally {
      setPendingMarks((current) => { const next = new Set(current); next.delete(row.id); return next })
      void mutate()
    }
  }, [mutate, viewerId])

  async function bulkMarkPotential() {
    const targets = selectedItems.filter((item) => !item.potential_mark_member_ids.includes(viewerId))
    if (!targets.length) return toast.message('You already marked all selected applicants.')
    setBulkBusy(true)
    let failed = 0
    for (let index = 0; index < targets.length; index += 4) {
      const results = await Promise.all(targets.slice(index, index + 4).map((item) =>
        fetch(`/api/recruiting/applications/${item.id}/marks`, { method: 'POST' }).then((result) => result.ok).catch(() => false)))
      failed += results.filter((ok) => !ok).length
    }
    setBulkBusy(false)
    await mutate()
    if (failed) toast.error(`${failed} of ${targets.length} marks could not be saved.`)
    else toast.success(`Marked ${targets.length} as potential.`)
  }

  function exportCsv() {
    const source = selectedItems.length ? ordered.filter((row) => selection[row.id]) : ordered
    const columns = state.columns
    downloadCsv(`recruiting-${response.cycle.id}-${new Date().toISOString().slice(0, 10)}.csv`, buildCsv(source, columns, context))
  }

  function onBoardAction(row: RecruitingRow, action: RecruitingAction) {
    // The action bar (E6) owns confirmations and emails; it can read `?intent=` to start this action.
    update({ app: row.id, intent: action }, 'push')
  }

  const handlers = useMemo(() => ({ onTogglePotential: togglePotential, pendingMarks }), [togglePotential, pendingMarks])
  const selectedCount = selectedItems.length
  const bulkMode = selectedCount > 0

  return (
    <div className="flex flex-col gap-3" data-testid="applications-workspace">
      <ViewTabs views={views} viewerId={viewerId} />
      <ViewToolbar
        state={state}
        setState={setState}
        members={response.members}
        actions={formDefinition && (
          <Button size="sm" onClick={() => setManualOpen(true)} data-testid="manual-add-open">
            <UserPlusIcon data-icon="inline-start" /><span className="hidden sm:inline">Add applicant</span><span className="sm:hidden">Add</span>
          </Button>
        )}
      />

      {/* One row, two states: the result count (plus view controls), or the bulk toolbar while rows are
          selected. Fixed height and no wrapping, so selecting never moves the table; sticky keeps its
          in-flow space and holds the toolbar in reach while scrolling, below the dashboard header (h-14). */}
      <div
        className={cn(
          'flex h-9 shrink-0 items-center gap-2 overflow-x-auto text-sm transition-[background-color,box-shadow]',
          bulkMode ? 'sticky top-16 z-20 rounded-xl bg-popover px-1.5 text-popover-foreground shadow-lg ring-1 ring-border' : '-mx-1 px-1 text-muted-foreground',
        )}
        role={bulkMode ? 'toolbar' : undefined}
        aria-label={bulkMode ? 'Bulk actions' : undefined}
        data-testid={bulkMode ? 'bulk-bar' : 'result-row'}
      >
        {bulkMode ? (
          <>
            <span className="shrink-0 pl-1.5 font-medium tabular-nums">{selectedCount} selected</span>
            <Button variant="outline" size="sm" disabled={bulkBusy} onClick={() => void bulkMarkPotential()} aria-label="Mark potential">
              <StarIcon data-icon="inline-start" /><span className="hidden sm:inline">Mark potential</span>
            </Button>
            <Button variant="outline" size="sm" onClick={exportCsv} data-testid="bulk-export" aria-label="Export CSV">
              <DownloadIcon data-icon="inline-start" /><span className="hidden sm:inline">Export CSV</span>
            </Button>
            {bulkActionsSlot
              ? bulkActionsSlot(selectedItems, clearSelection, refresh)
              : <BulkRejectButton selected={selectedItems} onDone={() => { clearSelection(); refresh() }} />}
            <Button variant="ghost" size="sm" className="ml-auto" onClick={clearSelection} aria-label="Clear selection">
              <XIcon data-icon="inline-start" /><span className="hidden sm:inline">Clear</span>
            </Button>
          </>
        ) : (
          <>
            <span className="shrink-0 tabular-nums" data-testid="result-count">{visible.length} of {rows.length} applications</span>
            {error && <span className="min-w-0 truncate text-destructive">· Refresh failed, showing the last data</span>}
            {views.modified && (
              <span className="ml-auto flex shrink-0 items-center gap-1" data-testid="view-modified">
                <span className="mr-1 hidden text-xs sm:inline">View changed</span>
                <Button variant="ghost" size="xs" onClick={views.resetView}><RotateCcwIcon data-icon="inline-start" />Reset</Button>
                {views.canUpdateActive && views.activeSaved && (
                  <Button variant="secondary" size="xs" className="max-w-56" onClick={() => views.updateView(views.activeSaved!.id, { config: state }).then(() => toast.success('View updated.')).catch((cause) => toast.error(cause.message))}>
                    <SaveIcon data-icon="inline-start" /><span className="truncate">Update<span className="hidden sm:inline"> “{views.activeSaved.name}”</span></span>
                  </Button>
                )}
              </span>
            )}
          </>
        )}
      </div>

      {state.type === 'table' ? (
        <ApplicationsTable
          rows={visible}
          groups={groups}
          state={state}
          setState={setState}
          context={context}
          selection={selection}
          onSelectionChange={setSelection}
          activeId={activeId}
          onOpen={(id) => open(id)}
          handlers={handlers}
        />
      ) : (
        <ApplicationsBoard rows={visible} context={context} activeId={activeId} onOpen={(id) => open(id)} onBoardAction={onBoardAction} handlers={handlers} />
      )}

      {selectedCount === 0 && visible.length > 0 && (
        <div className="flex justify-end">
          <Button variant="ghost" size="sm" onClick={exportCsv}><DownloadIcon data-icon="inline-start" />Export {visible.length} as CSV</Button>
        </div>
      )}

      {activeRow && (
        <ApplicationPanel
          key={activeRow.id}
          row={activeRow}
          formDefinition={formDefinition}
          context={context}
          position={{ index: Math.max(0, activeIndex), total: ordered.length }}
          onClose={() => open(null)}
          onNavigate={navigate}
          onChanged={refresh}
          onTogglePotential={togglePotential}
          markPending={pendingMarks.has(activeRow.id)}
        />
      )}

      {formDefinition && manualUsed && (
        <ManualAddDialog
          open={manualOpen}
          onOpenChange={setManualOpen}
          cycleId={response.cycle.id}
          cycleName={response.cycle.name}
          definition={formDefinition}
          onAdded={(id) => { void mutate().then(() => open(id)) }}
        />
      )}
    </div>
  )
}
