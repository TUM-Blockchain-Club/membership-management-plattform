'use client'

import { useMemo, useState } from 'react'
import {
  columnOrderingFeature,
  columnResizingFeature,
  columnSizingFeature,
  columnVisibilityFeature,
  createColumnHelper,
  rowSelectionFeature,
  tableFeatures,
  useTable,
  type ColumnSizingState,
  type RowSelectionState,
  type Updater,
} from '@tanstack/react-table'
import { ArrowLeftIcon, ArrowRightIcon, ChevronRightIcon, EyeOffIcon, Rows3Icon } from 'lucide-react'
import { Checkbox } from '@/components/ui/checkbox'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/utils'
import { RECRUITING_COLUMNS, getColumn } from '../views/columns'
import type { RowGroup } from '../views/process'
import type { RecruitingRow, RecruitingViewContext } from '../views/rowModel'
import { moveColumn, type ViewState } from '../views/viewState'
import { SortIndicator } from '../views/ViewToolbar'
import { renderCell, type CellHandlers } from './cells'

const features = tableFeatures({ columnVisibilityFeature, columnOrderingFeature, columnSizingFeature, columnResizingFeature, rowSelectionFeature })
const helper = createColumnHelper<typeof features, RecruitingRow>()

const SELECT_ID = '__select'
const SELECT_WIDTH = 36

// Stable column definitions (module scope): TanStack owns visibility, order, sizing, resizing and
// selection; filtering/sorting/grouping run in ../views so the board and CSV share them.
const COLUMN_DEFS = [
  helper.display({ id: SELECT_ID, size: SELECT_WIDTH, minSize: SELECT_WIDTH, maxSize: SELECT_WIDTH, enableResizing: false, enableHiding: false }),
  ...RECRUITING_COLUMNS.map((column) =>
    helper.display({ id: column.id, size: column.width, minSize: column.minWidth ?? 60, maxSize: 800, header: column.label }),
  ),
]

const getRowId = (row: RecruitingRow) => row.id

type Props = {
  rows: RecruitingRow[]
  groups: RowGroup[] | null
  state: ViewState
  setState: (next: ViewState) => void
  context: RecruitingViewContext
  selection: RowSelectionState
  onSelectionChange: (next: RowSelectionState) => void
  activeId: string | null
  onOpen: (id: string) => void
  handlers: CellHandlers
}

export function ApplicationsTable({ rows, groups, state, setState, context, selection, onSelectionChange, activeId, onOpen, handlers }: Props) {
  const columnVisibility = useMemo(
    () => Object.fromEntries(RECRUITING_COLUMNS.map((column) => [column.id, state.columns.includes(column.id)])),
    [state.columns],
  )
  const columnOrder = useMemo(() => [SELECT_ID, ...state.columns], [state.columns])
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set())

  const table = useTable({
    features,
    columns: COLUMN_DEFS,
    data: rows,
    getRowId,
    state: { columnVisibility, columnOrder, columnSizing: state.widths, rowSelection: selection },
    // Widths commit once per drag ('onEnd') straight into the view state (and URL).
    onColumnSizingChange: (updater: Updater<ColumnSizingState>) => {
      const next = typeof updater === 'function' ? updater(state.widths) : updater
      const widths = Object.fromEntries(Object.entries(next).filter(([id]) => id !== SELECT_ID).map(([id, width]) => [id, Math.round(width)]))
      setState({ ...state, widths })
    },
    onRowSelectionChange: (updater: Updater<RowSelectionState>) => onSelectionChange(typeof updater === 'function' ? updater(selection) : updater),
    enableRowSelection: true,
    columnResizeMode: 'onEnd',
  })

  const resizeDelta = table.state.columnResizing.deltaOffset ?? 0

  const headers = table.getHeaderGroups()[0]?.headers ?? []
  const rowsById = table.getRowModel().rowsById
  const visibleCount = headers.length
  const sortIndex = (id: string) => state.sorts.findIndex((sort) => sort.id === id)
  const rowHeight = state.density === 'compact' ? 'h-9' : 'h-12'
  const allSelected = table.getIsAllRowsSelected()
  const someSelected = table.getIsSomeRowsSelected()

  const setSort = (id: string, desc: boolean | null) => {
    const others = state.sorts.filter((sort) => sort.id !== id)
    setState({ ...state, sorts: desc === null ? others : [{ id, desc }, ...others] })
  }

  const renderRow = (row: RecruitingRow) => {
    const tableRow = rowsById[row.id]
    if (!tableRow) return null
    const selected = tableRow.getIsSelected()
    return (
      <tr
        key={row.id}
        data-testid="application-row"
        data-application-id={row.id}
        data-state={selected ? 'selected' : undefined}
        aria-selected={activeId === row.id}
        onClick={() => onOpen(row.id)}
        className={cn(
          'group/row cursor-pointer border-b border-border/60 transition-colors duration-100 hover:bg-muted/40',
          rowHeight,
          activeId === row.id && 'bg-primary/10 hover:bg-primary/15',
          selected && 'bg-muted/60',
        )}
      >
        {tableRow.getVisibleCells().map((cell) => {
          const id = cell.column.id
          const sticky = id === SELECT_ID ? 'sticky left-0 z-[1]' : id === 'name' ? 'sticky z-[1]' : ''
          return (
            <td
              key={cell.id}
              style={{ width: cell.column.getSize(), left: id === 'name' ? SELECT_WIDTH : undefined }}
              className={cn('overflow-hidden px-2 align-middle whitespace-nowrap', sticky, sticky && 'bg-background group-hover/row:bg-[color-mix(in_oklab,var(--muted)_40%,var(--background))]', activeId === row.id && sticky && 'bg-[color-mix(in_oklab,var(--primary)_10%,var(--background))]')}
              onClick={id === SELECT_ID ? (event) => event.stopPropagation() : undefined}
            >
              {id === SELECT_ID ? (
                <Checkbox
                  checked={selected}
                  onCheckedChange={(checked) => tableRow.toggleSelected(checked === true)}
                  aria-label={`Select ${row.item.full_name}`}
                  className="opacity-60 group-hover/row:opacity-100 data-[state=checked]:opacity-100"
                />
              ) : (
                <div className="flex min-w-0 items-center">{renderCell(id, row, context, handlers)}</div>
              )}
            </td>
          )
        })}
      </tr>
    )
  }

  return (
    <div className="relative min-w-0 overflow-x-auto rounded-xl bg-card/40 ring-1 ring-border" data-testid="applications-table">
      <table className="table-fixed border-collapse text-sm" style={{ width: table.getTotalSize() }}>
        <thead className="sticky top-0 z-[2] bg-background">
          <tr className="border-b border-border">
            {headers.map((header) => {
              const id = header.column.id
              if (id === SELECT_ID) {
                return (
                  <th key={header.id} style={{ width: SELECT_WIDTH }} className="sticky left-0 z-[3] bg-background px-2">
                    <Checkbox
                      checked={allSelected ? true : someSelected ? 'indeterminate' : false}
                      onCheckedChange={(checked) => table.toggleAllRowsSelected(checked === true)}
                      aria-label="Select all"
                    />
                  </th>
                )
              }
              const column = getColumn(id)!
              const index = sortIndex(id)
              const sort = index === -1 ? null : state.sorts[index]
              const position = state.columns.indexOf(id)
              return (
                <th
                  key={header.id}
                  style={{ width: header.getSize(), left: id === 'name' ? SELECT_WIDTH : undefined }}
                  className={cn('relative h-9 px-0 text-left font-medium text-muted-foreground', id === 'name' && 'sticky z-[3] bg-background')}
                  aria-sort={sort ? (sort.desc ? 'descending' : 'ascending') : undefined}
                >
                  <DropdownMenu>
                    <DropdownMenuTrigger className="flex h-9 w-full items-center gap-1 truncate px-2 text-left text-xs font-medium tracking-wide uppercase transition-colors duration-100 hover:bg-muted/50 hover:text-foreground" data-testid={`header-${id}`}>
                      <span className="truncate">{column.label}</span>
                      {sort && (
                        <span className="flex items-center text-foreground">
                          <SortIndicator desc={sort.desc} />
                          {state.sorts.length > 1 && <span className="text-[10px]">{index + 1}</span>}
                        </span>
                      )}
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="start">
                      <DropdownMenuItem onSelect={() => setSort(id, false)}>Sort ascending</DropdownMenuItem>
                      <DropdownMenuItem onSelect={() => setSort(id, true)}>Sort descending</DropdownMenuItem>
                      {sort && <DropdownMenuItem onSelect={() => setSort(id, null)}>Remove sort</DropdownMenuItem>}
                      <DropdownMenuSeparator />
                      {column.groupable && <DropdownMenuItem onSelect={() => setState({ ...state, groupBy: id })}><Rows3Icon />Group by {column.label}</DropdownMenuItem>}
                      <DropdownMenuItem disabled={position <= 0} onSelect={() => setState({ ...state, columns: moveColumn(state.columns, id, -1) })}><ArrowLeftIcon />Move left</DropdownMenuItem>
                      <DropdownMenuItem disabled={position === state.columns.length - 1} onSelect={() => setState({ ...state, columns: moveColumn(state.columns, id, 1) })}><ArrowRightIcon />Move right</DropdownMenuItem>
                      {!column.required && <DropdownMenuItem onSelect={() => setState({ ...state, columns: state.columns.filter((item) => item !== id) })}><EyeOffIcon />Hide</DropdownMenuItem>}
                    </DropdownMenuContent>
                  </DropdownMenu>
                  {header.column.getCanResize() && (
                    <div
                      role="separator"
                      aria-orientation="vertical"
                      aria-label={`Resize ${column.label}`}
                      onMouseDown={header.getResizeHandler()}
                      onTouchStart={header.getResizeHandler()}
                      onDoubleClick={() => header.column.resetSize()}
                      style={{ transform: header.column.getIsResizing() ? `translateX(${resizeDelta}px)` : undefined }}
                      className={cn(
                        'absolute top-1.5 right-0 bottom-1.5 w-1.5 cursor-col-resize touch-none rounded-full transition-colors duration-100 select-none hover:bg-primary/60',
                        header.column.getIsResizing() && 'bg-primary',
                      )}
                    />
                  )}
                </th>
              )
            })}
          </tr>
        </thead>
        {groups ? (
          groups.map((group) => {
            const isCollapsed = collapsed.has(group.key)
            return (
              <tbody key={group.key} data-testid="table-group">
                <tr className="border-b border-border bg-muted/30">
                  <td colSpan={visibleCount} className="px-2 py-1.5">
                    <button
                      type="button"
                      aria-expanded={!isCollapsed}
                      onClick={() => setCollapsed((current) => {
                        const next = new Set(current)
                        if (next.has(group.key)) next.delete(group.key)
                        else next.add(group.key)
                        return next
                      })}
                      className="sticky left-2 inline-flex items-center gap-1.5 text-sm font-medium"
                    >
                      <ChevronRightIcon className={cn('size-4 transition-transform duration-150', !isCollapsed && 'rotate-90')} />
                      {group.label}
                      <span className="text-xs font-normal text-muted-foreground">{group.rows.length}</span>
                    </button>
                  </td>
                </tr>
                {!isCollapsed && group.rows.map(renderRow)}
              </tbody>
            )
          })
        ) : (
          <tbody>{rows.map(renderRow)}</tbody>
        )}
      </table>
      {rows.length === 0 && (
        <p className="px-4 py-10 text-center text-sm text-muted-foreground" data-testid="table-empty">No applications match this view.</p>
      )}
    </div>
  )
}
