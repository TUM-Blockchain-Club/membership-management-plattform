'use client'

// Form editor (experiment): edits a copy of a semester's application form with Puck and publishes
// it as a new form version. Board Members only, and only while the semester has no applications;
// the API route and `recruiting_publish_form_version` enforce both again.
import { use, useMemo, useState } from 'react'
import dynamic from 'next/dynamic'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { ArrowLeftIcon, CircleAlertIcon, CircleCheckIcon, EyeIcon, FlaskConicalIcon, PencilRulerIcon, SaveIcon } from 'lucide-react'
import { DashboardContext } from '@/app/dashboard/DashboardContext'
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
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import type { RecruitingFormDefinition } from '@/lib/recruiting/formDefinition'
import { fromEditorData, toEditorData, type EditorData } from '@/lib/recruiting/formEditorAdapter'
import { stableStringify, validateFormDefinition, type RecruitingFormIssue } from '@/lib/recruiting/formSchema'
import { cn } from '@/lib/utils'
import { useUnsavedChangesGuard } from '../../templates/useUnsavedChangesGuard'
import { FormPreview } from './FormPreview'

const FormEditor = dynamic(() => import('./FormEditor'), {
  ssr: false,
  loading: () => <Skeleton className="size-full rounded-lg" />,
})

function IssueList({ issues }: { issues: RecruitingFormIssue[] }) {
  return (
    <ul className="flex max-h-72 flex-col gap-2 overflow-y-auto text-sm" data-testid="form-editor-issues">
      {issues.map((issue, index) => (
        <li key={index} className="flex gap-2">
          <CircleAlertIcon className="mt-0.5 size-4 shrink-0 text-destructive" />
          <span>{issue.message}</span>
        </li>
      ))}
    </ul>
  )
}

export function FormEditorPage({ cycleId, cycleName, definition }: {
  cycleId: string
  cycleName: string
  /** The semester's current form; the editor works on a copy. */
  definition: RecruitingFormDefinition
}) {
  const dashboard = use(DashboardContext)
  const router = useRouter()
  const initialData = useMemo(() => toEditorData(definition), [definition])
  const [data, setData] = useState<EditorData>(initialData)
  const [mode, setMode] = useState<'edit' | 'preview'>('edit')
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const [published, setPublished] = useState(false)
  const [serverIssues, setServerIssues] = useState<RecruitingFormIssue[] | null>(null)

  const candidate = useMemo(() => fromEditorData(data, { version: definition.version }), [data, definition.version])
  const result = useMemo(() => validateFormDefinition(candidate, { base: definition }), [candidate, definition])
  const dirty = useMemo(() => stableStringify(candidate) !== stableStringify(definition), [candidate, definition])
  const issues = result.ok ? serverIssues ?? [] : result.issues
  const { pendingHref, cancelNavigation, confirmNavigation } = useUnsavedChangesGuard(dirty && !published)
  const backHref = `/recruiting/questions?cycle=${encodeURIComponent(cycleId)}`

  if (dashboard?.forceMemberView) {
    return <p className="text-sm text-muted-foreground">Recruiting is hidden in Normal Member View.</p>
  }

  function onChange(next: EditorData) {
    setData(next)
    setServerIssues(null)
  }

  async function save() {
    if (!result.ok) return
    setSaving(true)
    try {
      const response = await fetch(`/api/recruiting/cycles/${encodeURIComponent(cycleId)}/form`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ base_version: definition.version, definition: result.definition }),
      })
      const payload = await response.json().catch(() => null)
      if (!response.ok || !payload?.ok) {
        const message = payload?.message ?? 'The form could not be saved. Please try again.'
        setServerIssues(payload?.issues ?? [{ message }])
        toast.error(message)
        return
      }
      setPublished(true)
      toast.success(`Form version ${payload.version} is now the form for ${cycleName}.`)
      router.push(backHref)
      router.refresh()
    } finally {
      setSaving(false)
      setConfirmOpen(false)
    }
  }

  return (
    <div className="flex flex-col gap-3" data-testid="form-editor-page">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <Button variant="ghost" size="sm" asChild>
            <Link href={backHref}><ArrowLeftIcon data-icon="inline-start" />Questions</Link>
          </Button>
          <p className="text-sm text-muted-foreground">
            Editing a copy of form version {definition.version} for <span className="font-medium text-foreground">{cycleName}</span>.
          </p>
          <Badge variant="outline"><FlaskConicalIcon data-icon="inline-start" />Experiment</Badge>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Tabs value={mode} onValueChange={(value) => setMode(value as 'edit' | 'preview')}>
            <TabsList>
              <TabsTrigger value="edit"><PencilRulerIcon data-icon="inline-start" />Edit</TabsTrigger>
              <TabsTrigger value="preview" data-testid="form-editor-preview-tab"><EyeIcon data-icon="inline-start" />Preview</TabsTrigger>
            </TabsList>
          </Tabs>
          {issues.length > 0 ? (
            <Popover>
              <PopoverTrigger asChild>
                <Button variant="outline" size="sm" data-testid="form-editor-issue-count">
                  <CircleAlertIcon data-icon="inline-start" className="text-destructive" />
                  {issues.length === 1 ? '1 problem' : `${issues.length} problems`}
                </Button>
              </PopoverTrigger>
              <PopoverContent align="end" className="w-96"><IssueList issues={issues} /></PopoverContent>
            </Popover>
          ) : (
            <span className="flex items-center gap-1.5 text-sm text-muted-foreground" data-testid="form-editor-status">
              <CircleCheckIcon className="size-4 text-primary" />{dirty ? 'Ready to save' : 'No changes'}
            </span>
          )}
          <Button size="sm" onClick={() => setConfirmOpen(true)} disabled={!dirty || !result.ok || saving} data-testid="form-editor-save">
            {saving ? <Spinner data-icon="inline-start" /> : <SaveIcon data-icon="inline-start" />}Save as new version
          </Button>
        </div>
      </div>

      <p className="text-xs text-muted-foreground">
        Add questions from the left, drag them between steps, and select one to edit it on the right. Core questions (lock icon)
        can only be reworded. Saving publishes a new form version for this semester; the website shows it within about a minute.
        Questions freeze once the first application arrives.
      </p>

      {/* Puck stays mounted in preview mode: it only reads its data once. */}
      <div className={cn('h-[calc(100dvh-17rem)] min-h-[36rem]', mode !== 'edit' && 'hidden')}>
        <FormEditor initialData={initialData} onChange={onChange} />
      </div>
      {mode === 'preview' && (
        <Card>
          <CardContent className="py-6">
            <FormPreview definition={result.ok ? result.definition : candidate} />
          </CardContent>
        </Card>
      )}

      <AlertDialog open={confirmOpen} onOpenChange={(open) => { if (!saving) setConfirmOpen(open) }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Publish the edited form?</AlertDialogTitle>
            <AlertDialogDescription>
              {cycleName} switches from form version {definition.version} to a new version with your changes. The website shows it
              within about a minute. The old version stays stored, and the form can be changed again until the first application arrives.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={saving}>Keep editing</AlertDialogCancel>
            <AlertDialogAction onClick={(event) => { event.preventDefault(); void save() }} disabled={saving} data-testid="form-editor-confirm">
              {saving && <Spinner data-icon="inline-start" />}Publish
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={pendingHref !== null} onOpenChange={(open) => { if (!open) cancelNavigation() }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Discard unsaved changes?</AlertDialogTitle>
            <AlertDialogDescription>Your changes to the form are not saved yet. If you continue, they are lost.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep editing</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={confirmNavigation}>Discard changes</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
