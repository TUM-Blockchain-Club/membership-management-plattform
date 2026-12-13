'use client'

import { FilterIcon, PlusIcon, Trash2Icon } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import type { RecruitingMemberSummary } from '@/lib/recruiting/types'
import { getColumn, RECRUITING_COLUMNS, type RecruitingColumn } from './columns'
import {
  countRules,
  OPERATOR_LABELS,
  OPERATORS_BY_KIND,
  VALUELESS_OPERATORS,
  type FilterGroup,
  type FilterOperator,
  type FilterRule,
} from './filters'

type Props = {
  filter: FilterGroup
  onChange: (filter: FilterGroup) => void
  members: Record<number, RecruitingMemberSummary>
}

const newRule = (): FilterRule => ({ kind: 'rule', column: 'status', operator: 'is' })

function ConjunctionSelect({ value, onChange, label }: { value: 'and' | 'or'; onChange: (value: 'and' | 'or') => void; label: string }) {
  return (
    <Select value={value} onValueChange={(next) => onChange(next as 'and' | 'or')}>
      <SelectTrigger size="sm" aria-label={label} className="w-30"><SelectValue /></SelectTrigger>
      <SelectContent>
        <SelectItem value="and">All (AND)</SelectItem>
        <SelectItem value="or">Any (OR)</SelectItem>
      </SelectContent>
    </Select>
  )
}

function ValueInput({ rule, column, members, onChange }: { rule: FilterRule; column: RecruitingColumn; members: Record<number, RecruitingMemberSummary>; onChange: (value: FilterRule['value']) => void }) {
  if (VALUELESS_OPERATORS.has(rule.operator)) return null
  const value = rule.value
  if (column.kind === 'member' || column.kind === 'members') {
    if (rule.operator === 'count_gte') {
      return <Input type="number" min={0} className="h-7 w-20" aria-label="Value" value={value === undefined || value === null ? '' : String(value)} onChange={(event) => onChange(event.target.value === '' ? null : Number(event.target.value))} />
    }
    const list = Object.values(members).sort((a, b) => a.name.localeCompare(b.name))
    return (
      <Select value={value === undefined || value === null ? '' : String(value)} onValueChange={(next) => onChange(Number(next))}>
        <SelectTrigger size="sm" aria-label="Member" className="w-40"><SelectValue placeholder="Member…" /></SelectTrigger>
        <SelectContent>{list.map((member) => <SelectItem key={member.id} value={String(member.id)}>{member.name}</SelectItem>)}</SelectContent>
      </Select>
    )
  }
  if (column.options) {
    if (rule.operator === 'is_any_of') {
      const selected = Array.isArray(value) ? value : []
      return (
        <div className="flex max-w-64 flex-wrap gap-1" role="group" aria-label="Values">
          {column.options.map((option) => {
            const on = selected.includes(option.value)
            return (
              <button
                key={option.value}
                type="button"
                aria-pressed={on}
                onClick={() => onChange(on ? selected.filter((item) => item !== option.value) : [...selected, option.value])}
                className={`rounded-full border px-2 py-0.5 text-xs transition-colors duration-100 ${on ? 'border-primary bg-primary/15 text-foreground' : 'border-border text-muted-foreground hover:text-foreground'}`}
              >
                {option.label}
              </button>
            )
          })}
        </div>
      )
    }
    return (
      <Select value={typeof value === 'string' ? value : ''} onValueChange={onChange}>
        <SelectTrigger size="sm" aria-label="Value" className="w-40"><SelectValue placeholder="Value…" /></SelectTrigger>
        <SelectContent>{column.options.map((option) => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}</SelectContent>
      </Select>
    )
  }
  if (column.kind === 'number') {
    return <Input type="number" className="h-7 w-24" aria-label="Value" value={value === undefined || value === null ? '' : String(value)} onChange={(event) => onChange(event.target.value === '' ? null : Number(event.target.value))} />
  }
  if (column.kind === 'date') {
    return <Input type="date" className="h-7 w-40" aria-label="Date" value={typeof value === 'string' ? value : ''} onChange={(event) => onChange(event.target.value)} />
  }
  return <Input className="h-7 w-40" aria-label="Value" placeholder="Text…" value={typeof value === 'string' ? value : ''} onChange={(event) => onChange(event.target.value)} />
}

function RuleRow({ rule, members, onChange, onRemove }: { rule: FilterRule; members: Record<number, RecruitingMemberSummary>; onChange: (rule: FilterRule) => void; onRemove: () => void }) {
  const column = getColumn(rule.column) ?? RECRUITING_COLUMNS[0]
  const operators = OPERATORS_BY_KIND[column.kind]
  return (
    <div className="flex flex-wrap items-center gap-1.5" data-testid="filter-rule">
      <Select
        value={column.id}
        onValueChange={(id) => {
          const next = getColumn(id)!
          onChange({ kind: 'rule', column: id, operator: OPERATORS_BY_KIND[next.kind][0] })
        }}
      >
        <SelectTrigger size="sm" aria-label="Property" className="w-40"><SelectValue /></SelectTrigger>
        <SelectContent className="max-h-80">
          {RECRUITING_COLUMNS.map((item) => <SelectItem key={item.id} value={item.id}>{item.label}</SelectItem>)}
        </SelectContent>
      </Select>
      <Select value={rule.operator} onValueChange={(operator) => onChange({ kind: 'rule', column: rule.column, operator: operator as FilterOperator, value: operator === 'is_any_of' ? [] : rule.operator === 'is_any_of' ? undefined : rule.value })}>
        <SelectTrigger size="sm" aria-label="Condition" className="w-32"><SelectValue /></SelectTrigger>
        <SelectContent>{operators.map((operator) => <SelectItem key={operator} value={operator}>{OPERATOR_LABELS[operator]}</SelectItem>)}</SelectContent>
      </Select>
      <ValueInput rule={rule} column={column} members={members} onChange={(value) => onChange({ ...rule, value })} />
      <Button variant="ghost" size="icon-xs" aria-label="Remove condition" onClick={onRemove}><Trash2Icon /></Button>
    </div>
  )
}

function GroupEditor({ group, members, onChange, depth }: { group: FilterGroup; members: Record<number, RecruitingMemberSummary>; onChange: (group: FilterGroup) => void; depth: number }) {
  const setChild = (index: number, child: FilterRule | FilterGroup | null) =>
    onChange({ ...group, children: child ? group.children.map((item, i) => (i === index ? child : item)) : group.children.filter((_, i) => i !== index) })
  return (
    <div className="flex flex-col gap-2">
      {group.children.map((child, index) => (
        <div key={index} className="flex items-start gap-2">
          <span className="w-12 shrink-0 pt-1.5 text-right text-xs text-muted-foreground">
            {index === 0 ? 'Where' : group.conjunction === 'and' ? 'and' : 'or'}
          </span>
          {child.kind === 'rule' ? (
            <RuleRow rule={child} members={members} onChange={(rule) => setChild(index, rule)} onRemove={() => setChild(index, null)} />
          ) : (
            <div className="flex flex-col gap-2 rounded-lg border border-border bg-muted/20 p-2">
              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                Match <ConjunctionSelect label="Group match" value={child.conjunction} onChange={(conjunction) => setChild(index, { ...child, conjunction })} /> of:
                <Button variant="ghost" size="icon-xs" className="ml-auto" aria-label="Remove group" onClick={() => setChild(index, null)}><Trash2Icon /></Button>
              </div>
              <GroupEditor group={child} members={members} depth={depth + 1} onChange={(next) => setChild(index, next)} />
            </div>
          )}
        </div>
      ))}
      <div className="flex gap-1 pl-14">
        <Button variant="ghost" size="xs" onClick={() => onChange({ ...group, children: [...group.children, newRule()] })} data-testid={depth === 0 ? 'add-filter-rule' : undefined}>
          <PlusIcon data-icon="inline-start" />Add condition
        </Button>
        {depth === 0 && (
          <Button variant="ghost" size="xs" onClick={() => onChange({ ...group, children: [...group.children, { kind: 'group', conjunction: 'or', children: [newRule()] }] })}>
            <PlusIcon data-icon="inline-start" />Add group
          </Button>
        )}
      </div>
    </div>
  )
}

export function FilterBuilder({ filter, onChange, members }: Props) {
  const count = countRules(filter)
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant={count ? 'secondary' : 'outline'} size="sm" data-testid="filter-button">
          <FilterIcon data-icon="inline-start" />Filter
          {count > 0 && <Badge variant="default" className="h-4 px-1.5">{count}</Badge>}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[min(40rem,calc(100vw-2rem))] p-3">
        <div className="mb-3 flex items-center gap-2 text-sm">
          <span className="text-muted-foreground">Match</span>
          <ConjunctionSelect label="Match" value={filter.conjunction} onChange={(conjunction) => onChange({ ...filter, conjunction })} />
          <span className="text-muted-foreground">of these conditions</span>
          {count > 0 && <Button variant="ghost" size="xs" className="ml-auto" onClick={() => onChange({ ...filter, children: [] })}>Clear</Button>}
        </div>
        {count === 0 && <p className="mb-2 pl-14 text-sm text-muted-foreground">No filters. All applications are shown.</p>}
        <GroupEditor group={filter} members={members} onChange={onChange} depth={0} />
      </PopoverContent>
    </Popover>
  )
}
