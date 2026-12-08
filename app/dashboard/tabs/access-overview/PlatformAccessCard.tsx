'use client'

import useSWR from 'swr'
import { RefreshCwIcon } from 'lucide-react'
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '@/components/ui/accordion'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import type { AccessOverviewEntry, AccessOverviewResult, AccessOverviewSummary, CheckedPlatformId } from '@/lib/accessOverview'

const SECTIONS = [
  { key: 'missing', label: 'Missing access' },
  { key: 'remove', label: 'Should lose access' },
  { key: 'wrongRole', label: 'Wrong role' },
  { key: 'unmatched', label: "Can't be matched" },
  { key: 'protectedAccounts', label: 'Protected accounts' },
] as const

const formatRole = (role: string) => {
  const text = role.replaceAll('_', ' ').toLowerCase()
  return text.charAt(0).toUpperCase() + text.slice(1)
}

async function loadPlatform(url: string): Promise<AccessOverviewResult> {
  // Slightly longer than the server's own limit, so a lost connection also ends.
  const response = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(60_000) })
  const payload = await response.json().catch(() => null)
  if (!response.ok || !payload) throw new Error(payload?.error || 'Could not load platform access.')
  return payload
}

function describeRole(entry: AccessOverviewEntry) {
  if (entry.missingField) return `${entry.missingField} missing`
  if (entry.currentRole && entry.expectedRole) return `${formatRole(entry.currentRole)} → ${formatRole(entry.expectedRole)}`
  const role = entry.expectedRole ?? entry.currentRole
  return role ? formatRole(role) : null
}

function EntryRow({ entry }: { entry: AccessOverviewEntry }) {
  const details = [entry.name ? entry.account : null, entry.group].filter(Boolean).join(' · ')
  return (
    <li className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2">
      <div className="flex min-w-0 flex-col">
        <span className="flex flex-wrap items-center gap-2 font-medium break-all">
          {entry.name ?? entry.account ?? 'Unknown member'}
          {entry.memberStatus && entry.memberStatus !== 'Active' && <Badge variant="outline">{entry.memberStatus}</Badge>}
        </span>
        {details && <span className="text-xs break-all text-muted-foreground">{details}</span>}
      </div>
      <span className="text-xs text-muted-foreground">{describeRole(entry)}</span>
    </li>
  )
}

function Summary({ data }: { data: AccessOverviewSummary }) {
  const sections = SECTIONS.filter((section) => data[section.key].length > 0)
  return (
    <>
      {data.missing.length + data.remove.length + data.wrongRole.length + data.unmatched.length === 0 && (
        <p className="text-sm text-muted-foreground">Everyone has the access they should have.</p>
      )}
      <Accordion type="multiple">
        {sections.map((section) => (
          <AccordionItem key={section.key} value={section.key} className="border-border">
            <AccordionTrigger>
              <span className="flex items-center gap-2">
                {section.label}
                <Badge variant="secondary">{data[section.key].length}</Badge>
              </span>
            </AccordionTrigger>
            {/* Open lists can change length on refresh, so they must not keep their first height. */}
            <AccordionContent className="h-auto">
              <ul className="flex flex-col divide-y divide-border">
                {data[section.key].map((entry, index) => <EntryRow key={index} entry={entry} />)}
              </ul>
            </AccordionContent>
          </AccordionItem>
        ))}
      </Accordion>
    </>
  )
}

export function PlatformAccessCard({ id, name }: { id: CheckedPlatformId; name: string }) {
  const { data, error, isValidating, mutate } = useSWR(`/api/access-overview/${id}`, loadPlatform, {
    // Every load queries the platform itself, so only reload when asked.
    revalidateOnFocus: false,
    revalidateOnReconnect: false,
    shouldRetryOnError: false,
  })
  const failure = error
    ? error.name === 'TimeoutError' ? `${name} took too long to answer.` : error.message
    : data?.status === 'failed'
      ? data.reason === 'timeout' ? `${name} took too long to answer.` : `${name} could not be checked.`
      : null

  return (
    <Card aria-busy={isValidating}>
      <CardHeader>
        <CardTitle>{name}</CardTitle>
        <CardDescription>
          {isValidating
            ? 'Checking…'
            : failure
              ? 'Check failed'
              : data?.status === 'checked'
                ? `${data.correct} correct · checked at ${new Date(data.checkedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
                : 'No credentials are stored for this platform.'}
        </CardDescription>
        <CardAction>
          {data?.status === 'not_connected' && !failure
            ? <Badge variant="outline">Not connected</Badge>
            : (
              <Button variant="outline" size="sm" disabled={isValidating} onClick={() => void mutate()} aria-label={`Check ${name} again`}>
                <RefreshCwIcon className={isValidating ? 'animate-spin' : undefined} />
                {failure ? 'Try again' : 'Refresh'}
              </Button>
            )}
        </CardAction>
      </CardHeader>
      {(failure || data?.status === 'checked' || isValidating) && (
        <CardContent className="flex flex-col gap-3">
          {failure && !isValidating
            ? <Alert variant="destructive"><AlertDescription>{failure}</AlertDescription></Alert>
            : data?.status === 'checked'
              ? <Summary data={data} />
              : <Skeleton className="h-24 w-full" />}
        </CardContent>
      )}
    </Card>
  )
}
