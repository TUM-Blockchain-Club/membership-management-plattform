'use client'

import { useRef, useState, type RefObject } from 'react'
import useSWR from 'swr'
import { toast } from 'sonner'
import { ArrowLeftIcon, InfoIcon, PencilIcon, RefreshCwIcon, RotateCcwIcon, ShieldIcon, TriangleAlertIcon } from 'lucide-react'
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '@/components/ui/accordion'
import { Alert, AlertAction, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Field, FieldContent, FieldDescription, FieldGroup, FieldLabel, FieldSeparator } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Spinner } from '@/components/ui/spinner'
import { Switch } from '@/components/ui/switch'
import {
  ACTIVE_ONLY_NOTE,
  PLATFORM_MODE_LABELS,
  RULE_METADATA_LIST_KEYS,
  RULE_METADATA_LIST_LABELS,
  NOT_SET_HELP,
  NOT_SET_LABEL,
  NO_ACCESS_LABEL,
  SHARED_ORGANIZATION_NOTES,
  DERIVED_ACCESS_NOTES,
  ACCESS_MANAGEMENT_RULE_NOTE,
  type AccessResourceList,
  type AccessSummary,
  type RuleChange,
  type RuleMetadataListKey,
  type RulePreview,
  type RulePreviewEntry,
  type RuleSaveResult,
  type RulebookCell,
  type RulebookPlatform,
  type RulebookRow,
  type RulebookRule,
} from '@/lib/accessRules'
import { formatCheckTime, loadAccessData, LOAD_ON_REQUEST } from '../loadAccessData'
import { findRole, roleLabel } from './rulebookCells'
import { TagListField, type ListOption } from './TagListField'

const NOT_SET = '__not_set__'
const NO_ACCESS = '__no_access__'
/** Settings the editor manages itself, so they are not listed as other settings. */
const MANAGED_KEYS = new Set(['noAccess', 'replaceLists', 'allowAdvisors'])

type Lists = Partial<Record<RuleMetadataListKey, string[]>>

type Draft = {
  /** NOT_SET, NO_ACCESS or a role id. */
  choice: string
  enabled: boolean
  /** Member rules only: the lists below replace the inherited ones. */
  replaceLists: boolean
  lists: Lists
}

type RequestError = { message: string; stale: boolean }

type EditorProps = {
  platform: RulebookPlatform
  row: RulebookRow
  rule: RulebookRule | undefined
  cell: RulebookCell | undefined
  /** Platforms that follow this one (Pitch follows Google Workspace). */
  followers?: RulebookPlatform[]
  onSaved: () => void
  onReload: () => void
}

const stringList = (value: unknown) =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []

const lower = (value: string) => value.toLowerCase()
const without = (list: readonly string[], remove: readonly string[]) =>
  list.filter((item) => !remove.some((other) => lower(other) === lower(item)))
const union = (...lists: (readonly string[])[]) => {
  const seen = new Map<string, string>()
  for (const item of lists.flat()) if (!seen.has(lower(item))) seen.set(lower(item), item)
  return [...seen.values()]
}

/** The lists this platform's adapter reads, plus any list a stored rule already has. */
const editableLists = (platform: RulebookPlatform, rule: RulebookRule | undefined) =>
  RULE_METADATA_LIST_KEYS.filter((key) => platform.metadataLists.includes(key) || Array.isArray(rule?.metadata[key]))

const formatDate = (value: string) =>
  new Date(value).toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' })

function describeSummary(platform: RulebookPlatform, summary: AccessSummary, nameOf?: (key: string) => string) {
  const value = summary.role ? roleLabel(platform, summary.role) : NO_ACCESS_LABEL
  if (!summary.source) return summary.role ? value : `${NO_ACCESS_LABEL}, as no rule applies`
  const lists = Object.values(summary.lists).flat().map((item) => nameOf?.(item) ?? item)
  return `${value}, from ${summary.source}${lists.length ? ` (${lists.join(', ')})` : ''}`
}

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
  cell,
  followers,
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
            key={`${platform.id}|${row.subjectKey}|${rule?.id ?? 'new'}|${rule?.version ?? 0}`}
            platform={platform}
            row={row}
            rule={rule}
            cell={cell}
            followers={followers}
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

/** Groups or teams read from the platform, for the picker. Never calls the platform unless asked. */
function useResources(platform: RulebookPlatform) {
  const url = platform.resourceLists.length ? `/api/access-resources/${platform.id}` : null
  const { data, error, mutate } = useSWR(url, loadAccessData<AccessResourceList>, LOAD_ON_REQUEST)
  const [reading, setReading] = useState(false)

  async function readFromPlatform() {
    if (!url) return
    setReading(true)
    try {
      const response = await fetch(url, { method: 'POST', cache: 'no-store', signal: AbortSignal.timeout(60_000) })
      const payload = await response.json().catch(() => null)
      if (!response.ok || !payload) throw new Error(payload?.error || `Could not read ${platform.name}.`)
      await mutate(payload as AccessResourceList, { revalidate: false })
      if ((payload as AccessResourceList).error) toast.warning((payload as AccessResourceList).error)
      else toast.success(`Read the ${platform.name} list and who is in each.`)
    } catch (readError) {
      toast.error(readError instanceof Error ? readError.message : `Could not read ${platform.name}.`)
    } finally {
      setReading(false)
    }
  }

  async function renameResource(key: string, name: string | null) {
    if (!url) return
    const response = await fetch(url, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key, name }),
      cache: 'no-store',
      signal: AbortSignal.timeout(30_000),
    })
    const payload = await response.json().catch(() => null)
    if (!response.ok || !payload) throw new Error(payload?.error || 'Could not save the name.')
    await mutate(payload as AccessResourceList, { revalidate: false })
  }

  const options: ListOption[] | undefined =
    data && data.readAt !== null
      ? data.resources
          .map((resource) => ({
            value: resource.key,
            label: resource.name,
            description: resource.memberCount !== null ? `${resource.memberCount} in it` : resource.description,
          }))
          .sort((a, b) => (a.label ?? a.value).localeCompare(b.label ?? b.value))
      : undefined
  return { url, data, error, options, reading, readFromPlatform, renameResource }
}

function RuleEditorForm({ platform, row, rule, cell, followers = [], onSaved, onReload }: EditorProps) {
  const listKeys = editableLists(platform, rule)
  const isMember = row.subjectType === 'member'
  const inheritedLists: Lists = cell?.inherited.role ? cell.inherited.lists : {}
  const resources = useResources(platform)
  const [initial] = useState<Draft>(() => {
    const replaceLists = isMember && rule?.metadata.replaceLists === true
    return {
      choice: rule?.targetRole ?? (rule?.noAccess ? NO_ACCESS : NOT_SET),
      enabled: rule?.enabled ?? true,
      replaceLists,
      lists: Object.fromEntries(listKeys.map((key) => [key, stringList(rule?.metadata[key])])),
    }
  })
  const [draft, setDraft] = useState(initial)
  const [preview, setPreview] = useState<RulePreview | null>(null)
  const [busy, setBusy] = useState<'preview' | 'save' | null>(null)
  const [error, setError] = useState<RequestError | null>(null)
  // Each step replaces the button that was pressed, so focus moves to the new step.
  const reviewRef = useRef<HTMLDivElement>(null)
  const roleRef = useRef<HTMLButtonElement>(null)

  const role = draft.choice === NOT_SET || draft.choice === NO_ACCESS ? null : draft.choice
  const noAccess = draft.choice === NO_ACCESS
  const readOnlyMetadata = Object.entries(rule?.metadata ?? {}).filter(
    ([key]) => !listKeys.includes(key as RuleMetadataListKey) && !MANAGED_KEYS.has(key),
  )
  const selectedRole = findRole(platform, role)
  const unknownRole = role !== null && !selectedRole
  const grantsPrivilegedRole = draft.enabled && selectedRole?.privileged === true
  const dirty = JSON.stringify(draft) !== JSON.stringify(initial)
  const addsLists = listKeys.some((key) => (draft.lists[key]?.length ?? 0) > 0) || draft.replaceLists
  const needsChoice = !rule && draft.choice === NOT_SET && !(isMember && addsLists)
  const title = `${platform.name} · ${row.label}`
  const memberships = isMember ? resources.data?.memberships[row.subjectValue] : undefined
  const resourceNameByKey = new Map(
    (resources.data?.resources ?? []).map((resource) => [resource.key.toLowerCase(), resource.name?.trim() || resource.key]),
  )

  const change: RuleChange = {
    platformId: platform.id,
    subjectType: row.subjectType,
    subjectValue: row.subjectValue,
    targetRole: role,
    noAccess,
    enabled: draft.enabled,
    expectedVersion: rule?.version ?? null,
    metadataPatch: { ...draft.lists, ...(isMember ? { replaceLists: draft.replaceLists } : {}) },
  }

  function edit(next: Partial<Draft>) {
    setDraft((current) => ({ ...current, ...next }))
    setError(null)
  }

  /** Turning replace on copies the inherited entries in, so they can be removed one by one. */
  function setReplaceLists(replaceLists: boolean) {
    const lists: Lists = {}
    for (const key of listKeys) {
      const current = draft.lists[key] ?? []
      const inherited = inheritedLists[key] ?? []
      lists[key] = replaceLists ? union(inherited, current) : without(current, inherited)
    }
    edit({ replaceLists, lists })
  }

  function resetToInherited() {
    edit({ choice: NOT_SET, enabled: false, replaceLists: false, lists: Object.fromEntries(listKeys.map((key) => [key, []])) })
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
          {[row.description, !isMember && `${row.memberCount} ${row.memberCount === 1 ? 'member' : 'members'}`, PLATFORM_MODE_LABELS[platform.mode]]
            .filter(Boolean)
            .join(' · ')}
        </SheetDescription>
        <p className="text-xs text-muted-foreground">
          {rule
            ? `Version ${rule.version}${rule.updatedAt ? `, last changed ${formatDate(rule.updatedAt)}` : ''}.`
            : 'No rule yet.'}
        </p>
      </SheetHeader>

      <div className="flex-1 overflow-y-auto p-4">
        {preview ? (
          <ReviewStep focusRef={reviewRef} platform={platform} followers={followers} preview={preview} privilegedRole={grantsPrivilegedRole ? selectedRole?.label : undefined} />
        ) : (
          <FieldGroup>
            {cell && (
              <Alert className={cell.differs ? 'border-amber-500/60' : undefined}>
                <InfoIcon aria-hidden="true" />
                <AlertTitle>
                  {cell.withoutGrant ? 'Overridden by a personal grant' : cell.differs ? 'Differs from what it inherits' : 'Inherited access'}
                </AlertTitle>
                <AlertDescription>
                  <p>Without this rule: {describeSummary(platform, cell.inherited, (key) => resourceNameByKey.get(key.toLowerCase()) ?? key)}.</p>
                  {(rule?.enabled || (cell.differs && !cell.withoutGrant)) && <p>With it: {describeSummary(platform, cell.effective, (key) => resourceNameByKey.get(key.toLowerCase()) ?? key)}.</p>}
                  {cell.withoutGrant && (
                    <p>By the rules alone: {describeSummary(platform, cell.withoutGrant, (key) => resourceNameByKey.get(key.toLowerCase()) ?? key)}. Personal grants can&apos;t be edited here.</p>
                  )}
                </AlertDescription>
                {isMember && rule && (
                  <AlertAction>
                    <Button size="sm" variant="outline" onClick={resetToInherited}>
                      <RotateCcwIcon data-icon="inline-start" aria-hidden="true" />
                      Reset
                    </Button>
                  </AlertAction>
                )}
              </Alert>
            )}

            <Field>
              <FieldLabel htmlFor="rule-role">Role</FieldLabel>
              <Select value={draft.choice} onValueChange={(choice) => edit({ choice })}>
                <SelectTrigger ref={roleRef} id="rule-role" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    <SelectItem value={NOT_SET}>{NOT_SET_LABEL} (inherit)</SelectItem>
                    <SelectItem value={NO_ACCESS}>{NO_ACCESS_LABEL}</SelectItem>
                    {platform.roles.map((option) => (
                      <SelectItem key={option.id} value={option.id} disabled={option.disabled && option.id !== rule?.targetRole}>
                        {option.label}
                        {option.privileged && !option.disabled && (
                          <Badge className="ml-1">
                            <ShieldIcon data-icon="inline-start" aria-hidden="true" />
                            Admin-level
                          </Badge>
                        )}
                        {option.disabled && <span className="ml-1 text-xs text-muted-foreground">(not available)</span>}
                      </SelectItem>
                    ))}
                    {unknownRole && role && (
                      <SelectItem value={role} disabled>
                        {role} (not a {platform.name} role)
                      </SelectItem>
                    )}
                  </SelectGroup>
                </SelectContent>
              </Select>
              <FieldDescription>
                {!draft.enabled
                  ? 'The rule is disabled, so this row inherits until you enable it.'
                  : noAccess
                    ? isMember
                      ? 'This member gets no access, whatever the other rows give.'
                      : 'Nobody in this row gets access, whatever the rows above give.'
                    : role === null
                      ? isMember && addsLists
                        ? 'Keeps the inherited role and changes only the lists below.'
                        : NOT_SET_HELP
                      : unknownRole
                        ? `The stored role is not in the ${platform.name} list. Choose a role to save.`
                        : `${isMember ? 'This member gets' : 'Members in this row get'} ${roleLabel(platform, role)}${isMember ? '' : ' unless a more specific row sets something else'}.`}
              </FieldDescription>
              {platform.roles.filter((option) => option.disabled && option.note).map((option) => (
                <FieldDescription key={option.id}>{option.label}: {option.note}</FieldDescription>
              ))}
              {(row.subjectType === 'governance_role' || row.subjectType === 'department') && (
                <FieldDescription>{ACTIVE_ONLY_NOTE}</FieldDescription>
              )}
            </Field>

            <Field orientation="horizontal">
              <FieldContent>
                <FieldLabel htmlFor="rule-enabled">Enabled</FieldLabel>
                <FieldDescription>A disabled rule is kept but ignored, so the row inherits.</FieldDescription>
              </FieldContent>
              <Switch id="rule-enabled" checked={draft.enabled} onCheckedChange={(enabled) => edit({ enabled })} />
            </Field>

            {listKeys.length > 0 && !noAccess && <FieldSeparator />}
            {listKeys.length > 0 && !noAccess && resources.url && (
              <ResourceStatus
                platform={platform}
                list={resources.data}
                loading={!resources.data && !resources.error}
                reading={resources.reading}
                onRead={resources.readFromPlatform}
                onRename={resources.renameResource}
              />
            )}
            {isMember && listKeys.length > 0 && !noAccess && (
              <Field orientation="horizontal">
                <FieldContent>
                  <FieldLabel htmlFor="rule-replace">Choose every {RULE_METADATA_LIST_LABELS[listKeys[0]].item} for this member</FieldLabel>
                  <FieldDescription>
                    Off: this member gets the inherited ones plus any you add. On: only the ones listed, so inherited ones can be removed.
                  </FieldDescription>
                </FieldContent>
                <Switch id="rule-replace" checked={draft.replaceLists} onCheckedChange={setReplaceLists} />
              </Field>
            )}
            {!noAccess && listKeys.map((key) => (
              <TagListField
                key={key}
                label={RULE_METADATA_LIST_LABELS[key].label}
                item={RULE_METADATA_LIST_LABELS[key].item}
                description={
                  draft.replaceLists
                    ? undefined
                    : (inheritedLists[key]?.length ?? 0) > 0
                      ? 'Greyed entries are inherited. Entries you add here come on top.'
                      : undefined
                }
                values={draft.lists[key] ?? []}
                inherited={draft.replaceLists ? [] : inheritedLists[key] ?? []}
                options={platform.resourceLists.includes(key) ? resources.options : undefined}
                onChange={(values) => edit({ lists: { ...draft.lists, [key]: values } })}
              />
            ))}
            {memberships && (
              <p className="text-xs text-muted-foreground">
                On {platform.name} when last read: {memberships.length ? memberships.map((key) => resourceNameByKey.get(key.toLowerCase()) ?? key).join(', ') : 'none'}.
              </p>
            )}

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
            {needsChoice && <p className="text-sm text-muted-foreground sm:mr-auto">Choose a role or No access to add a rule.</p>}
            <Button
              onClick={() => void review()}
              disabled={!dirty || needsChoice || unknownRole || busy !== null || error?.stale === true}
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

function ResourceStatus({
  platform,
  list,
  loading,
  reading,
  onRead,
  onRename,
}: {
  platform: RulebookPlatform
  list: AccessResourceList | undefined
  loading: boolean
  reading: boolean
  onRead: () => void
  onRename: (key: string, name: string | null) => Promise<void>
}) {
  const kind = list?.kind ?? 'group'
  const canName = kind === 'collection' && (list?.resources.length ?? 0) > 0
  const [naming, setNaming] = useState(false)
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [savingKey, setSavingKey] = useState<string | null>(null)

  async function saveName(key: string) {
    const raw = drafts[key] ?? ''
    setSavingKey(key)
    try {
      await onRename(key, raw.trim() || null)
      toast.success('Collection name saved.')
    } catch (renameError) {
      toast.error(renameError instanceof Error ? renameError.message : 'Could not save the name.')
    } finally {
      setSavingKey(null)
    }
  }

  return (
    <div className="flex flex-col gap-3 rounded-md border p-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-muted-foreground">
          {loading
            ? `Loading the ${kind}s…`
            : list?.readAt
              ? `${list.resources.length} ${kind}s, read from ${platform.name} ${formatCheckTime(list.readAt)}.`
              : `The ${kind}s haven't been read from ${platform.name} yet, so they are typed by hand.`}
        </p>
        <div className="flex items-center gap-2">
          {canName && (
            <Button
              size="sm"
              variant="ghost"
              type="button"
              onClick={() => {
                if (!naming && list) {
                  setDrafts(Object.fromEntries(list.resources.map((resource) => [resource.key, resource.name ?? ''])))
                }
                setNaming((open) => !open)
              }}
            >
              <PencilIcon data-icon="inline-start" aria-hidden="true" />
              {naming ? 'Hide names' : 'Name collections'}
            </Button>
          )}
          <Button size="sm" variant="outline" onClick={onRead} disabled={reading} aria-busy={reading}>
            {reading ? <Spinner data-icon="inline-start" /> : <RefreshCwIcon data-icon="inline-start" aria-hidden="true" />}
            {list?.readAt ? 'Read again' : `Read from ${platform.name}`}
          </Button>
        </div>
      </div>
      {naming && list && (
        <div className="flex flex-col gap-2 border-t pt-3">
          <p className="text-xs text-muted-foreground">
            {platform.name} encrypts collection names. Label each collection ID here once so it is easy to pick.
          </p>
          <ul className="flex flex-col gap-2">
            {list.resources.map((resource) => {
              const current = resource.name ?? ''
              const draftValue = drafts[resource.key] ?? current
              const changed = draftValue.trim() !== current.trim()
              const isSaving = savingKey === resource.key
              return (
                <li key={resource.key} className="flex flex-col gap-1">
                  <span className="truncate font-mono text-xs text-muted-foreground" title={resource.key}>
                    {resource.key}
                    {resource.memberCount !== null ? ` · ${resource.memberCount} in it` : ''}
                  </span>
                  <div className="flex gap-2">
                    <Input
                      value={draftValue}
                      placeholder="Collection name (e.g. Board, IT, Marketing)"
                      aria-label={`Name for collection ${resource.key}`}
                      onChange={(event) => setDrafts((prev) => ({ ...prev, [resource.key]: event.target.value }))}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter' && changed && !isSaving) {
                          event.preventDefault()
                          void saveName(resource.key)
                        }
                      }}
                    />
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={!changed || isSaving}
                      aria-busy={isSaving}
                      onClick={() => void saveName(resource.key)}
                    >
                      {isSaving && <Spinner data-icon="inline-start" />}
                      Save
                    </Button>
                  </div>
                </li>
              )
            })}
          </ul>
        </div>
      )}
    </div>
  )
}

function ReviewStep({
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
    <div ref={focusRef} role="group" tabIndex={-1} aria-labelledby="rule-review-heading" className="flex flex-col gap-4 outline-none">
      <h4 id="rule-review-heading" className="text-sm font-medium">Review the change</h4>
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
          <AlertDescription>{DERIVED_ACCESS_NOTES[follower.id]?.source ?? `${follower.name} follows ${platform.name}.`}</AlertDescription>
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
