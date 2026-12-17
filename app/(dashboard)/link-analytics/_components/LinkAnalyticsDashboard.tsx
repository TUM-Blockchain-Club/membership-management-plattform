'use client'

import { SearchableSelect } from '@/components/shared/SearchableSelect'

import Link from 'next/link'
import { useEffect, useMemo, useState, useTransition } from 'react'
import {
  ArrowLeftIcon,
  CalendarDaysIcon,
  CopyIcon,
  ExternalLinkIcon,
  Globe2Icon,
  MapPinIcon,
  QrCodeIcon,
  SearchIcon,
  XIcon,
} from 'lucide-react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import type { LinkAnalyticsData, LinkAnalyticsSummary } from '@/lib/server/linkAnalytics'
import { LinkSortMode, getLinkDisplayName, isTargetMismatch } from './linkAnalyticsUtils'
import { QrGenerator } from './QrGenerator'
import { LinkStatusBadge, StatTile, AnalyticsHeader, BarList, HourHeatmap } from './LinkAnalyticsCharts'
import { LinkImageManager } from './LinkImageManager'
import { MetadataEditor } from './MetadataEditor'
import { SoftLinkCreator } from './SoftLinkCreator'

export function LinkAnalyticsOverview({ initialData }: { initialData: LinkAnalyticsData }) {
  const [links, setLinks] = useState(initialData.links)
  const [inputValue, setInputValue] = useState('')
  const [searchQuery, setSearchQuery] = useState('')
  const [typeFilter, setTypeFilter] = useState('')
  const [campaignFilter, setCampaignFilter] = useState('')
  const [sortMode, setSortMode] = useState<LinkSortMode>('engagement')
  const [, startTransition] = useTransition()

  useEffect(() => {
    const id = setTimeout(() => startTransition(() => setSearchQuery(inputValue)), 300)
    return () => clearTimeout(id)
  }, [inputValue])

  const updateTypeFilter = (value: string) => startTransition(() => setTypeFilter(value))
  const updateSortMode = (value: string) => startTransition(() => setSortMode(value as LinkSortMode))

  const uniqueTypes = useMemo(() => [...new Set(links.map((link) => link.definition.origin))].sort(), [links])

  const uniqueCampaigns = useMemo(
    () => [...new Set(links.map((link) => link.definition.campaign).filter(Boolean))].sort(),
    [links],
  )

  const visibleLinks = useMemo(() => {
    const query = searchQuery.trim().toLowerCase()

    return links
      .filter((link) => {
        if (typeFilter && link.definition.origin !== typeFilter) return false
        if (campaignFilter && link.definition.campaign !== campaignFilter) return false
        if (!query) return true

        return [
          link.definition.slug,
          link.definition.label,
          link.definition.display_label,
          link.definition.origin,
          link.definition.campaign,
          link.definition.target_url,
          link.definition.deployment_region,
          link.definition.deployment_location,
        ].some((value) => value?.toLowerCase().includes(query))
      })
      .sort((a, b) => {
        if (sortMode === 'alphabetical') {
          return a.definition.slug.localeCompare(b.definition.slug)
        }

        return b.totalClicks - a.totalClicks || a.definition.slug.localeCompare(b.definition.slug)
      })
  }, [links, searchQuery, sortMode, typeFilter, campaignFilter])

  const hasActiveFilters = !!typeFilter || !!campaignFilter || sortMode !== 'engagement' || searchQuery

  const clearFilters = () => {
    setInputValue('')
    startTransition(() => {
      setSearchQuery('')
      setTypeFilter('')
      setCampaignFilter('')
      setSortMode('engagement')
    })
  }

  return (
    <main className="flex flex-col gap-8">
      <AnalyticsHeader
        title="Link Analytics"
        description={`Aggregated QR performance for the last ${initialData.windowDays} days. Open a link row for detailed patterns and QR generation.`}
        generatedAt={initialData.generatedAt}
      />

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <StatTile label="Tracked Links" value={links.length} />
        <StatTile label="60-Day Clicks" value={initialData.totals.clicks} />
        <StatTile label="Last 7 Days" value={initialData.totals.clicksLast7Days} />
        <StatTile label="Avg / Day" value={initialData.totals.averageClicksPerDay} />
      </div>

      {links.length === 0 ? (
        <Empty className="rounded-2xl border border-white/10 bg-white/[0.03] py-20">
          <EmptyHeader>
            <EmptyMedia>
              <QrCodeIcon className="text-white/35" aria-hidden="true" />
            </EmptyMedia>
            <EmptyTitle className="text-white">No links configured</EmptyTitle>
            <EmptyDescription className="text-white/50">
              Sync link definitions from the redirect project first.
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <SoftLinkCreator
              types={uniqueTypes}
              campaigns={uniqueCampaigns}
              windowDays={initialData.windowDays}
              onCreated={(createdLink) => {
                setLinks((current) => [...current, createdLink])
              }}
            />
          </EmptyContent>
        </Empty>
      ) : (
        <Card className="border-white/10 bg-white/[0.03]">
          <CardHeader>
            <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
              <div>
                <CardTitle className="text-white">Most Active Links</CardTitle>
                <CardDescription>
                  {visibleLinks.length} of {links.length} links. Engagement sort puts the most clicked link at the top.
                </CardDescription>
              </div>
              <SoftLinkCreator
                types={uniqueTypes}
                campaigns={uniqueCampaigns}
                windowDays={initialData.windowDays}
                onCreated={(createdLink) => {
                  setLinks((current) => [...current, createdLink])
                }}
              />
            </div>
          </CardHeader>
          <CardContent className="flex flex-col gap-5">
            <div className="flex flex-wrap gap-2">
              <InputGroup className="h-8 w-56">
                <InputGroupAddon align="inline-start">
                  <SearchIcon />
                </InputGroupAddon>
                <InputGroupInput
                  type="text"
                  placeholder="Search links..."
                  value={inputValue}
                  onChange={(event) => setInputValue(event.target.value)}
                  className="text-sm"
                />
              </InputGroup>

              <SearchableSelect
                label="Type"
                value={typeFilter}
                onChange={updateTypeFilter}
                className="h-8 w-40"
                options={[{ value: '', label: 'All Types' }, ...uniqueTypes.map((value) => ({ value, label: value }))]}
              />
              <SearchableSelect
                label="Campaign"
                value={campaignFilter}
                onChange={setCampaignFilter}
                className="h-8 w-44"
                options={[
                  { value: '', label: 'All Campaigns' },
                  ...uniqueCampaigns.map((value) => ({ value, label: value })),
                ]}
              />

              <Select value={sortMode} onValueChange={updateSortMode}>
                <SelectTrigger size="sm" className="h-8 w-44">
                  <SelectValue placeholder="Sort" />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    <SelectItem value="engagement">Sort by Engagement</SelectItem>
                    <SelectItem value="alphabetical">Sort Alphabetically</SelectItem>
                  </SelectGroup>
                </SelectContent>
              </Select>

              {hasActiveFilters && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={clearFilters}
                  className="h-8 text-muted-foreground hover:text-foreground"
                >
                  <XIcon data-icon="inline-start" />
                  Clear
                </Button>
              )}
            </div>

            {visibleLinks.length === 0 ? (
              <Empty className="border-dashed py-12">
                <EmptyHeader>
                  <EmptyMedia variant="icon">
                    <QrCodeIcon />
                  </EmptyMedia>
                  <EmptyTitle>No links found</EmptyTitle>
                  <EmptyDescription>Try adjusting your search or filters.</EmptyDescription>
                </EmptyHeader>
                <EmptyContent>
                  <Button variant="outline" size="sm" onClick={clearFilters}>
                    Clear filters
                  </Button>
                </EmptyContent>
              </Empty>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow className="border-white/10 hover:bg-transparent">
                    <TableHead className="text-white/60">Link</TableHead>
                    <TableHead className="text-white/60">Status</TableHead>
                    <TableHead className="text-right text-white/60">60 Days</TableHead>
                    <TableHead className="text-right text-white/60">7 Days</TableHead>
                    <TableHead className="text-right text-white/60">Avg / Day</TableHead>
                    <TableHead className="text-right text-white/60">Peak Hour</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {visibleLinks.map((link) => (
                    <TableRow key={link.key} className="border-white/10 hover:bg-white/[0.04]">
                      <TableCell>
                        <Link
                          href={`/link-analytics/${link.definition.year}/${link.definition.slug}`}
                          className="flex min-w-60 flex-col gap-1"
                        >
                          <span className="text-sm font-medium text-white">{getLinkDisplayName(link)}</span>
                          <span className="truncate font-mono text-xs text-white/45">
                            {link.definition.slug} · {link.definition.origin}
                          </span>
                        </Link>
                      </TableCell>
                      <TableCell>
                        <LinkStatusBadge link={link} />
                      </TableCell>
                      <TableCell className="text-right font-mono text-white">{link.totalClicks}</TableCell>
                      <TableCell className="text-right font-mono text-white">{link.clicksLast7Days}</TableCell>
                      <TableCell className="text-right font-mono text-white">{link.averageClicksPerDay}</TableCell>
                      <TableCell className="text-right font-mono text-white">{link.bestHour?.label ?? 'n/a'}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>
      )}
    </main>
  )
}

export function LinkAnalyticsDetail({
  initialData,
  initialLink,
}: {
  initialData: LinkAnalyticsData
  initialLink: LinkAnalyticsSummary
}) {
  const [link, setLink] = useState(initialLink)

  return (
    <main className="flex flex-col gap-8">
      <AnalyticsHeader
        title={getLinkDisplayName(link)}
        description={`Detailed analytics for ${link.url}`}
        generatedAt={initialData.generatedAt}
      />

      <div>
        <Button asChild variant="outline" size="sm">
          <Link href="/link-analytics">
            <ArrowLeftIcon data-icon="inline-start" />
            Back to Table
          </Link>
        </Button>
      </div>

      <Card className="border-white/10 bg-white/[0.03]">
        <CardHeader className="gap-4 lg:flex-row lg:items-start lg:justify-between">
          <div>
            <div className="mb-3 flex flex-wrap gap-2">
              <LinkStatusBadge link={link} />
              <Badge>{link.definition.origin}</Badge>
              <Badge variant="outline">{link.definition.campaign}</Badge>
            </div>
            <CardTitle className="text-2xl text-white">{getLinkDisplayName(link)}</CardTitle>
            <CardDescription className="mt-2 flex flex-wrap items-center gap-2 font-mono">
              <span>{link.url}</span>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-7"
                onClick={() => {
                  void navigator.clipboard.writeText(link.url)
                  toast.success('Link copied.')
                }}
              >
                <CopyIcon data-icon="inline-start" />
                Copy
              </Button>
            </CardDescription>
            <p className="mt-2 font-mono text-xs text-white/45">Slug: {link.definition.slug}</p>
            <p className="mt-2 text-xs text-white/45">
              Destination: <span className="font-mono">{link.definition.target_url}</span>
            </p>
            {isTargetMismatch(link) && (
              <p className="mt-2 text-xs text-destructive">
                Hardcoded destination still points to{' '}
                <span className="font-mono">{link.definition.hardcoded_target_url}</span>. Run `pnpm promote:links` in
                the redirect repo to make the hardcoded path match Supabase.
              </p>
            )}
          </div>
          <Button asChild variant="outline">
            <a href={link.url} target="_blank" rel="noreferrer">
              <ExternalLinkIcon data-icon="inline-start" />
              Open
            </a>
          </Button>
        </CardHeader>
        <CardContent className="flex flex-col gap-5">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <StatTile label="Clicks" value={link.totalClicks} detail="last 60 days" />
            <StatTile label="Last 7 Days" value={link.clicksLast7Days} />
            <StatTile label="Avg / Day" value={link.averageClicksPerDay} />
            <StatTile
              label="Peak Hour"
              value={link.bestHour?.label ?? 'n/a'}
              detail={`${link.bestHour?.count ?? 0} clicks`}
            />
          </div>

          <div className="grid gap-4 md:grid-cols-3">
            <div className="flex items-center gap-3 rounded-xl border border-white/10 bg-white/[0.03] p-4">
              <CalendarDaysIcon className="text-white/45" aria-hidden="true" />
              <div>
                <p className="text-xs uppercase tracking-[0.16em] text-white/35">Best Weekday</p>
                <p className="mt-1 text-sm font-medium text-white">
                  {link.bestWeekday?.label ?? 'n/a'} · {link.bestWeekday?.count ?? 0} clicks
                </p>
              </div>
            </div>
            <div className="flex items-center gap-3 rounded-xl border border-white/10 bg-white/[0.03] p-4">
              <Globe2Icon className="text-white/45" aria-hidden="true" />
              <div>
                <p className="text-xs uppercase tracking-[0.16em] text-white/35">Top Country</p>
                <p className="mt-1 text-sm font-medium text-white">
                  {link.countryBuckets[0]?.label ?? 'unknown'} · {link.countryBuckets[0]?.count ?? 0}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-3 rounded-xl border border-white/10 bg-white/[0.03] p-4">
              <MapPinIcon className="text-white/45" aria-hidden="true" />
              <div>
                <p className="text-xs uppercase tracking-[0.16em] text-white/35">Deployment</p>
                <p className="mt-1 truncate text-sm font-medium text-white">
                  {link.definition.deployment_region || 'not set'}
                </p>
              </div>
            </div>
          </div>
        </CardContent>
      </Card>

      <div className="grid gap-6 lg:grid-cols-[1fr_22rem_25rem]">
        <MetadataEditor key={link.key} link={link} onUpdated={setLink} />
        <LinkImageManager link={link} onUpdated={setLink} />
        <QrGenerator link={link} />
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card className="border-white/10 bg-white/[0.03]">
          <CardHeader>
            <CardTitle className="text-white">Weekday Pattern</CardTitle>
            <CardDescription>Which day of the week performs best.</CardDescription>
          </CardHeader>
          <CardContent>
            <BarList buckets={link.weekdayBuckets} />
          </CardContent>
        </Card>

        <Card className="border-white/10 bg-white/[0.03]">
          <CardHeader>
            <CardTitle className="text-white">Daily Trend</CardTitle>
            <CardDescription>Most active days in the last 60-day window.</CardDescription>
          </CardHeader>
          <CardContent>
            <BarList
              buckets={[...link.dailyBuckets]
                .sort((a, b) => b.count - a.count || b.key.localeCompare(a.key))
                .slice(0, 14)}
              compact
            />
          </CardContent>
        </Card>
      </div>

      <Card className="border-white/10 bg-white/[0.03]">
        <CardHeader>
          <CardTitle className="text-white">Hour-of-Day Heatmap</CardTitle>
          <CardDescription>Munich local time, based on hour-rounded tracking timestamps.</CardDescription>
        </CardHeader>
        <CardContent>
          <HourHeatmap buckets={link.hourlyBuckets} />
        </CardContent>
      </Card>

      <div className="grid gap-6 lg:grid-cols-4">
        <Card className="border-white/10 bg-white/[0.03]">
          <CardHeader>
            <CardTitle className="text-white">Countries</CardTitle>
          </CardHeader>
          <CardContent>
            <BarList buckets={link.countryBuckets} compact />
          </CardContent>
        </Card>
        <Card className="border-white/10 bg-white/[0.03]">
          <CardHeader>
            <CardTitle className="text-white">Devices</CardTitle>
          </CardHeader>
          <CardContent>
            <BarList buckets={link.deviceBuckets} compact />
          </CardContent>
        </Card>
        <Card className="border-white/10 bg-white/[0.03]">
          <CardHeader>
            <CardTitle className="text-white">Browsers</CardTitle>
          </CardHeader>
          <CardContent>
            <BarList buckets={link.browserBuckets} compact />
          </CardContent>
        </Card>
        <Card className="border-white/10 bg-white/[0.03]">
          <CardHeader>
            <CardTitle className="text-white">Referrers</CardTitle>
          </CardHeader>
          <CardContent>
            <BarList buckets={link.referrerBuckets} compact />
          </CardContent>
        </Card>
      </div>
    </main>
  )
}
