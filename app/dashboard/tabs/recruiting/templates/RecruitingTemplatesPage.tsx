'use client'

import { useCallback, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent } from 'react'
import dynamic from 'next/dynamic'
import { formatDistanceToNow, format } from 'date-fns'
import { toast } from 'sonner'
import { AlertTriangleIcon, CircleAlertIcon, EyeIcon, InfoIcon, PencilLineIcon, RotateCcwIcon, SaveIcon } from 'lucide-react'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card'
import { Field, FieldDescription, FieldError, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { RECRUITING_LIMITS, type RecruitingTemplateKey } from '@/lib/recruiting/constants'
import {
  findMissingRequiredVariables,
  findUnknownVariables,
  RECRUITING_SAMPLE_VARIABLES,
  RECRUITING_TEMPLATE_DEFINITIONS,
  RECRUITING_TEMPLATE_LIST,
  RECRUITING_TEMPLATE_VARIABLE_LABELS,
  type RecruitingTemplateVariable,
} from '@/lib/recruiting/templateDefinitions'
import type { RecruitingApiError, RecruitingEmailTemplateRow } from '@/lib/recruiting/types'
import { cn } from '@/lib/utils'
import { EmailPreview } from './EmailPreview'
import { useUnsavedChangesGuard } from './useUnsavedChangesGuard'

const MarkdownEditor = dynamic(() => import('./MarkdownEditor'), {
  ssr: false,
  loading: () => <Skeleton className="h-[380px] w-full rounded-lg" />,
})

const EDITOR_HEIGHT = 380

type Draft = { subject: string; body_md: string }
type ServerError = { message: string; field?: string }

// The dashboard sets the theme as a class on <html> (next-themes `attribute="class"` or the static
// `dark` class); follow it so the editor matches.
function subscribeToTheme(onChange: () => void) {
  const observer = new MutationObserver(onChange)
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'style'] })
  return () => observer.disconnect()
}
function useColorMode(): 'light' | 'dark' {
  return useSyncExternalStore(
    subscribeToTheme,
    () => (document.documentElement.classList.contains('dark') ? 'dark' : 'light'),
    () => 'dark',
  )
}

function LastEdited({ row, editors, className }: { row: RecruitingEmailTemplateRow; editors: Record<number, string>; className?: string }) {
  if (row.updated_by == null) return <span className={className}>Default text</span>
  const date = new Date(row.updated_at)
  return (
    <span className={className} title={format(date, "d MMM yyyy 'at' HH:mm")} suppressHydrationWarning>
      Edited by {editors[row.updated_by] ?? 'a former member'} {formatDistanceToNow(date, { addSuffix: true })}
    </span>
  )
}

function variablesFor(key: RecruitingTemplateKey): Record<string, string> {
  // Only the variables this email really has, so the preview matches what is sent.
  const values: Record<string, string> = {}
  for (const name of RECRUITING_TEMPLATE_DEFINITIONS[key].availableVariables) values[name] = RECRUITING_SAMPLE_VARIABLES[name]
  return values
}

export function RecruitingTemplatesPage({
  templates,
  editors: initialEditors,
  canEdit,
  viewer,
  initialKey,
}: {
  templates: RecruitingEmailTemplateRow[]
  editors: Record<number, string>
  canEdit: boolean
  viewer: { id: number; name: string }
  initialKey: RecruitingTemplateKey
}) {
  const [saved, setSaved] = useState(() => Object.fromEntries(templates.map((row) => [row.key, row])) as Partial<Record<RecruitingTemplateKey, RecruitingEmailTemplateRow>>)
  const [editors, setEditors] = useState(initialEditors)
  const [activeKey, setActiveKey] = useState<RecruitingTemplateKey>(() => (saved[initialKey] ? initialKey : templates[0]?.key ?? initialKey))
  const [draft, setDraft] = useState<Draft>(() => ({ subject: saved[activeKey]?.subject ?? '', body_md: saved[activeKey]?.body_md ?? '' }))
  const [tab, setTab] = useState<'write' | 'preview'>('write')
  const [saving, setSaving] = useState(false)
  const [serverError, setServerError] = useState<ServerError | null>(null)
  const [pendingKey, setPendingKey] = useState<RecruitingTemplateKey | null>(null)
  const subjectRef = useRef<HTMLInputElement>(null)
  const editorRef = useRef<HTMLDivElement>(null)
  const lastFocus = useRef<'subject' | 'body'>('body')
  const colorMode = useColorMode()

  const definition = RECRUITING_TEMPLATE_DEFINITIONS[activeKey]
  const current = saved[activeKey]
  const dirty = Boolean(current) && (draft.subject !== current!.subject || draft.body_md !== current!.body_md)
  const missing = useMemo(() => findMissingRequiredVariables(activeKey, draft.subject, draft.body_md), [activeKey, draft])
  const unknown = useMemo(() => findUnknownVariables(activeKey, draft.subject, draft.body_md), [activeKey, draft])
  const subjectError = !draft.subject.trim()
    ? 'Enter a subject.'
    : draft.subject.trim().length > RECRUITING_LIMITS.templateSubjectMaxLength
      ? `At most ${RECRUITING_LIMITS.templateSubjectMaxLength} characters.`
      : null
  const bodyError = !draft.body_md.trim() ? 'Write the email text.' : null
  const valid = !subjectError && !bodyError && missing.length === 0
  const canSave = canEdit && dirty && valid && !saving
  const previewVariables = useMemo(() => variablesFor(activeKey), [activeKey])

  const { pendingHref, cancelNavigation, confirmNavigation } = useUnsavedChangesGuard(dirty)

  const switchTo = useCallback((key: RecruitingTemplateKey) => {
    const row = saved[key]
    setActiveKey(key)
    setDraft({ subject: row?.subject ?? '', body_md: row?.body_md ?? '' })
    setServerError(null)
    setPendingKey(null)
    const url = new URL(window.location.href)
    url.searchParams.set('template', key)
    window.history.replaceState(null, '', url)
  }, [saved])

  function requestSwitch(key: RecruitingTemplateKey) {
    if (key === activeKey) return
    if (dirty) setPendingKey(key)
    else switchTo(key)
  }

  function updateDraft(patch: Partial<Draft>) {
    setDraft((previous) => ({ ...previous, ...patch }))
    setServerError(null)
  }

  function insertVariable(name: string) {
    const token = `{{${name}}}`
    const target: HTMLInputElement | HTMLTextAreaElement | null | undefined = lastFocus.current === 'subject'
      ? subjectRef.current
      : editorRef.current?.querySelector('textarea')
    if (!target) return
    target.focus()
    // execCommand keeps the browser's undo history and fires the input event React listens to.
    if (document.execCommand?.('insertText', false, token)) return
    const field = lastFocus.current === 'subject' ? 'subject' : 'body_md'
    const value = draft[field]
    const start = target.selectionStart ?? value.length
    const end = target.selectionEnd ?? start
    updateDraft({ [field]: value.slice(0, start) + token + value.slice(end) })
    requestAnimationFrame(() => target.setSelectionRange(start + token.length, start + token.length))
  }

  async function save() {
    if (!canSave) return
    setSaving(true)
    setServerError(null)
    try {
      const response = await fetch(`/api/recruiting/templates/${activeKey}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ subject: draft.subject, body_md: draft.body_md }),
      })
      const result = await response.json().catch(() => null) as { ok: true; template: RecruitingEmailTemplateRow } | RecruitingApiError | null
      if (!response.ok || !result?.ok) {
        const error = result && !result.ok ? { message: result.message, field: result.field } : { message: 'The template could not be saved. Please try again.' }
        setServerError(error)
        toast.error(error.message)
        return
      }
      setSaved((previous) => ({ ...previous, [result.template.key]: result.template }))
      setDraft({ subject: result.template.subject, body_md: result.template.body_md })
      setEditors((previous) => ({ ...previous, [viewer.id]: viewer.name }))
      toast.success(`${definition.label} saved. The next email uses the new text.`)
    } catch {
      setServerError({ message: 'Network error. Your changes are still here; try again.' })
      toast.error('Network error. Your changes are still here; try again.')
    } finally {
      setSaving(false)
    }
  }

  function onKeyDown(event: KeyboardEvent) {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
      event.preventDefault()
      void save()
    }
  }

  const required = new Set<string>(definition.requiredVariables)

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-1">
        <h2 className="text-xl font-semibold tracking-tight">Email templates</h2>
        <p className="text-sm text-muted-foreground">
          One template per email, used for every semester and every sender. Variables in double braces are filled in when the email is sent.
        </p>
      </div>

      {!canEdit && (
        <Alert>
          <InfoIcon />
          <AlertTitle>Read only</AlertTitle>
          <AlertDescription>Only board members can edit the email templates. You can read them and preview the emails.</AlertDescription>
        </Alert>
      )}

      <div className="grid items-start gap-6 lg:grid-cols-[17rem_minmax(0,1fr)]">
        {/* Template list: a select on small screens, a list from lg up. */}
        <div className="lg:hidden">
          <Select value={activeKey} onValueChange={(value) => requestSwitch(value as RecruitingTemplateKey)}>
            <SelectTrigger className="w-full" aria-label="Choose template"><SelectValue /></SelectTrigger>
            <SelectContent>
              {RECRUITING_TEMPLATE_LIST.map((item) => <SelectItem key={item.key} value={item.key}>{item.label}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        <nav aria-label="Email templates" className="hidden flex-col gap-1 rounded-xl bg-card p-1.5 ring-1 ring-border lg:sticky lg:top-6 lg:flex">
          {RECRUITING_TEMPLATE_LIST.map((item) => {
            const row = saved[item.key]
            const active = item.key === activeKey
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => requestSwitch(item.key)}
                aria-current={active ? 'page' : undefined}
                className={cn(
                  'flex flex-col gap-0.5 rounded-lg px-3 py-2.5 text-left transition-colors duration-100 outline-none focus-visible:ring-3 focus-visible:ring-ring/50',
                  active ? 'bg-muted text-foreground' : 'text-foreground/85 hover:bg-muted/60',
                )}
              >
                <span className="flex items-center gap-2 text-sm font-medium">
                  {item.label}
                  {active && dirty && <span className="size-1.5 rounded-full bg-amber-400" aria-label="Unsaved changes" />}
                </span>
                <span className="line-clamp-2 text-xs text-muted-foreground">{item.sentWhen}</span>
                {row && <LastEdited row={row} editors={editors} className="truncate text-[11px] text-muted-foreground/80" />}
              </button>
            )
          })}
        </nav>

        <Card className="min-w-0 ring-border" onKeyDown={onKeyDown}>
          <CardHeader>
            <CardTitle className="flex flex-wrap items-center gap-2">
              {definition.label}
              {dirty && <Badge variant="outline" className="border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-400">Unsaved changes</Badge>}
            </CardTitle>
            <CardDescription>Sent {definition.sentWhen.charAt(0).toLowerCase()}{definition.sentWhen.slice(1)}</CardDescription>
          </CardHeader>

          <CardContent className="flex flex-col gap-5">
            <Field data-invalid={Boolean(subjectError) || serverError?.field === 'subject' || undefined}>
              <div className="flex items-center justify-between gap-2">
                <FieldLabel htmlFor="template-subject">Subject</FieldLabel>
                <span className="text-xs tabular-nums text-muted-foreground">{draft.subject.length}/{RECRUITING_LIMITS.templateSubjectMaxLength}</span>
              </div>
              <Input
                id="template-subject"
                ref={subjectRef}
                value={draft.subject}
                readOnly={!canEdit}
                maxLength={RECRUITING_LIMITS.templateSubjectMaxLength}
                onFocus={() => { lastFocus.current = 'subject' }}
                onChange={(event) => updateDraft({ subject: event.target.value.replace(/[\r\n]+/g, ' ') })}
                aria-invalid={Boolean(subjectError) || undefined}
              />
              {canEdit && subjectError && <FieldError>{subjectError}</FieldError>}
            </Field>

            <Tabs value={tab} onValueChange={(value) => setTab(value as 'write' | 'preview')} className="gap-3">
              <TabsList>
                <TabsTrigger value="write"><PencilLineIcon />{canEdit ? 'Write' : 'Text'}</TabsTrigger>
                <TabsTrigger value="preview"><EyeIcon />Preview</TabsTrigger>
              </TabsList>

              <TabsContent value="write" className="flex flex-col gap-3">
                <div className="flex flex-col gap-2">
                  <p className="text-xs text-muted-foreground" id="template-variables-help">
                    {canEdit
                      ? 'Variables: click to insert at the cursor (in the subject or the text).'
                      : 'Variables available in this email:'}
                  </p>
                  <div className="flex flex-wrap gap-1.5" role="group" aria-label="Variables">
                    {definition.availableVariables.map((name) => {
                      const label = RECRUITING_TEMPLATE_VARIABLE_LABELS[name as RecruitingTemplateVariable]
                      const chip = (
                        <>
                          <code className="font-mono text-[11px]">{`{{${name}}}`}</code>
                          {required.has(name) && <span className="text-[10px] font-medium text-amber-600 dark:text-amber-400">required</span>}
                        </>
                      )
                      return (
                        <Tooltip key={name}>
                          <TooltipTrigger asChild>
                            {canEdit ? (
                              <Button type="button" variant="outline" size="xs" onMouseDown={(event) => event.preventDefault()} onClick={() => insertVariable(name)} aria-label={`Insert ${name}: ${label}`}>
                                {chip}
                              </Button>
                            ) : (
                              <span tabIndex={0} className="inline-flex h-6 items-center gap-1 rounded-md border border-border px-2">{chip}</span>
                            )}
                          </TooltipTrigger>
                          <TooltipContent>{label}</TooltipContent>
                        </Tooltip>
                      )
                    })}
                  </div>
                </div>

                <div ref={editorRef} onFocusCapture={(event) => { if (event.target instanceof HTMLTextAreaElement) lastFocus.current = 'body' }}>
                  <MarkdownEditor
                    id="template-body"
                    value={draft.body_md}
                    onChange={(body_md) => updateDraft({ body_md })}
                    readOnly={!canEdit}
                    colorMode={colorMode}
                    height={EDITOR_HEIGHT}
                    invalid={Boolean(bodyError) || missing.length > 0}
                    describedBy={canEdit ? 'template-body-help' : undefined}
                    maxLength={RECRUITING_LIMITS.templateBodyMaxLength}
                  />
                </div>
                {canEdit && <FieldDescription id="template-body-help" className="flex flex-wrap justify-between gap-2 text-xs">
                  <span>Markdown: **bold**, *italic*, [link](https://…), - lists. A single line break stays a line break.</span>
                  <span className="tabular-nums">{draft.body_md.length}/{RECRUITING_LIMITS.templateBodyMaxLength}</span>
                </FieldDescription>}
              </TabsContent>

              <TabsContent value="preview">
                <EmailPreview subject={draft.subject} bodyMd={draft.body_md} variables={previewVariables} />
              </TabsContent>
            </Tabs>

            {canEdit && bodyError && <FieldError>{bodyError}</FieldError>}
            {missing.length > 0 && (
              <Alert variant="destructive">
                <CircleAlertIcon />
                <AlertTitle>Required variable missing</AlertTitle>
                <AlertDescription>
                  Add {missing.map((name) => `{{${name}}}`).join(', ')} ({missing.map((name) => RECRUITING_TEMPLATE_VARIABLE_LABELS[name].toLowerCase()).join(', ')}). This email cannot be saved without it.
                </AlertDescription>
              </Alert>
            )}
            {unknown.length > 0 && (
              <Alert className="border-amber-500/30 text-amber-700 dark:text-amber-300">
                <AlertTriangleIcon />
                <AlertTitle>Unknown variable{unknown.length > 1 ? 's' : ''}</AlertTitle>
                <AlertDescription className="text-amber-700/90 dark:text-amber-200/80">
                  {unknown.map((name) => `{{${name}}}`).join(', ')} {unknown.length > 1 ? 'are' : 'is'} not filled in for this email and will be left empty. Check the spelling or use one of the variables above.
                </AlertDescription>
              </Alert>
            )}
            {serverError && (
              <Alert variant="destructive">
                <CircleAlertIcon />
                <AlertDescription>{serverError.message}</AlertDescription>
              </Alert>
            )}
          </CardContent>

          <CardFooter className="flex-col items-stretch gap-3 border-border bg-muted/30 sm:flex-row sm:items-center sm:justify-between">
            {current ? <LastEdited row={current} editors={editors} className="text-xs text-muted-foreground" /> : <span />}
            {canEdit && (
              <div className="flex gap-2 sm:justify-end">
                <Button
                  type="button"
                  variant="ghost"
                  className="flex-1 sm:flex-none"
                  disabled={!dirty || saving}
                  onClick={() => current && updateDraft({ subject: current.subject, body_md: current.body_md })}
                >
                  <RotateCcwIcon data-icon="inline-start" />
                  Discard
                </Button>
                <Button type="button" className="flex-1 sm:flex-none" disabled={!canSave} onClick={() => void save()} title="Save (Ctrl+S)">
                  {saving ? <Spinner data-icon="inline-start" /> : <SaveIcon data-icon="inline-start" />}
                  {saving ? 'Saving…' : 'Save template'}
                </Button>
              </div>
            )}
          </CardFooter>
        </Card>
      </div>

      <AlertDialog open={pendingKey !== null || pendingHref !== null} onOpenChange={(open) => { if (!open) { setPendingKey(null); cancelNavigation() } }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Discard unsaved changes?</AlertDialogTitle>
            <AlertDialogDescription>
              Your changes to the {definition.label.toLowerCase()} template are not saved yet. If you continue, they are lost.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep editing</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                if (pendingKey) switchTo(pendingKey)
                else confirmNavigation()
              }}
            >
              Discard changes
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
