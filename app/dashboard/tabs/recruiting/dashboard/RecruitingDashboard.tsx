'use client'

// /recruiting/dashboard: what needs attention first, then the numbers that replace the tracker's
// Overview tab. Server-rendered with the same body as GET /api/recruiting/dashboard; SWR refreshes
// it every 60 seconds and on focus, keeping the last good data on screen if a refresh fails.
import Link from 'next/link'
import useSWR from 'swr'
import { CalendarPlusIcon, InboxIcon, RefreshCwIcon } from 'lucide-react'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import { cn } from '@/lib/utils'
import { AttentionPanel } from './AttentionPanel'
import { deadlineTiles, formatDateTime, formatInteger, formatRelative, formatTime, plural } from './format'
import type { RecruitingDashboardMetrics, RecruitingDashboardResponse } from './metrics'
import { StatTile } from './parts'
import { AvailabilityCard, CoverageCard, DepartmentsCard, FunnelCard, OwnersCard } from './Sections'
import { TimelineChart } from './TimelineChart'

export const DASHBOARD_REFRESH_MS = 60_000

export const dashboardKey = (cycleId: string) => `/api/recruiting/dashboard?cycle=${encodeURIComponent(cycleId)}`

async function fetchDashboard(url: string): Promise<RecruitingDashboardResponse> {
  const response = await fetch(url, { cache: 'no-store' })
  const payload = await response.json().catch(() => null)
  if (!response.ok || !payload?.ok) throw new Error(payload?.message ?? 'The dashboard could not be loaded.')
  return payload as RecruitingDashboardResponse
}

export function RecruitingDashboard({ initial, canManageCycles }: { initial: RecruitingDashboardResponse; canManageCycles: boolean }) {
  const cycleId = initial.cycle?.id ?? null
  const { data, error, isValidating, mutate } = useSWR(cycleId ? dashboardKey(cycleId) : null, fetchDashboard, {
    fallbackData: initial,
    revalidateOnMount: false,
    revalidateOnFocus: true,
    refreshInterval: DASHBOARD_REFRESH_MS,
    keepPreviousData: true,
  })
  const body = data ?? initial

  if (!body.cycle) return <NoCycle canManageCycles={canManageCycles} />
  const { cycle, metrics } = body
  if (!metrics) return null

  return (
    <div className="flex min-w-0 flex-col gap-6" data-testid="recruiting-dashboard">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
        <span>
          {cycle.name} · updated {formatTime(metrics.generated_at)}, refreshes every minute
        </span>
        <Button variant="ghost" size="xs" onClick={() => mutate()} disabled={isValidating} className="text-muted-foreground">
          <RefreshCwIcon data-icon="inline-start" className={cn(isValidating && 'motion-safe:animate-spin')} />
          Refresh
        </Button>
      </div>

      {error && (
        <Alert variant="destructive" className="border-border bg-card" data-testid="dashboard-refresh-error">
          <AlertTitle>Couldn&apos;t refresh the dashboard</AlertTitle>
          <AlertDescription>
            Showing numbers from {formatTime(metrics.generated_at)}. {error instanceof Error ? error.message : ''}{' '}
            <button type="button" className="underline underline-offset-4" onClick={() => mutate()}>Try again</button>
          </AlertDescription>
        </Alert>
      )}

      {metrics.totals.applications === 0 ? (
        <>
          <KeyNumbers cycle={cycle} metrics={metrics} datesOnly />
          <Empty className="border border-dashed border-border bg-card/40" data-testid="dashboard-empty">
            <EmptyHeader>
              <EmptyMedia variant="icon"><InboxIcon /></EmptyMedia>
              <EmptyTitle>No applications yet</EmptyTitle>
              <EmptyDescription>
                {cycle.phase === 'upcoming'
                  ? `Applications open ${formatRelative(cycle.opens_at, metrics.generated_at)} (${formatDateTime(cycle.opens_at)}). The dashboard fills in as they arrive.`
                  : 'The dashboard fills in as applications arrive. Anyone with access can add a late applicant manually.'}
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        </>
      ) : (
        <>
          <AttentionPanel groups={metrics.attention} cycleId={cycle.id} />
          <KeyNumbers cycle={cycle} metrics={metrics} />
          <div className="grid min-w-0 grid-cols-1 gap-4 xl:grid-cols-2">
            <FunnelCard funnel={metrics.funnel} cycleId={cycle.id} />
            <TimelineChart days={metrics.timeline.days} closesOn={metrics.timeline.closes_on} total={metrics.totals.applications} />
            <CoverageCard coverage={metrics.coverage} />
            <AvailabilityCard availability={metrics.availability} />
            <DepartmentsCard departments={metrics.departments} cycleId={cycle.id} />
            <OwnersCard owners={metrics.owners} cycleId={cycle.id} />
          </div>
        </>
      )}
    </div>
  )
}

function KeyNumbers({ cycle, metrics, datesOnly = false }: { cycle: NonNullable<RecruitingDashboardResponse['cycle']>; metrics: RecruitingDashboardMetrics; datesOnly?: boolean }) {
  const { totals } = metrics
  const [applicationsTile, screeningTile] = deadlineTiles(cycle, metrics.generated_at)
  const decisions = totals.accepted + totals.rejected
  if (datesOnly) {
    return (
      <section aria-label="Semester dates" className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4" data-testid="key-numbers">
        <StatTile testId="kpi-closes" label={applicationsTile.label} value={applicationsTile.value} detail={applicationsTile.detail} />
        <StatTile testId="kpi-screening" label={screeningTile.label} value={screeningTile.value} detail={screeningTile.detail} />
      </section>
    )
  }
  return (
    <section aria-labelledby="key-numbers-title" className="flex flex-col gap-3">
      <h2 id="key-numbers-title" className="text-lg font-semibold text-foreground">Key numbers</h2>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4" data-testid="key-numbers">
        <StatTile testId="kpi-applications" label="Applications" value={formatInteger(totals.applications)} detail={`${formatInteger(totals.active)} open`} />
        <StatTile testId="kpi-new" label="New in the last 7 days" value={formatInteger(totals.new_last_7_days)} />
        <StatTile
          testId="kpi-latest"
          label="Latest application"
          value={totals.latest_submitted_at ? formatRelative(totals.latest_submitted_at, metrics.generated_at) : '–'}
          detail={totals.latest_submitted_at ? formatDateTime(totals.latest_submitted_at) : 'None yet'}
        />
        <StatTile testId="kpi-closes" label={applicationsTile.label} value={applicationsTile.value} detail={applicationsTile.detail} />
        <StatTile testId="kpi-screening" label={screeningTile.label} value={screeningTile.value} detail={screeningTile.detail} />
        <StatTile
          testId="kpi-decided"
          label="Decided"
          value={<>{formatInteger(totals.decided)}<span className="text-base font-normal text-muted-foreground"> of {formatInteger(totals.applications)}</span></>}
          detail={`${formatInteger(totals.accepted)} accepted · ${formatInteger(totals.rejected)} rejected · ${formatInteger(totals.withdrawn)} withdrawn`}
        />
        <StatTile
          testId="kpi-decision-emails"
          label="Decision emails sent"
          value={formatInteger(totals.decision_emails_sent)}
          detail={totals.decisions_not_emailed ? `${plural(totals.decisions_not_emailed, 'decision')} not emailed yet` : decisions ? 'Every decision emailed' : 'No decisions yet'}
        />
        <StatTile
          testId="kpi-potential"
          label="Marked potential"
          value={formatInteger(totals.potential_marked)}
          detail={`Open applications; ${formatInteger(totals.potential_two_plus)} by 2 or more members`}
        />
      </div>
    </section>
  )
}

function NoCycle({ canManageCycles }: { canManageCycles: boolean }) {
  return (
    <Empty className="border border-dashed border-border bg-card/40" data-testid="dashboard-no-cycle">
      <EmptyHeader>
        <EmptyMedia variant="icon"><CalendarPlusIcon /></EmptyMedia>
        <EmptyTitle>No semester yet</EmptyTitle>
        <EmptyDescription>
          {canManageCycles
            ? 'Create the first recruiting semester with its dates. The dashboard fills in as applications arrive.'
            : 'The President or Vice President creates recruiting semesters. The dashboard fills in once one exists.'}
        </EmptyDescription>
      </EmptyHeader>
      {canManageCycles && (
        <EmptyContent>
          <Button asChild><Link href="/recruiting/settings">Create a semester</Link></Button>
        </EmptyContent>
      )}
    </Empty>
  )
}
