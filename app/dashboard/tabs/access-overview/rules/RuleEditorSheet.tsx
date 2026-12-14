'use client'

import { useRef, useState, type RefObject } from 'react'
import { toast } from 'sonner'
import { ArrowLeftIcon, InfoIcon, RefreshCwIcon, ShieldIcon, TriangleAlertIcon } from 'lucide-react'
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '@/components/ui/accordion'
import { Alert, AlertAction, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Field, FieldContent, FieldDescription, FieldGroup, FieldLabel, FieldSeparator } from '@/components/ui/field'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Spinner } from '@/components/ui/spinner'
import { Switch } from '@/components/ui/switch'
import {
  PLATFORM_MODE_LABELS,
  RULE_METADATA_LIST_KEYS,
  RULE_METADATA_LIST_LABELS,
  NOT_SET_HELP,
  NOT_SET_LABEL,
  SHARED_ORGANIZATION_NOTES,
  describeCounts,
  subjectAllowsAdvisors,
  type RuleChange,
  type RuleMetadataListKey,
  type RulePreview,
  type RulePreviewEntry,
  type RuleSaveResult,
  type RulebookPlatform,
  type RulebookRow,
  type RulebookRule,
} from '@/lib/accessRules'
import { findRole, roleLabel } from './rulebookCells'
import { TagListField } from './TagListField'

const NOT_SET = '__not_set__'

type Draft = {
  role: string | null
  enabled: boolean
  allowAdvisors: boolean
  lists: Partial<Record<RuleMetadataListKey, string[]>>
}

type RequestError = { message: string; stale: boolean }

type EditorProps = {
  platform: RulebookPlatform
  row: RulebookRow
  rule: RulebookRule | undefined
  onSaved: () => void
  onReload: () => void
}

const stringList = (value: unknown) =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []

/** The lists this platform's adapter reads, plus any list a stored rule already has. */
const editableLists = (platform: RulebookPlatform, rule: RulebookRule | undefined) =>
  RULE_METADATA_LIST_KEYS.filter((key) => platform.metadataLists.includes(key) || Array.isArray(rule?.metadata[key]))

const formatDate = (value: string) =>
  new Date(value).toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' })

async function sendRuleChange<T>(method: 'POST' | 'PUT', change: RuleChange): Promise<{ data: T } | { error: RequestError }> {
  const url = method === 'POST' ? '/api/access-rules/preview' : '/api/access-rules'
  try {
    const response = await fetch(url, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(change),
      cache: 'no-store',
      signal: AbortSignal.timeout(30_000),
    })
    const payload = await response.json().catch(() => null)
    if (response.ok && payload) return { data: payload as T }
    return { error: { message: payload?.error || 'Something went wrong. Try again.', stale: response.status === 409 } }
  } catch {
    return { error: { message: 'Could not reach the server. Check your connection and try again.', stale: false } }
  }
}

export function RuleEditorSheet({
  open,
  onOpenChange,
  platform,
  row,
  rule,
  onSaved,
  onReload,
  returnFocusTo,
}: Partial<Omit<EditorProps, 'onSaved' | 'onReload'>> & Pick<EditorProps, 'onSaved' | 'onReload'> & {
  open: boolean
  onOpenChange: (open: boolean) => void
  returnFocusTo: RefObject<HTMLElement | null>
}) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        className="gap-0 data-[side=right]:w-full data-[side=right]:sm:max-w-lg"
        onCloseAutoFocus={(event) => {
          if (!returnFocusTo.current?.isConnected) return
          event.preventDefault()
          returnFocusTo.current.focus()
        }}
      >
        {platform && row && (
          // A new version (after Reload or a save) starts the editor again from the stored rule.
          <RuleEditorForm
            key={`${platform.id}|${row.subjectType}|${row.subjectValue}|${rule?.id ?? 'new'}|${rule?.version ?? 0}`}
            platform={platform}
            row={row}
            rule={rule}
            onSaved={() => {
              onSaved()
              onOpenChange(false)
            }}
            onReload={onReload}
          />
        )}
      </SheetContent>
    </Sheet>
  )
}

function RuleEditorForm({ platform, row, rule, onSaved, onReload }: EditorProps) {
  const listKeys = editableLists(platform, rule)
  const [initial] = useState<Draft>(() => ({
    role: rule?.targetRole ?? null,
    enabled: rule?.enabled ?? true,
    allowAdvisors: rule?.metadata.allowAdvisors === true,
    lists: Object.fromEntries(listKeys.map((key) => [key, stringList(rule?.metadata[key])])),
  }))
  const [draft, setDraft] = useState(initial)
  const [preview, setPreview] = useState<RulePreview | null>(null)
  const [busy, setBusy] = useState<'preview' | 'save' | null>(null)
  const [error, setError] = useState<RequestError | null>(null)
  // Each step replaces the button that was pressed, so focus moves to the new step.
  const reviewRef = useRef<HTMLDivElement>(null)
  const roleRef = useRef<HTMLButtonElement>(null)

  const advisorsApplicable = subjectAllowsAdvisors(row.subjectType)
  const readOnlyMetadata = Object.entries(rule?.metadata ?? {}).filter(
    ([key]) => !listKeys.includes(key as RuleMetadataListKey) && !(advisorsApplicable && key === 'allowAdvisors'),
  )
  const unknownRole = draft.role !== null && !findRole(platform, draft.role)
  const selectedRole = findRole(platform, draft.role)
  const grantsPrivilegedRole = draft.enabled && selectedRole?.privileged === true
  const dirty = JSON.stringify(draft) !== JSON.stringify(initial)
  const needsRole = !rule && draft.role === null
  const title = `${platform.name} · ${row.label}`

  const change: RuleChange = {
    platformId: platform.id,
    subjectType: row.subjectType,
    subjectValue: row.subjectValue,
    targetRole: draft.role,
    enabled: draft.enabled,
    expectedVersion: rule?.version ?? null,
    metadataPatch: { ...draft.lists, ...(advisorsApplicable ? { allowAdvisors: draft.allowAdvisors } : {}) },
  }

  function edit(next: Partial<Draft>) {
    setDraft((current) => ({ ...current, ...next }))
    setError(null)
  }

  async function review() {
    setBusy('preview')
    setError(null)
    const result = await sendRuleChange<RulePreview>('POST', change)
    setBusy(null)
    if ('error' in result) return setError(result.error)
    setPreview(result.data)
    requestAnimationFrame(() => reviewRef.current?.focus())
  }

  function backToEdit() {
    setPreview(null)
    requestAnimationFrame(() => roleRef.current?.focus())
  }

  async function save() {
    setBusy('save')
    setError(null)
    const result = await sendRuleChange<RuleSaveResult>('PUT', change)
    setBusy(null)
    if ('error' in result) return setError(result.error)
    toast.success(`${title}: rule saved.`)
    if (result.data.concurrentChange) {
      toast.warning('Someone else saved this rule at the same moment. Check the matrix for the result.')
    }
    onSaved()
  }

  return (
    <>
      <SheetHeader className="border-b pr-12">
        <SheetTitle>{title}</SheetTitle>
        <SheetDescription>
          {describeCounts(row)} · {PLATFORM_MODE_LABELS[platform.mode]}
        </SheetDescription>
        <p className="text-xs text-muted-foreground">
          {rule
            ? `Version ${rule.version}${rule.updatedAt ? `, last changed ${formatDate(rule.updatedAt)}` : ''}.`
            : 'No rule yet.'}
        </p>
      </SheetHeader>

      <div className="flex-1 overflow-y-auto p-4">
        {preview ? (
          <ReviewStep focusRef={reviewRef} platform={platform} preview={preview} privilegedRole={grantsPrivilegedRole ? selectedRole?.label : undefined} />
        ) : (
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="rule-role">Role</FieldLabel>
              <Select value={draft.role ?? NOT_SET} onValueChange={(value) => edit({ role: value === NOT_SET ? null : value })}>
                <SelectTrigger ref={roleRef} id="rule-role" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    <SelectItem value={NOT_SET}>{NOT_SET_LABEL}</SelectItem>
                    {platform.roles.map((role) => (
                      <SelectItem key={role.id} value={role.id}>
                        {role.label}
                        {role.privileged && (
                          <Badge className="ml-1">
                            <ShieldIcon data-icon="inline-start" aria-hidden="true" />
                            Admin-level
                          </Badge>
                        )}
                      </SelectItem>
                    ))}
                    {unknownRole && draft.role && (
                      <SelectItem value={draft.role} disabled>
                        {draft.role} (not a {platform.name} role)
                      </SelectItem>
                    )}
                  </SelectGroup>
                </SelectContent>
              </Select>
              <FieldDescription>
                {!draft.enabled
                  ? 'The rule is disabled, so this row gives no role until you enable it.'
                  : draft.role === null
                  ? NOT_SET_HELP
                  : unknownRole
                    ? `The stored role is not in the ${platform.name} list. Choose a role to save.`
                    : `Members in this row get ${roleLabel(platform, draft.role)} unless a higher rule applies.`}
              </FieldDescription>
            </Field>

            <Field orientation="horizontal">
              <FieldContent>
                <FieldLabel htmlFor="rule-enabled">Enabled</FieldLabel>
                <FieldDescription>A disabled rule is kept but ignored.</FieldDescription>
              </FieldContent>
              <Switch id="rule-enabled" checked={draft.enabled} onCheckedChange={(enabled) => edit({ enabled })} />
            </Field>

            {advisorsApplicable && (
              <Field orientation="horizontal">
                <FieldContent>
                  <FieldLabel htmlFor="rule-advisors">Include advisors</FieldLabel>
                  <FieldDescription>Advisors in this row get the same role. Other non-active members never do.</FieldDescription>
                </FieldContent>
                <Switch id="rule-advisors" checked={draft.allowAdvisors} onCheckedChange={(allowAdvisors) => edit({ allowAdvisors })} />
              </Field>
            )}

            {listKeys.length > 0 && <FieldSeparator />}
            {listKeys.map((key) => (
              <TagListField
                key={key}
                label={RULE_METADATA_LIST_LABELS[key].label}
                item={RULE_METADATA_LIST_LABELS[key].item}
                values={draft.lists[key] ?? []}
                onChange={(values) => edit({ lists: { ...draft.lists, [key]: values } })}
              />
            ))}

            {readOnlyMetadata.length > 0 && (
              <>
                <FieldSeparator />
                <section aria-labelledby="rule-other-settings" className="flex flex-col gap-2">
                  <h4 id="rule-other-settings" className="text-sm font-medium">Other settings</h4>
                  <p className="text-sm text-muted-foreground">Kept as they are when you save. They can only be changed in the database.</p>
                  <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 rounded-md bg-muted p-3 font-mono text-xs">
                    {readOnlyMetadata.map(([key, value]) => (
                      <div key={key} className="contents">
                        <dt className="text-muted-foreground">{key}</dt>
                        <dd className="break-all">{JSON.stringify(value)}</dd>
                      </div>
                    ))}
                  </dl>
                </section>
              </>
            )}
          </FieldGroup>
        )}
      </div>

      <SheetFooter className="border-t">
        {error && (
          <Alert variant="destructive">
            <TriangleAlertIcon aria-hidden="true" />
            <AlertDescription>{error.message}</AlertDescription>
            {error.stale && (
              <AlertAction>
                <Button size="sm" variant="outline" onClick={onReload}>
                  <RefreshCwIcon data-icon="inline-start" aria-hidden="true" />
                  Reload
                </Button>
              </AlertAction>
            )}
          </Alert>
        )}
        {preview ? (
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button variant="outline" onClick={backToEdit} disabled={busy !== null}>
              <ArrowLeftIcon data-icon="inline-start" aria-hidden="true" />
              Back
            </Button>
            <Button onClick={() => void save()} disabled={busy !== null || error?.stale === true} aria-busy={busy === 'save'}>
              {busy === 'save' && <Spinner data-icon="inline-start" />}
              Confirm and save
            </Button>
          </div>
        ) : (
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-end">
            {needsRole && <p className="text-sm text-muted-foreground sm:mr-auto">Choose a role to add a rule.</p>}
            <Button
              onClick={() => void review()}
              disabled={!dirty || needsRole || unknownRole || busy !== null || error?.stale === true}
              aria-busy={busy === 'preview'}
            >
              {busy === 'preview' && <Spinner data-icon="inline-start" />}
              Review change
            </Button>
          </div>
        )}
      </SheetFooter>
    </>
  )
}

function ReviewStep({
  focusRef,
  platform,
  preview,
  privilegedRole,
}: {
  focusRef: RefObject<HTMLDivElement | null>
  platform: RulebookPlatform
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
    { label: 'Change groups or teams', value: counts.details },
  ]

  return (
    <div ref={focusRef} role="group" tabIndex={-1} aria-labelledby="rule-review-heading" className="flex flex-col gap-4 outline-none">
      <h4 id="rule-review-heading" className="text-sm font-medium">Review the change</h4>
      <p className="text-sm text-muted-foreground">
        How saving changes who should have access to {platform.name}. The Platform access tab then shows who needs
        changing on {platform.name} itself.
      </p>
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
          <AlertDescription>Everyone this rule covers can manage {platform.name}, including other people&apos;s access.</AlertDescription>
        </Alert>
      )}
      {removesAccess && (
        <Alert variant="destructive">
          <TriangleAlertIcon aria-hidden="true" />
          <AlertTitle>This change removes access</AlertTitle>
          <AlertDescription>
            {[
              counts.lose > 0 && `${counts.lose} ${counts.lose === 1 ? 'member loses' : 'members lose'} access to ${platform.name}.`,
              losingItems > 0 && `${losingItems} ${losingItems === 1 ? 'member loses' : 'members lose'} groups, teams or collections.`,
            ].filter(Boolean).join(' ')}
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
        <p className="text-sm text-muted-foreground">No member&apos;s access changes. The rule is still saved and versioned.</p>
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
        <p className="text-xs break-all text-muted-foreground"><span className="font-medium text-foreground">Adds</span> {entry.added.join(', ')}</p>
      )}
      {entry.removed.length > 0 && (
        <p className="text-xs break-all text-muted-foreground"><span className="font-medium text-destructive">Removes</span> {entry.removed.join(', ')}</p>
      )}
    </li>
  )
}
