'use client'

import { useRef, useState } from 'react'
import useSWR from 'swr'
import { RefreshCwIcon, ScrollTextIcon } from 'lucide-react'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import { Skeleton } from '@/components/ui/skeleton'
import { RULE_PRECEDENCE_NOTE, type AccessRulebook } from '@/lib/accessRules'
import { LOAD_ON_REQUEST, loadAccessData } from '../loadAccessData'
import { RuleEditorSheet } from './RuleEditorSheet'
import { RulesMatrix } from './RulesMatrix'
import { findCellRule, type CellKey } from './rulebookCells'

const RULES_URL = '/api/access-rules'

export function AccessRulesSection() {
  const { data, error, isLoading, isValidating, mutate } = useSWR(
    RULES_URL,
    loadAccessData<AccessRulebook>,
    LOAD_ON_REQUEST,
  )
  // The editor keeps its cell while closing, so its content stays during the close animation.
  const [cell, setCell] = useState<CellKey | null>(null)
  const [editorOpen, setEditorOpen] = useState(false)
  // The sheet opens without a SheetTrigger, so it returns focus to the cell itself.
  const openerRef = useRef<HTMLElement | null>(null)

  const platform = cell && data?.platforms.find((item) => item.id === cell.platformId)
  const row =
    cell && data?.rows.find((item) => item.subjectType === cell.subjectType && item.subjectValue === cell.subjectValue)
  const rule = cell && data ? findCellRule(data.rules, cell) : undefined
  const ruleCell = row && data ? data.cells[row.subjectKey]?.[row && cell ? cell.platformId : ''] : undefined

  function openEditor(key: CellKey, opener: HTMLElement) {
    openerRef.current = opener
    setCell(key)
    setEditorOpen(true)
  }

  return (
    <section aria-labelledby="access-rules-heading" className="flex flex-col gap-6">
      <header className="flex flex-col gap-2">
        <h3 id="access-rules-heading" className="text-xl font-semibold tracking-tight">
          Rules
        </h3>
        <p className="text-sm text-muted-foreground">
          Which role each group of members should have on each platform. Expand a row to set a seat or a single member
          apart; the most specific rule wins, and highlighted cells differ from what they would inherit. Saving changes
          a rule and records it in the audit log; nothing is sent to a platform from here. The Platform access tab then
          shows who needs changing.
        </p>
      </header>

      <Card>
        <CardHeader>
          <CardTitle>Role matrix</CardTitle>
          <CardDescription>{RULE_PRECEDENCE_NOTE}</CardDescription>
          <CardAction>
            <Button
              variant="outline"
              size="sm"
              onClick={() => void mutate()}
              disabled={isValidating}
              aria-busy={isValidating}
            >
              <RefreshCwIcon
                data-icon="inline-start"
                className={isValidating ? 'motion-safe:animate-spin' : undefined}
              />
              Reload
            </Button>
          </CardAction>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          {error && !data && (
            <Alert variant="destructive">
              <AlertDescription>
                {error instanceof Error ? error.message : 'Could not load the access rules.'}
              </AlertDescription>
            </Alert>
          )}
          {isLoading && (
            <div className="flex flex-col gap-2" aria-label="Loading the rules">
              {[0, 1, 2, 3, 4].map((index) => (
                <Skeleton key={index} className="h-10 w-full" />
              ))}
            </div>
          )}
          {data && data.rules.length === 0 && (
            <Empty className="border">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <ScrollTextIcon />
                </EmptyMedia>
                <EmptyTitle>No rules yet</EmptyTitle>
                <EmptyDescription>
                  No platform gives anyone access until a rule does. Select a cell below to add the first one.
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          )}
          {data && <RulesMatrix rulebook={data} onEdit={openEditor} />}
        </CardContent>
      </Card>

      <RuleEditorSheet
        open={editorOpen && Boolean(platform && row)}
        onOpenChange={setEditorOpen}
        platform={platform || undefined}
        row={row || undefined}
        rule={rule}
        cell={ruleCell}
        followers={
          platform ? data?.platforms.filter((item) => item.derivedFrom?.platformId === platform.id) : undefined
        }
        onSaved={() => mutate()}
        onReload={() => mutate()}
        returnFocusTo={openerRef}
      />
    </section>
  )
}
