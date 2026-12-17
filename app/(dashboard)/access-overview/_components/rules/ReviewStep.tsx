'use client'

import { type RefObject } from 'react'
import { InfoIcon, ShieldIcon, TriangleAlertIcon } from 'lucide-react'
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '@/components/ui/accordion'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import {
  SHARED_ORGANIZATION_NOTES,
  DERIVED_ACCESS_NOTES,
  ACCESS_MANAGEMENT_RULE_NOTE,
  type RulePreview,
  type RulePreviewEntry,
  type RulebookPlatform,
} from '@/lib/accessRules'
import { roleLabel } from './rulebookCells'

export function ReviewStep({
  focusRef,
  platform,
  followers: derivedFollowers,
  preview,
  privilegedRole,
}: {
  focusRef: RefObject<HTMLDivElement | null>
  platform: RulebookPlatform
  followers: RulebookPlatform[]
  preview: RulePreview
  privilegedRole?: string
}) {
  const { counts, entries } = preview
  const losingItems = entries.filter((entry) => entry.removed.length > 0 && entry.kind !== 'lose').length
  const removesAccess = counts.lose > 0 || losingItems > 0
  const stats = [
    { label: 'Gain access', value: counts.gain },
    { label: 'Lose access', value: counts.lose },
    { label: 'Change role', value: counts.role },
    { label: 'Change groups, teams or collections', value: counts.details },
  ]

  return (
    <div
      ref={focusRef}
      role="group"
      tabIndex={-1}
      aria-labelledby="rule-review-heading"
      className="flex flex-col gap-4 outline-none"
    >
      <h4 id="rule-review-heading" className="text-sm font-medium">
        Review the change
      </h4>
      <p className="text-sm text-muted-foreground">
        How saving changes who should have access to {platform.name}. The Platform access tab then shows who needs
        changing on {platform.name} itself.
      </p>
      {platform.ruleSeats && (
        <Alert>
          <ShieldIcon aria-hidden="true" />
          <AlertTitle>Changes who can open this page</AlertTitle>
          <AlertDescription>{ACCESS_MANAGEMENT_RULE_NOTE}</AlertDescription>
        </Alert>
      )}
      {derivedFollowers.map((follower) => (
        <Alert key={follower.id}>
          <InfoIcon aria-hidden="true" />
          <AlertTitle>Also changes {follower.name}</AlertTitle>
          <AlertDescription>
            {DERIVED_ACCESS_NOTES[follower.id]?.source ?? `${follower.name} follows ${platform.name}.`}
          </AlertDescription>
        </Alert>
      ))}
      {SHARED_ORGANIZATION_NOTES[platform.id] && (
        <Alert>
          <InfoIcon aria-hidden="true" />
          <AlertTitle>Also changes Vaultwarden</AlertTitle>
          <AlertDescription>{SHARED_ORGANIZATION_NOTES[platform.id]}</AlertDescription>
        </Alert>
      )}
      {privilegedRole && (
        <Alert>
          <ShieldIcon aria-hidden="true" />
          <AlertTitle>{privilegedRole} is an admin-level role</AlertTitle>
          <AlertDescription>
            Everyone this rule covers can manage {platform.name}, including other people&apos;s access.
          </AlertDescription>
        </Alert>
      )}
      {removesAccess && (
        <Alert variant="destructive">
          <TriangleAlertIcon aria-hidden="true" />
          <AlertTitle>This change removes access</AlertTitle>
          <AlertDescription>
            {[
              counts.lose > 0 &&
                `${counts.lose} ${counts.lose === 1 ? 'member loses' : 'members lose'} access to ${platform.name}.`,
              losingItems > 0 &&
                `${losingItems} ${losingItems === 1 ? 'member loses' : 'members lose'} groups, teams or collections.`,
            ]
              .filter(Boolean)
              .join(' ')}
          </AlertDescription>
        </Alert>
      )}

      <dl className="grid grid-cols-2 gap-2">
        {stats.map((stat) => (
          <div key={stat.label} className="rounded-md border p-3">
            <dt className="text-xs text-muted-foreground">{stat.label}</dt>
            <dd className="text-xl font-semibold tabular-nums">{stat.value}</dd>
          </div>
        ))}
      </dl>

      {entries.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          No member&apos;s access changes. The rule is still saved and versioned.
        </p>
      ) : (
        <Accordion type="single" collapsible>
          <AccordionItem value="members">
            <AccordionTrigger>Affected members ({entries.length})</AccordionTrigger>
            <AccordionContent>
              <ul className="flex flex-col divide-y">
                {entries.map((entry, index) => (
                  <PreviewEntry key={`${entry.name}-${index}`} platform={platform} entry={entry} />
                ))}
              </ul>
            </AccordionContent>
          </AccordionItem>
        </Accordion>
      )}
    </div>
  )
}

function PreviewEntry({ platform, entry }: { platform: RulebookPlatform; entry: RulePreviewEntry }) {
  // A member state, not a rule value: this member really has no access before or after.
  const before = entry.beforeRole === null ? 'No access' : roleLabel(platform, entry.beforeRole)
  const after = entry.afterRole === null ? 'No access' : roleLabel(platform, entry.afterRole)
  return (
    <li className="flex flex-col gap-1 py-2">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium">{entry.name}</span>
        {entry.memberStatus && entry.memberStatus !== 'Active' && <Badge variant="outline">{entry.memberStatus}</Badge>}
        <span className="text-sm text-muted-foreground">
          {entry.kind === 'details' ? `Keeps ${after}` : `${before} → ${after}`}
        </span>
      </div>
      {entry.added.length > 0 && (
        <p className="text-xs break-all text-muted-foreground">
          <span className="font-medium text-foreground">Adds</span> {entry.added.join(', ')}
        </p>
      )}
      {entry.removed.length > 0 && (
        <p className="text-xs break-all text-muted-foreground">
          <span className="font-medium text-destructive">Removes</span> {entry.removed.join(', ')}
        </p>
      )}
    </li>
  )
}
