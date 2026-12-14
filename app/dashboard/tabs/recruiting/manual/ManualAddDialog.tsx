'use client'

import { useMemo, useState, type FormEvent } from 'react'
import { UserPlusIcon } from 'lucide-react'
import { toast } from 'sonner'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Field, FieldDescription, FieldError, FieldLabel, FieldLegend, FieldSet } from '@/components/ui/field'
import { Spinner } from '@/components/ui/spinner'
import { supabase } from '@/lib/supabase'
import { RECRUITING_LIMITS, RECRUITING_STORAGE_BUCKET } from '@/lib/recruiting/constants'
import type { RecruitingAnswers, RecruitingAnswerValue, RecruitingFormDefinition } from '@/lib/recruiting/formDefinition'
import { isFieldVisible, validateApplicationAnswers } from '@/lib/recruiting/validate'
import { FIELD_ERROR_TEXT, FormFieldControl } from './FormFieldControl'

async function uploadCv(file: File): Promise<string> {
  if (file.type !== RECRUITING_LIMITS.cvMimeType || file.size > RECRUITING_LIMITS.cvMaxBytes) throw new Error(FIELD_ERROR_TEXT.cv)
  const response = await fetch('/api/recruiting/applications/manual/cv-upload-url', { method: 'POST' })
  const payload = await response.json().catch(() => null)
  if (!response.ok || !payload?.ok) throw new Error(payload?.message ?? 'The CV upload could not be prepared.')
  const { error } = await supabase.storage.from(RECRUITING_STORAGE_BUCKET).uploadToSignedUrl(payload.path, payload.token, file, { contentType: 'application/pdf' })
  if (error) throw new Error(`The CV could not be uploaded: ${error.message}`)
  return payload.path as string
}

/** Adds an applicant by hand with the same questions as the website form (CV optional). */
export function ManualAddDialog({ open, onOpenChange, cycleId, cycleName, definition, onAdded }: {
  open: boolean
  onOpenChange: (open: boolean) => void
  cycleId: string
  cycleName: string
  definition: RecruitingFormDefinition
  onAdded: (applicationId: string) => void
}) {
  const [answers, setAnswers] = useState<RecruitingAnswers>({})
  const [file, setFile] = useState<File | null>(null)
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [formError, setFormError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const visibleValues = useMemo(() => answers as Record<string, string | number | boolean | Record<string, number> | null>, [answers])

  function set(key: string, value: RecruitingAnswerValue | undefined) {
    setAnswers((current) => ({ ...current, [key]: value }))
    setErrors((current) => { const next = { ...current }; delete next[key]; return next })
  }

  async function submit(event: FormEvent) {
    event.preventDefault()
    setFormError(null)
    const result = validateApplicationAnswers(definition, answers)
    if (!result.ok) {
      setErrors({ [result.field]: FIELD_ERROR_TEXT[result.reason] })
      document.getElementById(`manual-${result.field}`)?.focus()
      return
    }
    setSaving(true)
    try {
      const cvPath = file ? await uploadCv(file) : null
      const response = await fetch('/api/recruiting/applications/manual', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cycle_id: cycleId, answers: result.values, cv_path: cvPath }),
      })
      const payload = await response.json().catch(() => null)
      if (!response.ok || !payload?.ok) {
        if (payload?.field) setErrors({ [payload.field === 'cv_path' ? 'cv' : payload.field]: payload.message })
        throw new Error(payload?.message ?? 'The applicant could not be added.')
      }
      toast.success(`${result.values.full_name} added (${payload.reference}).`)
      setAnswers({})
      setFile(null)
      onAdded(payload.application_id)
      onOpenChange(false)
    } catch (error) {
      setFormError(error instanceof Error ? error.message : 'The applicant could not be added.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[min(52rem,calc(100dvh-2rem))] max-w-2xl flex-col overflow-hidden" data-testid="manual-add-dialog">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><UserPlusIcon className="size-5 text-primary" />Add applicant manually</DialogTitle>
          <DialogDescription>
            For {cycleName}. Same questions as the website form; the CV is optional. Works after the deadline, records you as the person who added it, and sends no email.
          </DialogDescription>
        </DialogHeader>
        <form id="manual-add-form" onSubmit={submit} className="-mx-4 min-h-0 flex-1 overflow-y-auto px-4" noValidate>
          <div className="flex flex-col gap-6 pb-4">
            {definition.steps.map((step) => (
              <FieldSet key={step.key}>
                <FieldLegend>{step.title}</FieldLegend>
                {definition.fields.filter((field) => field.step === step.key && isFieldVisible(field, visibleValues)).map((field) => (
                  <Field key={field.key} data-invalid={errors[field.key] ? true : undefined}>
                    <FieldLabel htmlFor={`manual-${field.key}`}>
                      {field.label}{field.required && field.type !== 'file' ? <span className="text-destructive" aria-hidden> *</span> : field.type === 'file' ? <span className="font-normal text-muted-foreground"> (optional here)</span> : null}
                    </FieldLabel>
                    {field.help && <FieldDescription>{field.help}</FieldDescription>}
                    <FormFieldControl idPrefix="manual" field={field} value={answers[field.key]} onChange={(value) => set(field.key, value)} onFile={setFile} invalid={Boolean(errors[field.key])} />
                    {errors[field.key] && <FieldError>{errors[field.key]}</FieldError>}
                  </Field>
                ))}
              </FieldSet>
            ))}
          </div>
        </form>
        {formError && <Alert variant="destructive"><AlertDescription>{formError}</AlertDescription></Alert>}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button type="submit" form="manual-add-form" disabled={saving} data-testid="manual-add-submit">
            {saving && <Spinner data-icon="inline-start" />}Add applicant
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
