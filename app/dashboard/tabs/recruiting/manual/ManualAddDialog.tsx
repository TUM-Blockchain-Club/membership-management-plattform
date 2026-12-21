'use client'

import { useMemo, useState, type FormEvent } from 'react'
import { AlertCircleIcon, ExternalLinkIcon, UserPlusIcon } from 'lucide-react'
import { toast } from 'sonner'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Field, FieldDescription, FieldError, FieldLabel, FieldLegend, FieldSet } from '@/components/ui/field'
import { Spinner } from '@/components/ui/spinner'
import { supabase } from '@/lib/supabase'
import { RECRUITING_LIMITS, RECRUITING_STORAGE_BUCKET } from '@/lib/recruiting/constants'
import type { RecruitingAnswers, RecruitingAnswerValue, RecruitingFormDefinition } from '@/lib/recruiting/formDefinition'
import { isFieldVisible, validateAllApplicationAnswers } from '@/lib/recruiting/validate'
import { ChoiceButtons, FIELD_ERROR_TEXT, FormFieldControl, getFieldErrorText } from './FormFieldControl'

async function uploadCv(file: File): Promise<string> {
  if (file.type !== RECRUITING_LIMITS.cvMimeType || file.size > RECRUITING_LIMITS.cvMaxBytes) throw new Error(FIELD_ERROR_TEXT.cv)
  const response = await fetch('/api/recruiting/applications/manual/cv-upload-url', { method: 'POST' })
  const payload = await response.json().catch(() => null)
  if (!response.ok || !payload?.ok) throw new Error(payload?.message ?? 'The CV upload could not be prepared.')
  const { error } = await supabase.storage.from(RECRUITING_STORAGE_BUCKET).uploadToSignedUrl(payload.path, payload.token, file, { contentType: 'application/pdf' })
  if (error) throw new Error(`The CV could not be uploaded: ${error.message}`)
  return payload.path as string
}

function focusManualField(fieldKey: string) {
  const element = document.getElementById(`manual-${fieldKey}`)
  if (!element) return
  element.scrollIntoView({ behavior: 'smooth', block: 'center' })
  element.focus()
}

function cleanDuplicateMessage(raw: string | undefined): string {
  const fallback = 'An application with this email address already exists for this semester.'
  if (!raw) return fallback
  const stripped = raw.replace(/\s*\(email\)\s*$/i, '').trim()
  return stripped || fallback
}

/** Adds an applicant by hand with the same questions as the website form (CV optional). */
export function ManualAddDialog({ open, onOpenChange, cycleId, cycleName, definition, onAdded, onOpenExisting }: {
  open: boolean
  onOpenChange: (open: boolean) => void
  cycleId: string
  cycleName: string
  definition: RecruitingFormDefinition
  onAdded: (applicationId: string) => void
  onOpenExisting?: (applicationId: string) => void
}) {
  const [answers, setAnswers] = useState<RecruitingAnswers>({})
  const [file, setFile] = useState<File | null>(null)
  const [isTest, setIsTest] = useState(false)
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [formError, setFormError] = useState<string | null>(null)
  const [duplicateAppId, setDuplicateAppId] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const visibleValues = useMemo(() => answers as Record<string, string | number | boolean | Record<string, number> | null>, [answers])
  const fieldLabels = useMemo(
    () => Object.fromEntries(definition.fields.map((field) => [field.key, field.label])),
    [definition.fields],
  )
  const errorEntries = useMemo(() => Object.entries(errors), [errors])

  function set(key: string, value: RecruitingAnswerValue | undefined) {
    setAnswers((current) => ({ ...current, [key]: value }))
    setErrors((current) => {
      if (!(key in current)) return current
      const next = { ...current }
      delete next[key]
      return next
    })
    if (key === 'email') setDuplicateAppId(null)
  }

  async function submit(event: FormEvent) {
    event.preventDefault()
    setFormError(null)
    setDuplicateAppId(null)
    const result = validateAllApplicationAnswers(definition, answers)
    if (!result.ok) {
      const nextErrors: Record<string, string> = {}
      for (const issue of result.errors) {
        nextErrors[issue.field] = getFieldErrorText(issue.field, issue.reason)
      }
      setErrors(nextErrors)
      setFormError(`Please fix ${result.errors.length === 1 ? 'the highlighted field' : `${result.errors.length} highlighted fields`} below.`)
      requestAnimationFrame(() => focusManualField(result.field))
      return
    }
    setSaving(true)
    try {
      const cvPath = file ? await uploadCv(file) : null
      const response = await fetch('/api/recruiting/applications/manual', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          cycle_id: cycleId,
          answers: result.values,
          cv_path: cvPath,
          ...(isTest ? { is_test: true } : {}),
        }),
      })
      const payload = await response.json().catch(() => null)
      if (!response.ok || !payload?.ok) {
        if (response.status === 409 || payload?.error === 'duplicate_email') {
          const message = cleanDuplicateMessage(payload?.message)
          setErrors({ email: message })
          setFormError(message)
          setDuplicateAppId(typeof payload?.existing_application_id === 'string' ? payload.existing_application_id : null)
          requestAnimationFrame(() => focusManualField('email'))
          return
        }
        if (payload?.field) {
          const fieldKey = payload.field === 'cv_path' ? 'cv' : payload.field
          setErrors({ [fieldKey]: payload.message })
          requestAnimationFrame(() => focusManualField(fieldKey))
        }
        throw new Error(payload?.message ?? 'The applicant could not be added.')
      }
      toast.success(`${result.values.full_name} added (${payload.reference}).`)
      setAnswers({})
      setFile(null)
      setIsTest(false)
      setErrors({})
      setFormError(null)
      setDuplicateAppId(null)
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
        <DialogHeader className="shrink-0">
          <DialogTitle className="flex items-center gap-2"><UserPlusIcon className="size-5 text-primary" />Add applicant manually</DialogTitle>
          <DialogDescription>
            For {cycleName}. Same questions as the website form; the CV is optional. Works after the deadline, records you as the person who added it, and sends no email.
          </DialogDescription>
        </DialogHeader>
        <form id="manual-add-form" onSubmit={submit} className="-mx-4 min-h-0 flex-1 overflow-y-auto px-4" noValidate>
          <div className="flex flex-col gap-6 pb-4">
            {errorEntries.length > 0 && (
              <Alert variant="destructive" role="alert" data-testid="manual-error-summary">
                <AlertCircleIcon className="size-4" aria-hidden />
                <AlertDescription>
                  <p className="font-medium">
                    {errorEntries.length === 1 ? '1 field needs attention:' : `${errorEntries.length} fields need attention:`}
                  </p>
                  <ul className="mt-1.5 flex flex-col gap-1 text-xs">
                    {errorEntries.map(([fieldKey, message]) => (
                      <li key={fieldKey}>
                        <button
                          type="button"
                          onClick={() => focusManualField(fieldKey)}
                          className="text-left underline underline-offset-2 hover:opacity-80"
                        >
                          {fieldLabels[fieldKey] ?? fieldKey}: {message}
                        </button>
                      </li>
                    ))}
                  </ul>
                </AlertDescription>
              </Alert>
            )}
            {definition.steps.map((step) => (
              <FieldSet key={step.key}>
                <FieldLegend>{step.title}</FieldLegend>
                {definition.fields.filter((field) => field.step === step.key && isFieldVisible(field, visibleValues)).map((field) => (
                  <Field key={field.key} data-invalid={errors[field.key] ? true : undefined}>
                    <FieldLabel htmlFor={`manual-${field.key}`}>
                      {field.label}{field.required && field.type !== 'file' ? <span className="text-destructive" aria-hidden> *</span> : field.type === 'file' ? <span className="font-normal text-muted-foreground"> (optional here)</span> : null}
                    </FieldLabel>
                    {field.help && <FieldDescription>{field.help}</FieldDescription>}
                    {field.key === 'onboarding_available' ? (
                      <ChoiceButtons
                        id={`manual-${field.key}`}
                        tabIndex={-1}
                        invalid={Boolean(errors[field.key])}
                        label={field.label}
                        options={[
                          { value: 'true', label: 'Yes' },
                          { value: 'false', label: 'No' },
                          { value: 'null', label: 'Unsure' },
                        ]}
                        value={
                          answers[field.key] === true
                            ? 'true'
                            : answers[field.key] === false
                              ? 'false'
                              : answers[field.key] === null
                                ? 'null'
                                : undefined
                        }
                        onChange={(next) => set(field.key, next === 'true' ? true : next === 'false' ? false : null)}
                      />
                    ) : (
                      <FormFieldControl idPrefix="manual" field={field} value={answers[field.key]} onChange={(value) => set(field.key, value)} onFile={setFile} invalid={Boolean(errors[field.key])} />
                    )}
                    {errors[field.key] && <FieldError>{errors[field.key]}</FieldError>}
                  </Field>
                ))}
              </FieldSet>
            ))}
            <div className="rounded-lg border border-border bg-muted/30 p-3">
              <label className="flex cursor-pointer items-start gap-2.5 text-sm">
                <Checkbox
                  id="manual-is_test"
                  checked={isTest}
                  onCheckedChange={(checked) => setIsTest(checked === true)}
                  className="mt-0.5"
                  data-testid="manual-is-test"
                />
                <span className="flex flex-col gap-0.5">
                  <span className="font-medium text-foreground">Mark as test application</span>
                  <span className="text-xs text-muted-foreground">
                    Hidden from the default applications list and metrics unless “Include tests” is enabled.
                  </span>
                </span>
              </label>
            </div>
          </div>
        </form>
        {formError && (
          <Alert variant="destructive" className="shrink-0" data-testid="manual-form-error">
            <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
              <span>{formError}</span>
              {duplicateAppId && onOpenExisting && (
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  onClick={() => onOpenExisting(duplicateAppId)}
                  data-testid="open-existing-application"
                >
                  <ExternalLinkIcon data-icon="inline-start" />
                  Open existing application
                </Button>
              )}
            </AlertDescription>
          </Alert>
        )}
        <DialogFooter className="shrink-0">
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button type="submit" form="manual-add-form" disabled={saving} data-testid="manual-add-submit">
            {saving && <Spinner data-icon="inline-start" />}Add applicant
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
