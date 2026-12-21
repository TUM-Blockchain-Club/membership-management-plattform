'use client'

// Dashboard sections below "Needs attention": pipeline funnel, review coverage, departments,
// owners and availability. Every chart has its numbers printed next to it (tables or figures), so
// nothing is readable only by hover or colour.
import Link from 'next/link'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { RECRUITING_REQUIRED_REVIEWS } from '@/lib/recruiting/constants'
import { cn } from '@/lib/utils'
import { formatDecimal, formatInteger, formatPercent, plural } from './format'
import {
  attentionGroupHref,
  departmentAcceptedHref,
  departmentHighRatedHref,
  departmentTopChoiceHref,
  ownerHref,
  statusHref,
  type RecruitingDashboardMetrics,
  type YesNoCounts,
} from './metrics'
import { DashboardCard, Legend, MemberAvatar, MeterBar, SegmentedBar, VIZ } from './parts'

const linkClass = 'rounded-sm text-foreground underline-offset-4 transition-colors duration-100 hover:underline'
const EXITS = new Set(['rejected', 'withdrawn'])

// ---------------------------------------------------------------------------------------------
// Funnel
// ---------------------------------------------------------------------------------------------

export function FunnelCard({
  funnel,
  funnelSummary,
  cycleId,
}: {
  funnel: RecruitingDashboardMetrics['funnel']
  funnelSummary?: RecruitingDashboardMetrics['funnel_summary']
  cycleId: string
}) {
  const max = Math.max(1, ...funnel.map((step) => step.count))
  const totalOffers = funnelSummary ? funnelSummary.interviewed_accepted + funnelSummary.direct_offers : 0
  return (
    <DashboardCard
      id="funnel"
      title="Pipeline"
      description="Applications by status now; reached counts everyone who got at least this far. Offer conversion counts interviewed offers only."
    >
      <div className="flex flex-col gap-3">
        <Table className="table-fixed max-sm:[&_td]:px-1.5 max-sm:[&_th]:px-1.5">
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead className="w-24 pl-0 sm:w-28">Status</TableHead>
              <TableHead><span className="sr-only">Bar</span></TableHead>
              <TableHead className="w-12 text-right">Now</TableHead>
              <TableHead className="w-14 text-right sm:w-16" title="Got at least this far">Reached</TableHead>
              <TableHead className="w-12 pr-0 text-right sm:w-16" title="Reached, as a share of the previous step (interviewed offers / interviewees for Accepted)">Conv.</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {funnel.map((step) => {
              const exit = EXITS.has(step.status)
              const isTopRow = step.status === 'needs_review'
              return (
                <TableRow key={step.status} className={cn('hover:bg-transparent', step.status === 'rejected' && 'border-t-2 border-t-border')}>
                  <TableCell className="truncate pl-0">
                    <Link href={statusHref(cycleId, step.status)} className={cn(linkClass, exit && 'text-muted-foreground')}>{step.label}</Link>
                    {isTopRow && <span className="block truncate text-[11px] text-muted-foreground">All applications</span>}
                  </TableCell>
                  <TableCell><MeterBar value={step.count} max={max} color={exit ? VIZ.muted : VIZ.series1} /></TableCell>
                  <TableCell className="text-right tabular-nums">{formatInteger(step.count)}</TableCell>
                  <TableCell
                    className="text-right tabular-nums text-muted-foreground"
                    title={isTopRow ? 'All applications in this cycle' : undefined}
                  >
                    {step.reached === null ? '' : formatInteger(step.reached)}
                  </TableCell>
                  <TableCell className="pr-0 text-right tabular-nums text-muted-foreground">{step.conversion === null ? '' : formatPercent(step.conversion)}</TableCell>
                </TableRow>
              )
            })}
          </TableBody>
        </Table>
        {funnelSummary && (funnelSummary.direct_offers > 0 || funnelSummary.reviewed_inferred > 0) && (
          <div className="flex flex-col gap-1 border-t border-border pt-2 text-xs text-muted-foreground">
            {funnelSummary.direct_offers > 0 && (
              <p data-testid="funnel-direct-offers">
                {funnelSummary.interviewed_reached > 0
                  ? `${formatPercent(funnelSummary.interviewed_accepted / funnelSummary.interviewed_reached)} of interviewees (${formatInteger(funnelSummary.interviewed_accepted)}/${formatInteger(funnelSummary.interviewed_reached)}) · ${plural(funnelSummary.direct_offers, 'direct offer')} · ${plural(totalOffers, 'offer')} total`
                  : `${plural(funnelSummary.direct_offers, 'direct offer')} · no completed interviews yet`}
              </p>
            )}
            {funnelSummary.reviewed_inferred > 0 && (
              <p data-testid="funnel-reviewed-inferred">
                Reviewed reached: {formatInteger(funnelSummary.reviewed_complete)} with {RECRUITING_REQUIRED_REVIEWS}+ reviews · {formatInteger(funnelSummary.reviewed_inferred)} advanced before {RECRUITING_REQUIRED_REVIEWS} reviews
              </p>
            )}
          </div>
        )}
      </div>
    </DashboardCard>
  )
}

// ---------------------------------------------------------------------------------------------
// Review coverage
// ---------------------------------------------------------------------------------------------

export function CoverageCard({ coverage, cycleId }: { coverage: RecruitingDashboardMetrics['coverage']; cycleId?: string }) {
  const [zero, one, enough] = coverage.by_count
  const belowTarget = zero + one
  const fewReviewsHref = cycleId ? attentionGroupHref(cycleId, 'few_reviews') : null
  const reviewQueueHref = cycleId ? `/recruiting/review?cycle=${encodeURIComponent(cycleId)}` : null
  const segments = [
    { key: '0', label: 'No reviews', value: zero, color: VIZ.ramp[0] },
    { key: '1', label: '1 review', value: one, color: VIZ.ramp[1] },
    { key: '2', label: `${RECRUITING_REQUIRED_REVIEWS}+ reviews`, value: enough, color: VIZ.ramp[2], textColor: '#0b0b0b' },
  ]
  const maxLoad = Math.max(1, ...coverage.reviewers.map((row) => row.reviewed + row.skipped))
  return (
    <DashboardCard
      id="coverage"
      title="Review coverage"
      description={coverage.active
        ? `${plural(coverage.active, 'open application')}: ${plural(belowTarget, 'app')} below ${RECRUITING_REQUIRED_REVIEWS}-review target, ${plural(coverage.missing_reviews, 'individual review')} missing.`
        : 'No open applications.'}
      action={reviewQueueHref && coverage.active > 0 ? (
        <Link href={reviewQueueHref} className={cn(linkClass, 'text-xs text-muted-foreground')}>
          My review queue →
        </Link>
      ) : undefined}
    >
      <div className="flex flex-col gap-5">
        {coverage.active > 0 && (
          <dl className="grid grid-cols-3 gap-2 rounded-lg bg-muted/40 px-3 py-2 text-xs">
            <div className="flex flex-col gap-0.5">
              <dt className="text-muted-foreground">Below {RECRUITING_REQUIRED_REVIEWS} reviews</dt>
              <dd className="text-sm font-semibold tabular-nums text-foreground">
                {belowTarget > 0 && fewReviewsHref ? (
                  <Link href={fewReviewsHref} className={linkClass}>{plural(belowTarget, 'open app')}</Link>
                ) : (
                  plural(belowTarget, 'open app')
                )}
              </dd>
            </div>
            <div className="flex flex-col gap-0.5">
              <dt className="text-muted-foreground">Missing reviews</dt>
              <dd className="text-sm font-semibold tabular-nums text-foreground">
                {plural(coverage.missing_reviews, 'review')}
              </dd>
            </div>
            <div className="flex flex-col gap-0.5">
              <dt className="text-muted-foreground">Your queue</dt>
              <dd className="text-sm font-medium text-foreground">
                {reviewQueueHref ? (
                  <Link href={reviewQueueHref} className={linkClass}>Open queue</Link>
                ) : (
                  <span className="text-muted-foreground">Review tab</span>
                )}
              </dd>
            </div>
          </dl>
        )}
        <div className="flex flex-col gap-2">
          <SegmentedBar tall segments={segments} label="Open applications by number of reviews" />
          <ul className="grid grid-cols-3 gap-2 text-xs text-muted-foreground">
            {segments.map((segment) => (
              <li key={segment.key} className="flex items-center gap-1.5">
                <span aria-hidden className="size-2.5 shrink-0 rounded-[3px]" style={{ backgroundColor: segment.color }} />
                <span className="truncate">{segment.label}</span>
                <span className="ml-auto tabular-nums text-foreground">{formatInteger(segment.value)}</span>
              </li>
            ))}
          </ul>
        </div>
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h3 className="text-sm font-medium text-foreground">Reviews per member</h3>
            <Legend items={[{ label: 'Reviewed', color: VIZ.series1 }, { label: 'Skipped', color: VIZ.muted }]} />
          </div>
          {coverage.reviewers.length === 0 ? (
            <p className="text-sm text-muted-foreground">Nobody has reviewed yet.</p>
          ) : (
            <ul className="flex flex-col gap-1.5" data-testid="reviewers">
              {coverage.reviewers.map((row) => (
                <li key={row.member_id} className="grid grid-cols-[minmax(0,10rem)_1fr_auto] items-center gap-3 max-sm:grid-cols-[minmax(0,1fr)_auto]">
                  <span className="flex min-w-0 items-center gap-2">
                    <MemberAvatar name={row.name} pictureUrl={row.picture_url} />
                    <span className="truncate text-sm text-foreground">{row.name}</span>
                  </span>
                  <span className="flex h-2 gap-[2px] max-sm:col-span-2 max-sm:row-start-2" aria-hidden>
                    <span className="rounded-l-[4px] last:rounded-r-[4px]" style={{ width: `${(row.reviewed / maxLoad) * 100}%`, backgroundColor: VIZ.series1, display: row.reviewed ? undefined : 'none' }} />
                    <span className="rounded-r-[4px] first:rounded-l-[4px]" style={{ width: `${(row.skipped / maxLoad) * 100}%`, backgroundColor: VIZ.muted, display: row.skipped ? undefined : 'none' }} />
                  </span>
                  <span className="text-right text-xs tabular-nums text-muted-foreground max-sm:col-start-2 max-sm:row-start-1">
                    <span className="text-sm text-foreground">{formatInteger(row.reviewed)}</span>
                    {row.skipped > 0 && <> · {formatInteger(row.skipped)} skipped</>}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </DashboardCard>
  )
}

// ---------------------------------------------------------------------------------------------
// Departments
// ---------------------------------------------------------------------------------------------

export function DepartmentsCard({ departments, cycleId }: { departments: RecruitingDashboardMetrics['departments']; cycleId: string }) {
  return (
    <DashboardCard id="departments" title="By department" description="Interest from the applicants' 0–5 ratings; accepted by final department.">
      <Table className="max-sm:[&_td]:px-1.5 max-sm:[&_th]:px-1.5">
        <TableHeader>
          <TableRow className="hover:bg-transparent">
            <TableHead className="pl-0">Department</TableHead>
            <TableHead className="sm:min-w-32"><span className="sm:hidden">Avg.</span><span className="max-sm:hidden">Avg. interest</span></TableHead>
            <TableHead className="text-right" title="Applications that rated it 4 or 5"><Short short="4–5" long="Rated 4–5" /></TableHead>
            <TableHead className="text-right" title="Applications whose highest rating includes this department (ties count for each)"><span className="sm:hidden">Top</span><span className="max-sm:hidden">Top choice</span></TableHead>
            <TableHead className="pr-0 text-right"><span className="sm:hidden">Acc.</span><span className="max-sm:hidden">Accepted</span></TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {departments.map((row) => (
            <TableRow key={row.department} className="hover:bg-transparent">
              <TableCell className="pl-0 max-sm:whitespace-normal">
                <Link href={departmentTopChoiceHref(cycleId, row.department)} className={linkClass}>{row.department}</Link>
              </TableCell>
              <TableCell>
                <span className="flex items-center gap-2">
                  <span className="w-7 tabular-nums">{formatDecimal(row.average_interest)}</span>
                  <MeterBar value={row.average_interest ?? 0} max={5} className="max-w-24 max-sm:hidden" />
                </span>
              </TableCell>
              <TableCell className="text-right tabular-nums">
                {row.rated_high > 0 ? (
                  <Link
                    href={departmentHighRatedHref(cycleId, row.department)}
                    className={linkClass}
                    aria-label={`${row.department}: ${formatInteger(row.rated_high)} rated 4–5`}
                  >
                    {formatInteger(row.rated_high)}
                  </Link>
                ) : (
                  <span className="text-muted-foreground">{formatInteger(row.rated_high)}</span>
                )}
              </TableCell>
              <TableCell className="text-right tabular-nums">
                {row.top_choice > 0 ? (
                  <Link
                    href={departmentTopChoiceHref(cycleId, row.department)}
                    className={linkClass}
                    aria-label={`${row.department}: ${formatInteger(row.top_choice)} top choice`}
                  >
                    {formatInteger(row.top_choice)}
                  </Link>
                ) : (
                  <span className="text-muted-foreground">{formatInteger(row.top_choice)}</span>
                )}
              </TableCell>
              <TableCell className="pr-0 text-right tabular-nums">
                {row.accepted > 0 ? (
                  <Link
                    href={departmentAcceptedHref(cycleId, row.department)}
                    className={linkClass}
                    aria-label={`${row.department}: ${formatInteger(row.accepted)} accepted`}
                  >
                    {formatInteger(row.accepted)}
                  </Link>
                ) : (
                  <span className="text-muted-foreground">{formatInteger(row.accepted)}</span>
                )}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </DashboardCard>
  )
}

/** A column header that abbreviates on phones. */
function Short({ short, long }: { short: string; long: string }) {
  return <><span className="sm:hidden" aria-hidden>{short}</span><span className="max-sm:sr-only">{long}</span></>
}

// ---------------------------------------------------------------------------------------------
// Owners
// ---------------------------------------------------------------------------------------------

export function OwnersCard({ owners, cycleId }: { owners: RecruitingDashboardMetrics['owners']; cycleId: string }) {
  return (
    <DashboardCard id="owners" title="By interview owner" description="Whoever sent the invite or acceptance owns the applicant. Counts include everyone who got at least that far; waiting means waiting on us.">
      {owners.length === 0 ? (
        <p className="text-sm text-muted-foreground">Nobody owns an application yet. The first interview invite makes its sender the owner.</p>
      ) : (
        <Table className="max-sm:[&_td]:px-1.5 max-sm:[&_th]:px-1.5">
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead className="pl-0">Owner</TableHead>
              <TableHead className="text-right" title="Invited"><Short short="Inv." long="Invited" /></TableHead>
              <TableHead className="text-right" title="Scheduled"><Short short="Sch." long="Scheduled" /></TableHead>
              <TableHead className="text-right" title="Interviewed"><Short short="Int." long="Interviewed" /></TableHead>
              <TableHead className="text-right" title="Accepted"><Short short="Acc." long="Accepted" /></TableHead>
              <TableHead className="pr-0 text-right" title="Owned applications currently waiting on the board"><Short short="Wait." long="Waiting" /></TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {owners.map((row) => (
              <TableRow key={row.member_id} className="hover:bg-transparent">
                <TableCell className="pl-0">
                  <Link href={ownerHref(cycleId, row.member_id)} className={cn(linkClass, 'flex items-center gap-2')}>
                    <MemberAvatar name={row.name} pictureUrl={row.picture_url} className="max-sm:hidden" />
                    <span className="max-w-40 truncate max-sm:max-w-24">{row.name}</span>
                  </Link>
                </TableCell>
                <TableCell className="text-right tabular-nums">{formatInteger(row.invited)}</TableCell>
                <TableCell className="text-right tabular-nums">{formatInteger(row.scheduled)}</TableCell>
                <TableCell className="text-right tabular-nums">{formatInteger(row.interviewed)}</TableCell>
                <TableCell className="text-right tabular-nums">{formatInteger(row.accepted)}</TableCell>
                <TableCell className="pr-0 text-right tabular-nums">
                  <span className="inline-flex items-center gap-1.5">
                    {row.waiting > 0 && <span aria-hidden className="size-1.5 rounded-full" style={{ backgroundColor: VIZ.warning }} />}
                    {formatInteger(row.waiting)}
                  </span>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </DashboardCard>
  )
}

// ---------------------------------------------------------------------------------------------
// Availability
// ---------------------------------------------------------------------------------------------

const YES_NO_LEGEND = [
  { label: 'Yes', color: VIZ.series1 },
  { label: 'No', color: VIZ.series2 },
  { label: 'Not answered', color: VIZ.muted },
]

function YesNoRow({ label, counts }: { label: string; counts: YesNoCounts }) {
  const total = counts.yes + counts.no + counts.unknown
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-baseline justify-between gap-3 text-sm">
        <span className="text-foreground">{label}</span>
        <span className="text-xs tabular-nums text-muted-foreground">
          {total === 0 ? 'none yet' : (
            <>
              <span className="text-sm text-foreground">{formatInteger(counts.yes)}</span> yes · {formatInteger(counts.no)} no
              {counts.unknown > 0 && <> · {formatInteger(counts.unknown)} not answered</>}
            </>
          )}
        </span>
      </div>
      <SegmentedBar
        label={label}
        segments={[
          { key: 'yes', label: 'Yes', value: counts.yes, color: VIZ.series1 },
          { key: 'no', label: 'No', value: counts.no, color: VIZ.series2 },
          { key: 'unknown', label: 'Not answered', value: counts.unknown, color: VIZ.muted },
        ]}
      />
    </div>
  )
}

export function AvailabilityCard({ availability }: { availability: RecruitingDashboardMetrics['availability'] }) {
  return (
    <DashboardCard id="availability" title="Availability" action={<Legend items={YES_NO_LEGEND} className="justify-end" />}>
      <div className="flex flex-col gap-5">
        <div className="flex flex-col gap-3">
          <h3 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">Onboarding weekend</h3>
          <YesNoRow label="All applicants" counts={availability.onboarding.all} />
          <YesNoRow label="Accepted" counts={availability.onboarding.accepted} />
        </div>
        <div className="flex flex-col gap-3">
          <h3 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">In Munich next semester</h3>
          <YesNoRow label="All applicants" counts={availability.in_munich.all} />
          <YesNoRow label="Accepted" counts={availability.in_munich.accepted} />
        </div>
      </div>
    </DashboardCard>
  )
}
