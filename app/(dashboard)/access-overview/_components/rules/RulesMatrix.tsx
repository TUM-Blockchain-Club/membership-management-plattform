'use client'

import { useMemo, useState } from 'react'
import {
  BanIcon,
  ChevronRightIcon,
  ChevronsDownUpIcon,
  ChevronsUpDownIcon,
  InfoIcon,
  SearchIcon,
  ShieldIcon,
} from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group'
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import {
  NOT_SET_HELP,
  NOT_SET_LABEL,
  NO_ACCESS_LABEL,
  PLATFORM_MODE_LABELS,
  RULEBOOK_GROUP_LABELS,
  DERIVED_ACCESS_NOTES,
  ruleSubjectAllowed,
  type AccessRulebook,
  type AccessSummary,
  type PlatformMode,
  type RulebookCell,
  type RulebookPlatform,
  type RulebookRow,
  type RulebookRowGroup,
  type RulebookRule,
} from '@/lib/accessRules'
import { cn } from '@/lib/utils'
import { findRole, indexRules, roleLabel, type CellKey } from './rulebookCells'

const MODES: readonly PlatformMode[] = ['automated', 'hybrid', 'manual']
const GROUPS: readonly RulebookRowGroup[] = ['active', 'leadership', 'board', 'departments', 'statuses']
const DISABLED_BADGE = 'border-dashed border-muted-foreground/70 text-muted-foreground'
const DIFFERS_CELL = 'bg-amber-500/10 ring-1 ring-inset ring-amber-500/60'

const describeMembers = (count: number) => (count === 1 ? '1 member' : `${count} members`)

/** The rule's own value when it decides; otherwise the inherited value, shown muted. */
function CellValue({
  platform,
  rule,
  cell,
}: {
  platform: RulebookPlatform
  rule: RulebookRule | undefined
  cell: RulebookCell | undefined
}) {
  const own =
    rule?.enabled && (rule.targetRole !== null || rule.noAccess || rule.subjectType === 'member') ? rule : undefined
  const summary: AccessSummary | undefined = own ? cell?.effective : cell?.inherited
  const inherited = !own

  if (rule && !rule.enabled && rule.targetRole) {
    return (
      <Badge variant="outline" className={cn('max-w-32', DISABLED_BADGE)}>
        <span className="truncate">{roleLabel(platform, rule.targetRole)}</span>
        <span className="sr-only">
          , rule disabled; inherits {summary?.role ? roleLabel(platform, summary.role) : NO_ACCESS_LABEL}
        </span>
      </Badge>
    )
  }
  if (own?.noAccess) {
    return (
      <Badge variant="outline" className="max-w-32">
        <BanIcon data-icon="inline-start" aria-hidden="true" />
        {NO_ACCESS_LABEL}
      </Badge>
    )
  }
  if (!summary?.role) {
    return (
      <>
        <span aria-hidden="true" className="text-muted-foreground">
          —
        </span>
        <span className="sr-only">{inherited ? `${NOT_SET_LABEL}, no access` : NO_ACCESS_LABEL}</span>
      </>
    )
  }
  const role = findRole(platform, summary.role)
  const privileged = role?.privileged === true
  const listCount = Object.values(summary.lists).reduce((total, list) => total + (list?.length ?? 0), 0)
  return (
    <Badge
      variant={inherited ? 'outline' : privileged ? 'default' : 'secondary'}
      className={cn('max-w-32', inherited && 'border-transparent font-normal text-muted-foreground')}
    >
      {privileged && !inherited && <ShieldIcon data-icon="inline-start" aria-hidden="true" />}
      <span className="truncate">{role?.label ?? summary.role}</span>
      {listCount > 0 && <span className="text-[0.625rem] tabular-nums opacity-70">+{listCount}</span>}
      <span className="sr-only">
        {privileged ? ', admin-level' : ''}
        {inherited ? `, inherited from ${summary.source ?? 'the row above'}` : ''}
        {listCount > 0 ? `, ${listCount} groups, teams or collections` : ''}
      </span>
    </Badge>
  )
}

function Legend() {
  return (
    <ul className="flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-muted-foreground">
      <li className="flex items-center gap-1.5">
        <Badge variant="secondary">Role</Badge>Set on this row
      </li>
      <li className="flex items-center gap-1.5">
        <Badge variant="outline" className="border-transparent font-normal text-muted-foreground">
          Role
        </Badge>
        Inherited
      </li>
      <li className="flex items-center gap-1.5">
        <Badge>
          <ShieldIcon data-icon="inline-start" aria-hidden="true" />
          Role
        </Badge>
        Admin-level role
      </li>
      <li className="flex items-center gap-1.5">
        <Badge variant="outline">
          <BanIcon data-icon="inline-start" aria-hidden="true" />
          {NO_ACCESS_LABEL}
        </Badge>
        Blocks inherited access
      </li>
      <li className="flex items-center gap-1.5">
        <span className={cn('inline-block size-4 rounded-sm', DIFFERS_CELL)} aria-hidden="true" />
        Differs from what it would inherit
      </li>
      <li className="flex items-center gap-1.5">
        <span aria-hidden="true">—</span>
        {NOT_SET_LABEL}
        <Tooltip>
          <TooltipTrigger asChild>
            <Button variant="ghost" size="icon-xs" className="size-5 text-muted-foreground">
              <InfoIcon aria-hidden="true" />
              <span className="sr-only">What {NOT_SET_LABEL} means</span>
            </Button>
          </TooltipTrigger>
          <TooltipContent className="max-w-64">{NOT_SET_HELP}</TooltipContent>
        </Tooltip>
      </li>
    </ul>
  )
}

/** Rows whose label or description matches, plus every row above them so they can be shown. */
function matchingRows(rows: readonly RulebookRow[], query: string) {
  const text = query.trim().toLowerCase()
  if (!text) return null
  const byId = new Map(rows.map((row) => [row.id, row]))
  const keep = new Set<string>()
  for (const row of rows) {
    if (!`${row.label} ${row.description ?? ''}`.toLowerCase().includes(text)) continue
    for (
      let current: RulebookRow | undefined = row;
      current;
      current = current.parentId ? byId.get(current.parentId) : undefined
    ) {
      keep.add(current.id)
    }
  }
  return keep
}

export function RulesMatrix({
  rulebook,
  onEdit,
}: {
  rulebook: AccessRulebook
  onEdit: (cell: CellKey, opener: HTMLElement) => void
}) {
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set())
  const [query, setQuery] = useState('')
  const ruleFor = useMemo(() => indexRules(rulebook.rules), [rulebook.rules])
  const matches = useMemo(() => matchingRows(rulebook.rows, query), [rulebook.rows, query])
  const columnGroups = MODES.map((mode) => ({
    mode,
    platforms: rulebook.platforms.filter((platform) => platform.mode === mode),
  })).filter((group) => group.platforms.length > 0)
  const platforms = columnGroups.flatMap((group) => group.platforms)
  const groupStarts = new Set(columnGroups.map((group) => group.platforms[0].id))
  const expandable = rulebook.rows.filter((row) => row.childCount > 0)

  const byId = new Map(rulebook.rows.map((row) => [row.id, row]))
  const isVisible = (row: RulebookRow) => {
    if (matches) return matches.has(row.id)
    for (let parentId = row.parentId; parentId; parentId = byId.get(parentId)?.parentId ?? null) {
      if (!expanded.has(parentId)) return false
    }
    return true
  }
  const toggle = (id: string) =>
    setExpanded((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <Legend />
        <div className="flex items-center gap-2">
          <InputGroup className="w-full lg:w-64">
            <InputGroupAddon>
              <SearchIcon aria-hidden="true" />
            </InputGroupAddon>
            <InputGroupInput
              type="search"
              placeholder="Find a member or row"
              aria-label="Find a member or row"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </InputGroup>
          <Button
            variant="outline"
            size="sm"
            disabled={Boolean(matches)}
            onClick={() => setExpanded(expanded.size ? new Set() : new Set(expandable.map((row) => row.id)))}
          >
            {expanded.size ? (
              <ChevronsDownUpIcon data-icon="inline-start" />
            ) : (
              <ChevronsUpDownIcon data-icon="inline-start" />
            )}
            {expanded.size ? 'Collapse all' : 'Expand all'}
          </Button>
        </div>
      </div>
      <Table
        containerClassName="max-h-[70vh] overflow-auto rounded-lg border"
        className="border-separate border-spacing-0 [&_td]:border-b [&_td]:border-border [&_th]:border-b [&_th]:border-border"
      >
        <TableCaption className="sr-only">
          Role per platform for each group of members. Expand a row to see its members or seats. Select a cell to edit
          its rule.
        </TableCaption>
        <TableHeader className="sticky top-0 z-20">
          <TableRow className="hover:bg-transparent">
            <TableHead rowSpan={2} scope="col" className="sticky left-0 z-30 bg-card pb-2 align-bottom">
              Members
            </TableHead>
            {columnGroups.map((group) => (
              <TableHead
                key={group.mode}
                colSpan={group.platforms.length}
                scope="colgroup"
                className="h-8 border-l bg-card text-center text-xs font-medium text-muted-foreground"
              >
                {PLATFORM_MODE_LABELS[group.mode]}
              </TableHead>
            ))}
          </TableRow>
          <TableRow className="hover:bg-transparent">
            {platforms.map((platform) => (
              <TableHead
                key={platform.id}
                scope="col"
                className={cn('min-w-24 bg-card text-center', groupStarts.has(platform.id) && 'border-l')}
              >
                {platform.name}
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        {GROUPS.map((groupId) => {
          const group = rulebook.groups.find((item) => item.id === groupId)
          const rows = rulebook.rows.filter((row) => row.group === groupId && isVisible(row))
          if (!group || rows.length === 0) return null
          const showGroupRow = groupId !== 'active'
          return (
            <TableBody key={groupId}>
              {showGroupRow && (
                <TableRow className="hover:bg-transparent">
                  <TableHead scope="rowgroup" className="sticky left-0 z-10 bg-card bg-linear-to-r from-muted to-muted">
                    <span className="font-semibold">{RULEBOOK_GROUP_LABELS[groupId]}</span>
                    <span className="ml-2 text-xs font-normal text-muted-foreground">
                      {describeMembers(group.memberCount)}
                    </span>
                  </TableHead>
                  <TableCell colSpan={platforms.length} className="bg-muted" />
                </TableRow>
              )}
              {rows.map((row) => {
                const open = matches ? true : expanded.has(row.id)
                const isMember = row.subjectType === 'member'
                return (
                  <TableRow key={row.id} className="hover:bg-transparent">
                    <TableHead
                      scope="row"
                      className="sticky left-0 z-10 h-auto min-w-56 bg-card py-2 whitespace-normal"
                    >
                      <div className="flex items-start gap-1" style={{ paddingLeft: `${row.depth * 1.25}rem` }}>
                        {row.childCount > 0 ? (
                          <Button
                            variant="ghost"
                            size="icon-xs"
                            className="mt-0.5 size-5 shrink-0"
                            aria-expanded={open}
                            disabled={Boolean(matches)}
                            onClick={() => toggle(row.id)}
                          >
                            <ChevronRightIcon
                              aria-hidden="true"
                              className={cn('transition-transform duration-100', open && 'rotate-90')}
                            />
                            <span className="sr-only">
                              {open ? 'Collapse' : 'Expand'} {row.label}
                            </span>
                          </Button>
                        ) : (
                          <span className="size-5 shrink-0" aria-hidden="true" />
                        )}
                        <div className="min-w-0">
                          <span className={cn('block', isMember ? 'font-normal' : 'font-medium')}>{row.label}</span>
                          <span className="block text-xs font-normal text-muted-foreground">
                            {[row.description, !isMember && describeMembers(row.memberCount)]
                              .filter(Boolean)
                              .join(' · ')}
                          </span>
                        </div>
                      </div>
                    </TableHead>
                    {platforms.map((platform) => {
                      const key = {
                        platformId: platform.id,
                        subjectType: row.subjectType,
                        subjectValue: row.subjectValue,
                      }
                      const cell = rulebook.cells[row.subjectKey]?.[platform.id]
                      const differs = cell?.differs === true
                      const baseline = cell?.withoutGrant ?? cell?.inherited
                      // Access Management takes only its seats and single members; other rows show what they get.
                      // Pitch follows Google Workspace; Access Management takes only its seats and single members.
                      // Neither cell opens the editor; both show what the row gets.
                      const readOnlyNote = platform.derivedFrom
                        ? (DERIVED_ACCESS_NOTES[platform.id]?.cell ??
                          `${platform.name} follows another platform and has no rules of its own.`)
                        : !ruleSubjectAllowed(platform, row.subjectType, row.subjectValue)
                          ? `${platform.name} can only be set for its seats or a single member.`
                          : null
                      if (readOnlyNote) {
                        return (
                          <TableCell
                            key={platform.id}
                            className={cn('p-1 text-center', groupStarts.has(platform.id) && 'border-l')}
                          >
                            <div
                              title={readOnlyNote}
                              className="inline-flex min-h-9 w-full items-center justify-center px-1.5 opacity-60"
                            >
                              <span className="sr-only">
                                {platform.name}, {row.label}, not editable:{' '}
                              </span>
                              <CellValue
                                platform={platform}
                                rule={undefined}
                                cell={cell && { ...cell, inherited: cell.effective }}
                              />
                            </div>
                          </TableCell>
                        )
                      }
                      return (
                        <TableCell
                          key={platform.id}
                          className={cn('p-1 text-center', groupStarts.has(platform.id) && 'border-l')}
                        >
                          <button
                            type="button"
                            aria-haspopup="dialog"
                            onClick={(event) => onEdit(key, event.currentTarget)}
                            className={cn(
                              'inline-flex min-h-9 w-full items-center justify-center rounded-md px-1.5 transition-colors duration-100 outline-none hover:bg-muted focus-visible:ring-[3px] focus-visible:ring-ring/50',
                              differs && DIFFERS_CELL,
                            )}
                          >
                            <span className="sr-only">
                              {platform.name}, {row.label}:{' '}
                            </span>
                            <CellValue platform={platform} rule={ruleFor(key)} cell={cell} />
                            {differs && (
                              <span className="sr-only">
                                {cell.withoutGrant
                                  ? '. A personal grant differs from the rules, which give '
                                  : '. Differs from the inherited '}
                                {baseline?.role ? roleLabel(platform, baseline.role) : NO_ACCESS_LABEL.toLowerCase()}
                              </span>
                            )}
                          </button>
                        </TableCell>
                      )
                    })}
                  </TableRow>
                )
              })}
            </TableBody>
          )
        })}
      </Table>
    </div>
  )
}
