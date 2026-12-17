import type { LinkAnalyticsSummary,LinkDefinition } from '@/lib/server/linkAnalytics'


export type MetadataFormState = {
  display_label: string
  target_url: string
  deployment_region: string
  deployment_location: string
  deployment_notes: string
  deployed_at: string
}

export type LinkSortMode = 'engagement' | 'alphabetical'
export const getDefaultLinkYear = () => String(new Date().getFullYear()).slice(-2)

export const formatMunichDateTime = (value: string) =>
  new Intl.DateTimeFormat('en-US', {
    timeZone: 'Europe/Berlin',
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(value))

export const toFormState = (link: LinkAnalyticsSummary): MetadataFormState => ({
  display_label: link.definition.display_label ?? '',
  target_url: link.definition.target_url,
  deployment_region: link.definition.deployment_region ?? '',
  deployment_location: link.definition.deployment_location ?? '',
  deployment_notes: link.definition.deployment_notes ?? '',
  deployed_at: link.definition.deployed_at ?? '',
})

export const getLinkDisplayName = (link: LinkAnalyticsSummary) =>
  link.definition.display_label?.trim() || link.definition.label

export const getLinkImageUrl = (link: LinkAnalyticsSummary) =>
  link.definition.image_path
    ? `/api/link-redirects/${link.definition.year}/${link.definition.slug}/image?version=${encodeURIComponent(link.definition.updated_at ?? link.definition.image_path)}`
    : null

export const isTargetMismatch = (link: LinkAnalyticsSummary) =>
  link.definition.redirect_source === 'hardcoded' &&
  Boolean(link.definition.hardcoded_target_url) &&
  link.definition.hardcoded_target_url !== link.definition.target_url

export const emptyWeekdayBuckets = () =>
  ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((label, index) => ({
    key: String(index),
    label,
    count: 0,
  }))

export const emptyHourBuckets = () =>
  Array.from({ length: 24 }, (_, hour) => ({
    key: String(hour),
    label: `${String(hour).padStart(2, '0')}:00`,
    count: 0,
  }))

export const emptyDailyBuckets = (windowDays: number) =>
  Array.from({ length: windowDays }, (_, index) => {
    const date = new Date()
    date.setDate(date.getDate() - (windowDays - index - 1))
    const key = date.toISOString().slice(0, 10)

    return {
      key,
      label: key.slice(5),
      count: 0,
    }
  })

export const createEmptyLinkSummary = (
  definition: LinkDefinition,
  windowDays: number
): LinkAnalyticsSummary => ({
  key: `${definition.year}/${definition.slug}`,
  url: `https://link.tum-blockchain.com/q/${definition.year}/${definition.slug}`,
  definition,
  totalClicks: 0,
  clicksLast7Days: 0,
  averageClicksPerDay: 0,
  bestWeekday: null,
  bestHour: null,
  weekdayBuckets: emptyWeekdayBuckets(),
  hourlyBuckets: emptyHourBuckets(),
  dailyBuckets: emptyDailyBuckets(windowDays),
  countryBuckets: [],
  deviceBuckets: [],
  browserBuckets: [],
  referrerBuckets: [],
})
