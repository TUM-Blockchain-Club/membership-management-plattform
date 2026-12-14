'use client'

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { CalendarClockIcon, CalendarPlusIcon, GlobeIcon, MailIcon, MailXIcon, PencilIcon } from 'lucide-react'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import type { RecruitingCyclePhase } from '@/lib/recruiting/constants'
import type { RecruitingCycle } from '@/lib/recruiting/types'
import { cn } from '@/lib/utils'
import { CycleDialog } from '../cycles/CycleDialog'
import { formatBerlin } from '../cycles/cycleForm'

const PHASES: Record<RecruitingCyclePhase, { label: string; className: string; hint: string }> = {
  upcoming: { label: 'Upcoming', className: 'border-sky-500/25 bg-sky-500/10 text-sky-700 dark:text-sky-400', hint: 'Not open yet' },
  open: { label: 'Open', className: 'border-emerald-500/25 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400', hint: 'Taking applications' },
  screening: { label: 'Screening', className: 'border-amber-500/25 bg-amber-500/10 text-amber-700 dark:text-amber-400', hint: 'Closed, reviews due' },
  closed: { label: 'Closed', className: 'border-border bg-muted text-muted-foreground', hint: 'Finished' },
}

export function PhaseBadge({ phase }: { phase: RecruitingCyclePhase }) {
  return <Badge variant="outline" className={PHASES[phase].className} title={PHASES[phase].hint}>{PHASES[phase].label}</Badge>
}

function DateItem({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-col gap-0.5 rounded-lg bg-muted/30 px-3 py-2 ring-1 ring-border">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="text-sm tabular-nums">{formatBerlin(value)}</dd>
    </div>
  )
}

type DialogState = { mode: 'create' } | { mode: 'edit'; cycle: RecruitingCycle } | null

export function RecruitingSettingsPage({ cycles }: { cycles: RecruitingCycle[] }) {
  const router = useRouter()
  const [, startTransition] = useTransition()
  const [dialog, setDialog] = useState<DialogState>(null)

  function saved() {
    setDialog(null)
    startTransition(() => router.refresh())
  }

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-1">
        <h2 className="text-xl font-semibold tracking-tight">Semesters</h2>
        <p className="text-sm text-muted-foreground">Create a semester and set when applications open and close. Only the President and Vice President can change these.</p>
      </div>

      <Alert>
        <GlobeIcon />
        <AlertTitle>The website follows these dates</AlertTitle>
        <AlertDescription>
          The Apply buttons, the pop-up and the countdown on tum-blockchain.com switch on and off with these dates within a minute,
          without a deploy. Applications sent after the closing time are refused; add late applicants manually on the Applications page.
          All times are German time (Europe/Berlin).
        </AlertDescription>
      </Alert>

      <Card className="ring-border">
        <CardHeader>
          <CardTitle>All semesters</CardTitle>
          <CardDescription>{cycles.length === 1 ? '1 semester' : `${cycles.length} semesters`}, newest first</CardDescription>
          <CardAction>
            <Button onClick={() => setDialog({ mode: 'create' })}>
              <CalendarPlusIcon data-icon="inline-start" />
              New semester
            </Button>
          </CardAction>
        </CardHeader>
        <CardContent>
          {cycles.length === 0 ? (
            <Empty className="border border-dashed border-border">
              <EmptyHeader>
                <EmptyMedia variant="icon"><CalendarClockIcon /></EmptyMedia>
                <EmptyTitle>No semesters yet</EmptyTitle>
                <EmptyDescription>Create the first semester to open applications on the website.</EmptyDescription>
              </EmptyHeader>
              <EmptyContent>
                <Button onClick={() => setDialog({ mode: 'create' })}><CalendarPlusIcon data-icon="inline-start" />New semester</Button>
              </EmptyContent>
            </Empty>
          ) : (
            <ul className="flex flex-col gap-3">
              {cycles.map((cycle) => (
                <li
                  key={cycle.id}
                  className={cn('flex flex-col gap-3 rounded-xl p-4 ring-1 ring-border', cycle.phase === 'open' ? 'bg-emerald-500/[0.04]' : 'bg-card')}
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="flex min-w-0 flex-col gap-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="font-medium">{cycle.name}</h3>
                        <PhaseBadge phase={cycle.phase} />
                      </div>
                      <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                        <code className="font-mono">{cycle.id}</code>
                        <span className="inline-flex items-center gap-1">
                          {cycle.automation_enabled ? <MailIcon className="size-3.5" /> : <MailXIcon className="size-3.5" />}
                          {cycle.automation_enabled ? 'Automatic emails on' : 'Automatic emails off'}
                        </span>
                      </p>
                    </div>
                    <Button variant="outline" size="sm" onClick={() => setDialog({ mode: 'edit', cycle })} aria-label={`Edit dates of ${cycle.name}`}>
                      <PencilIcon data-icon="inline-start" />
                      Edit dates
                    </Button>
                  </div>
                  <dl className="grid gap-2 sm:grid-cols-3">
                    <DateItem label="Applications open" value={cycle.opens_at} />
                    <DateItem label="Applications close" value={cycle.closes_at} />
                    <DateItem label="Screening deadline" value={cycle.screening_due_at} />
                  </dl>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      {dialog && (
        <CycleDialog
          mode={dialog.mode}
          cycle={dialog.mode === 'edit' ? dialog.cycle : undefined}
          cycles={cycles}
          onClose={() => setDialog(null)}
          onSaved={saved}
        />
      )}
    </div>
  )
}
