'use client'

import {
  ArrowDownIcon,
  ArrowUpDownIcon,
  ArrowUpIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  Columns3Icon,
  FlaskConicalIcon,
  KanbanIcon,
  ListIcon,
  PlusIcon,
  RotateCcwIcon,
  Rows3Icon,
  Rows4Icon,
  SearchIcon,
  Trash2Icon,
  XIcon,
} from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from '@/components/ui/input-group'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { cn } from '@/lib/utils'
import type { RecruitingMemberSummary } from '@/lib/recruiting/types'
import { getColumn, RECRUITING_COLUMNS } from './columns'
import { FilterBuilder } from './FilterBuilder'
import { QUICK_CHIPS } from './filters'
import { columnMenuOrder, moveColumn, type ViewState } from './viewState'

type Props = {
  state: ViewState
  setState: (next: ViewState) => void
  members: Record<number, RecruitingMemberSummary>
  chipCounts?: Record<string, number>
  testCount?: number
  includeTests?: boolean
  onToggleIncludeTests?: () => void
  hasActiveFilters?: boolean
  onResetFilters?: () => void
}

export function SortMenu({ state, setState }: Pick<Props, 'state' | 'setState'>) {
  const used = new Set(state.sorts.map((sort) => sort.id))
  const available = RECRUITING_COLUMNS.filter((column) => !used.has(column.id))
  const setSorts = (sorts: ViewState['sorts']) => setState({ ...state, sorts })
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant={state.sorts.length ? 'secondary' : 'outline'} size="sm" data-testid="sort-button">
          <ArrowUpDownIcon data-icon="inline-start" />Sort
          {state.sorts.length > 0 && <Badge className="h-4 px-1.5">{state.sorts.length}</Badge>}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[min(26rem,calc(100vw-2rem))] p-3">
        <div className="flex flex-col gap-2">
          {state.sorts.length === 0 && <p className="text-sm text-muted-foreground">Not sorted. Add a property; later ones break ties.</p>}
          {state.sorts.map((sort, index) => (
            <div key={sort.id} className="flex items-center gap-1.5" data-testid="sort-rule">
              <span className="w-12 text-right text-xs text-muted-foreground">{index === 0 ? 'Sort by' : 'then'}</span>
              <Select value={sort.id} onValueChange={(id) => setSorts(state.sorts.map((item, i) => (i === index ? { ...item, id } : item)))}>
                <SelectTrigger size="sm" className="w-40" aria-label="Sort property"><SelectValue /></SelectTrigger>
                <SelectContent className="max-h-80">
                  {[getColumn(sort.id)!, ...available].map((column) => <SelectItem key={column.id} value={column.id}>{column.label}</SelectItem>)}
                </SelectContent>
              </Select>
              <Select value={sort.desc ? 'desc' : 'asc'} onValueChange={(direction) => setSorts(state.sorts.map((item, i) => (i === index ? { ...item, desc: direction === 'desc' } : item)))}>
                <SelectTrigger size="sm" className="w-32" aria-label="Direction"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="asc">Ascending</SelectItem>
                  <SelectItem value="desc">Descending</SelectItem>
                </SelectContent>
              </Select>
              <Button variant="ghost" size="icon-xs" aria-label="Remove sort" onClick={() => setSorts(state.sorts.filter((_, i) => i !== index))}><Trash2Icon /></Button>
            </div>
          ))}
          {available.length > 0 && state.sorts.length < 5 && (
            <Select value="" onValueChange={(id) => setSorts([...state.sorts, { id, desc: false }])}>
              <SelectTrigger size="sm" className="ml-14 w-44" aria-label="Add sort" data-testid="add-sort"><PlusIcon /><SelectValue placeholder="Add sort" /></SelectTrigger>
              <SelectContent className="max-h-80">{available.map((column) => <SelectItem key={column.id} value={column.id}>{column.label}</SelectItem>)}</SelectContent>
            </Select>
          )}
        </div>
      </PopoverContent>
    </Popover>
  )
}

export function GroupSelect({ state, setState }: Pick<Props, 'state' | 'setState'>) {
  const options = RECRUITING_COLUMNS.filter((column) => column.groupable)
  return (
    <Select value={state.groupBy ?? 'none'} onValueChange={(value) => setState({ ...state, groupBy: value === 'none' ? null : value })}>
      <SelectTrigger size="sm" aria-label="Group by" className={cn('w-auto', state.groupBy && 'bg-secondary')} data-testid="group-select">
        <Rows3Icon /><span className="text-muted-foreground">Group</span><SelectValue />
      </SelectTrigger>
      <SelectContent className="max-h-80">
        <SelectItem value="none">None</SelectItem>
        {options.map((column) => <SelectItem key={column.id} value={column.id}>{column.label}</SelectItem>)}
      </SelectContent>
    </Select>
  )
}

export function ColumnsMenu({ state, setState }: Pick<Props, 'state' | 'setState'>) {
  const order = columnMenuOrder(state)
  const toggle = (id: string, on: boolean) =>
    setState({ ...state, columns: on ? [...state.columns, id] : state.columns.filter((item) => item !== id) })
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="outline" size="sm" data-testid="columns-button"><Columns3Icon data-icon="inline-start" />Properties</Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-72 p-0">
        <div className="flex items-center justify-between border-b border-border px-3 py-2 text-xs text-muted-foreground">
          <span>{state.columns.length} shown</span>
          <span className="flex gap-1">
            <Button variant="ghost" size="xs" onClick={() => setState({ ...state, columns: RECRUITING_COLUMNS.map((column) => column.id) })}>Show all</Button>
            <Button variant="ghost" size="xs" onClick={() => setState({ ...state, columns: ['name'] })}>Hide all</Button>
          </span>
        </div>
        <ul className="max-h-[min(24rem,60vh)] overflow-y-auto p-1">
          {order.map((id) => {
            const column = getColumn(id)!
            const visible = state.columns.includes(id)
            const index = state.columns.indexOf(id)
            return (
              <li key={id} className="flex items-center gap-2 rounded-md px-2 py-1 hover:bg-muted/50">
                <Checkbox
                  id={`column-${id}`}
                  checked={visible}
                  disabled={column.required}
                  onCheckedChange={(checked) => toggle(id, checked === true)}
                />
                <label htmlFor={`column-${id}`} className="flex-1 truncate text-sm">{column.label}</label>
                {visible && (
                  <span className="flex">
                    <Button variant="ghost" size="icon-xs" aria-label={`Move ${column.label} up`} disabled={index === 0} onClick={() => setState({ ...state, columns: moveColumn(state.columns, id, -1) })}><ChevronUpIcon /></Button>
                    <Button variant="ghost" size="icon-xs" aria-label={`Move ${column.label} down`} disabled={index === state.columns.length - 1} onClick={() => setState({ ...state, columns: moveColumn(state.columns, id, 1) })}><ChevronDownIcon /></Button>
                  </span>
                )}
              </li>
            )
          })}
        </ul>
        {Object.keys(state.widths).length > 0 && (
          <div className="border-t border-border p-1">
            <Button variant="ghost" size="xs" className="w-full" onClick={() => setState({ ...state, widths: {} })}>Reset column widths</Button>
          </div>
        )}
      </PopoverContent>
    </Popover>
  )
}

export function QuickChips({
  state,
  setState,
  chipCounts,
  testCount = 0,
  includeTests = false,
  onToggleIncludeTests,
  hasActiveFilters = false,
  onResetFilters,
}: Pick<
  Props,
  'state' | 'setState' | 'chipCounts' | 'testCount' | 'includeTests' | 'onToggleIncludeTests' | 'hasActiveFilters' | 'onResetFilters'
>) {
  return (
    <div className="-mx-1 flex min-w-0 items-center gap-1.5 overflow-x-auto px-1 pb-0.5 sm:flex-wrap sm:overflow-visible" role="group" aria-label="Quick filters">
      {QUICK_CHIPS.map((chip) => {
        const on = state.chips.includes(chip.id)
        const count = chipCounts?.[chip.id]
        return (
          <button
            key={chip.id}
            type="button"
            aria-pressed={on}
            data-testid={`chip-${chip.id}`}
            onClick={() => setState({ ...state, chips: on ? state.chips.filter((id) => id !== chip.id) : [...state.chips, chip.id] })}
            className={cn(
              'inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full border px-2.5 text-xs transition-colors duration-100',
              on ? 'border-primary/60 bg-primary/15 text-foreground' : 'border-border text-muted-foreground hover:border-foreground/30 hover:text-foreground',
            )}
          >
            <span>{chip.label}</span>
            {typeof count === 'number' && (
              <span className={cn('tabular-nums text-[11px]', on ? 'text-foreground/80' : 'text-muted-foreground/80')}>{count}</span>
            )}
            {on && <XIcon className="size-3" aria-hidden />}
          </button>
        )
      })}
      {testCount > 0 && onToggleIncludeTests && (
        <button
          type="button"
          aria-pressed={includeTests}
          data-testid="toggle-include-tests"
          onClick={onToggleIncludeTests}
          className={cn(
            'inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full border px-2.5 text-xs transition-colors duration-100',
            includeTests
              ? 'border-amber-500/50 bg-amber-500/15 text-amber-200'
              : 'border-dashed border-border text-muted-foreground hover:border-foreground/30 hover:text-foreground',
          )}
        >
          <FlaskConicalIcon className="size-3 shrink-0" aria-hidden />
          <span>Include tests ({testCount})</span>
        </button>
      )}
      {hasActiveFilters && onResetFilters && (
        <Button
          type="button"
          variant="ghost"
          size="xs"
          onClick={onResetFilters}
          className="h-7 shrink-0 px-2 text-xs text-muted-foreground hover:text-foreground"
          data-testid="reset-filters"
        >
          <RotateCcwIcon data-icon="inline-start" className="size-3" />
          Reset filters
        </Button>
      )}
    </div>
  )
}

export function ViewToolbar({
  state,
  setState,
  members,
  chipCounts,
  testCount,
  includeTests,
  onToggleIncludeTests,
  hasActiveFilters,
  onResetFilters,
  actions,
}: Props & { actions?: React.ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <InputGroup className="h-8 w-full min-w-0 sm:w-56">
          <InputGroupAddon><SearchIcon /></InputGroupAddon>
          <InputGroupInput
            aria-label="Search applications"
            placeholder="Search name, email, reference…"
            value={state.search}
            onChange={(event) => setState({ ...state, search: event.target.value })}
            data-testid="search-input"
          />
          {state.search && (
            <InputGroupAddon align="inline-end">
              <InputGroupButton size="icon-xs" aria-label="Clear search" onClick={() => setState({ ...state, search: '' })}><XIcon /></InputGroupButton>
            </InputGroupAddon>
          )}
        </InputGroup>
        <div className="flex flex-wrap items-center gap-1.5">
          <FilterBuilder filter={state.filter} members={members} onChange={(filter) => setState({ ...state, filter })} />
          <SortMenu state={state} setState={setState} />
          <span className="hidden sm:inline-flex">
            <GroupSelect state={state} setState={setState} />
          </span>
          {state.type === 'table' && (
            <span className="hidden md:inline-flex">
              <ColumnsMenu state={state} setState={setState} />
            </span>
          )}
        </div>
        <div className="ml-auto flex flex-wrap items-center gap-1.5 sm:gap-2">
          {state.type === 'table' && (
            <ToggleGroup
              type="single"
              size="sm"
              variant="outline"
              value={state.density}
              onValueChange={(value) => value && setState({ ...state, density: value as ViewState['density'] })}
              aria-label="Row density"
              className="hidden md:inline-flex"
            >
              <ToggleGroupItem value="compact" aria-label="Compact rows"><Rows4Icon /></ToggleGroupItem>
              <ToggleGroupItem value="comfortable" aria-label="Comfortable rows"><Rows3Icon /></ToggleGroupItem>
            </ToggleGroup>
          )}
          <ToggleGroup
            type="single"
            size="sm"
            variant="outline"
            value={state.type}
            onValueChange={(value) => value && setState({ ...state, type: value as ViewState['type'] })}
            aria-label="Layout"
          >
            <ToggleGroupItem value="table" aria-label="Table" data-testid="layout-table"><ListIcon /><span className="hidden sm:inline">Table</span></ToggleGroupItem>
            <ToggleGroupItem value="board" aria-label="Board" data-testid="layout-board"><KanbanIcon /><span className="hidden sm:inline">Board</span></ToggleGroupItem>
          </ToggleGroup>
          {actions}
        </div>
      </div>
      <QuickChips
        state={state}
        setState={setState}
        chipCounts={chipCounts}
        testCount={testCount}
        includeTests={includeTests}
        onToggleIncludeTests={onToggleIncludeTests}
        hasActiveFilters={hasActiveFilters}
        onResetFilters={onResetFilters}
      />
    </div>
  )
}

export function SortIndicator({ desc }: { desc: boolean }) {
  return desc ? <ArrowDownIcon className="size-3" /> : <ArrowUpIcon className="size-3" />
}
