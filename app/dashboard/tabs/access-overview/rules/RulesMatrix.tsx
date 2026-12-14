'use client'

import { InfoIcon, ShieldIcon } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import {
  NOT_SET_HELP,
  NOT_SET_LABEL,
  PLATFORM_MODE_LABELS,
  type AccessRulebook,
  type MemberCounts,
  type PlatformMode,
  type RulebookPlatform,
  type RulebookRowGroup,
  type RulebookRule,
} from '@/lib/accessRules'
import { cn } from '@/lib/utils'
import { findRole, indexRules, type CellKey } from './rulebookCells'

const MODES: readonly PlatformMode[] = ['automated', 'hybrid', 'manual']
const GROUPS: readonly RulebookRowGroup[] = ['everyone', 'leadership', 'board', 'departments']
const DISABLED_BADGE = 'border-dashed border-muted-foreground/70 text-muted-foreground'

export function describeCounts({ activeMembers, advisors }: MemberCounts) {
  const parts = [`${activeMembers} active`]
  if (advisors > 0) parts.push(`${advisors} ${advisors === 1 ? 'advisor' : 'advisors'}`)
  return parts.join(' · ')
}

function RuleBadge({ platform, rule }: { platform: RulebookPlatform; rule: RulebookRule | undefined }) {
  if (!rule || rule.targetRole === null) {
    return (
      <>
        <span aria-hidden="true" className="text-muted-foreground">—</span>
        <span className="sr-only">{NOT_SET_LABEL}{rule && !rule.enabled ? ', rule disabled' : ''}</span>
      </>
    )
  }
  const role = findRole(platform, rule.targetRole)
  const privileged = role?.privileged === true
  return (
    <Badge
      variant={!rule.enabled ? 'outline' : privileged ? 'default' : 'secondary'}
      className={cn('max-w-32', !rule.enabled && DISABLED_BADGE)}
    >
      {privileged && rule.enabled && <ShieldIcon data-icon="inline-start" aria-hidden="true" />}
      <span className="truncate">{role?.label ?? rule.targetRole}</span>
      {privileged && <span className="sr-only">, admin-level</span>}
      {!rule.enabled && <span className="sr-only">, rule disabled</span>}
    </Badge>
  )
}

function Legend() {
  return (
    <ul className="flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-muted-foreground">
      <li className="flex items-center gap-1.5"><Badge variant="secondary">Role</Badge>Gives this role</li>
      <li className="flex items-center gap-1.5">
        <Badge><ShieldIcon data-icon="inline-start" aria-hidden="true" />Role</Badge>Admin-level role
      </li>
      <li className="flex items-center gap-1.5">
        <Badge variant="outline" className={DISABLED_BADGE}>Role</Badge>Disabled, ignored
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

export function RulesMatrix({ rulebook, onEdit }: { rulebook: AccessRulebook; onEdit: (cell: CellKey, opener: HTMLElement) => void }) {
  const ruleFor = indexRules(rulebook.rules)
  const columnGroups = MODES.map((mode) => ({ mode, platforms: rulebook.platforms.filter((platform) => platform.mode === mode) }))
    .filter((group) => group.platforms.length > 0)
  const platforms = columnGroups.flatMap((group) => group.platforms)
  const groupStarts = new Set(columnGroups.map((group) => group.platforms[0].id))

  return (
    <div className="flex flex-col gap-3">
      <Legend />
      <Table
        containerClassName="max-h-[70vh] overflow-auto rounded-lg border"
        className="border-separate border-spacing-0 [&_td]:border-b [&_td]:border-border [&_th]:border-b [&_th]:border-border"
      >
        <TableCaption className="sr-only">
          Role per platform for each group of members. Select a cell to edit its rule.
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
          const rows = rulebook.rows.filter((row) => row.group === groupId)
          if (!group || rows.length === 0) return null
          const showGroupRow = !(rows.length === 1 && rows[0].label === group.label)
          return (
            <TableBody key={groupId}>
              {showGroupRow && (
                <TableRow className="hover:bg-transparent">
                  <TableHead scope="rowgroup" className="sticky left-0 z-10 bg-card bg-linear-to-r from-muted to-muted">
                    <span className="font-semibold">{group.label}</span>
                    <span className="ml-2 text-xs font-normal text-muted-foreground">{describeCounts(group)}</span>
                  </TableHead>
                  <TableCell colSpan={platforms.length} className="bg-muted" />
                </TableRow>
              )}
              {rows.map((row) => (
                <TableRow key={`${row.subjectType}:${row.subjectValue}`} className="hover:bg-transparent">
                  <TableHead scope="row" className="sticky left-0 z-10 h-auto min-w-44 bg-card py-2 whitespace-normal">
                    <span className="block font-medium">{row.label}</span>
                    <span className="block text-xs font-normal text-muted-foreground">{describeCounts(row)}</span>
                  </TableHead>
                  {platforms.map((platform) => {
                    const cell = { platformId: platform.id, subjectType: row.subjectType, subjectValue: row.subjectValue }
                    return (
                      <TableCell key={platform.id} className={cn('p-1 text-center', groupStarts.has(platform.id) && 'border-l')}>
                        <button
                          type="button"
                          aria-haspopup="dialog"
                          onClick={(event) => onEdit(cell, event.currentTarget)}
                          className="inline-flex min-h-9 w-full items-center justify-center rounded-md px-1.5 transition-colors duration-100 outline-none hover:bg-muted focus-visible:ring-[3px] focus-visible:ring-ring/50"
                        >
                          <span className="sr-only">{platform.name}, {row.label}: </span>
                          <RuleBadge platform={platform} rule={ruleFor(cell)} />
                        </button>
                      </TableCell>
                    )
                  })}
                </TableRow>
              ))}
            </TableBody>
          )
        })}
      </Table>
    </div>
  )
}
