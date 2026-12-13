'use client'

import { useMemo, useState, type FormEvent } from 'react'
import { UserPlusIcon } from 'lucide-react'
import { toast } from 'sonner'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Field, FieldDescription, FieldError, FieldLabel, FieldLegend, FieldSet } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Spinner } from '@/components/ui/spinner'
import { Textarea } from '@/components/ui/textarea'
import { supabase } from '@/lib/supabase'
import { cn } from '@/lib/utils'
import { RECRUITING_LIMITS, RECRUITING_STORAGE_BUCKET } from '@/lib/recruiting/constants'
import type { RecruitingAnswers, RecruitingAnswerValue, RecruitingFormDefinition, RecruitingFormField } from '@/lib/recruiting/formDefinition'
import { isFieldVisible, validateApplicationAnswers, type RecruitingFieldErrorReason } from '@/lib/recruiting/validate'

const REASON_TEXT: Record<RecruitingFieldErrorReason | 'cv', string> = {
  required: 'This answer is required.',
  type: 'This answer has the wrong format.',
  too_long: 'This answer is too long.',
  option: 'Choose one of the options.',
  range: 'This value is out of range.',
  format: 'Check the format (email or link).',
  consent: 'Consent is required.',
  cv: 'Upload a PDF of at most 5 MB.',
}

function ChoiceButtons({ options, value, onChange, label }: { options: { value: string; label: string }[]; value: string | undefined; onChange: (value: string) => void; label: string }) {
  return (
    <div role="radiogroup" aria-label={label} className="flex flex-wrap gap-1">
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          role="radio"
          aria-checked={value === option.value}
          onClick={() => onChange(option.value)}
          className={cn(
            'h-8 min-w-9 rounded-md border px-2.5 text-sm transition-colors duration-100',
            value === option.value ? 'border-primary bg-primary/15 text-foreground' : 'border-border text-muted-foreground hover:text-foreground',
          )}
        >
          {option.label}
        </button>
      ))}
    </div>
  )
}

function FieldControl({ field, value, onChange, onFile, invalid }: {
  field: RecruitingFormField
  value: RecruitingAnswerValue | undefined
  onChange: (value: RecruitingAnswerValue | undefined) => void
  onFile: (file: File | null) => void
  invalid: boolean
}) {
  const id = `manual-${field.key}`
  const common = { id, 'aria-invalid': invalid || undefined }
  switch (field.type) {
    case 'long_text':
      return <Textarea {...common} rows={3} maxLength={field.maxLength} value={typeof value === 'string' ? value : ''} onChange={(event) => onChange(event.target.value)} />
    case 'select':
      return (
        <Select value={typeof value === 'string' ? value : ''} onValueChange={onChange}>
          <SelectTrigger {...common} className="w-full sm:w-64"><SelectValue placeholder="Choose…" /></SelectTrigger>
          <SelectContent>{field.options?.map((option) => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}</SelectContent>
        </Select>
      )
    case 'yes_no':
      return <ChoiceButtons label={field.label} options={[{ value: 'true', label: 'Yes' }, { value: 'false', label: 'No' }]} value={value === true ? 'true' : value === false ? 'false' : undefined} onChange={(next) => onChange(next === 'true')} />
    case 'checkbox':
    case 'consent':
      return (
        <label className="flex items-start gap-2 text-sm">
          <Checkbox {...common} checked={value === true} onCheckedChange={(checked) => onChange(checked === true)} className="mt-0.5" />
          <span>{field.checkboxLabel ?? 'Yes'}</span>
        </label>
      )
    case 'number':
      return <Input {...common} type="number" inputMode="numeric" min={field.min} max={field.max} className="w-32" value={typeof value === 'number' ? value : ''} onChange={(event) => onChange(event.target.value === '' ? undefined : Number(event.target.value))} />
    case 'rating_group': {
      const ratings = (value && typeof value === 'object' ? value : {}) as Record<string, number>
      const scale = Array.from({ length: (field.max ?? 5) - (field.min ?? 0) + 1 }, (_, index) => String((field.min ?? 0) + index))
      return (
        <div className="flex flex-col gap-2">
          {field.options?.map((option) => (
            <div key={option.value} className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
              <span className="text-sm">{option.label}</span>
              <ChoiceButtons label={option.label} options={scale.map((item) => ({ value: item, label: item }))} value={ratings[option.value] === undefined ? undefined : String(ratings[option.value])} onChange={(next) => onChange({ ...ratings, [option.value]: Number(next) })} />
            </div>
          ))}
        </div>
      )
    }
    case 'file':
      return <Input id={id} type="file" accept={field.accept ?? 'application/pdf'} onChange={(event) => onFile(event.target.files?.[0] ?? null)} />
    default:
      return (
        <>
          <Input
            {...common}
            type={field.type === 'email' ? 'email' : field.type === 'url' ? 'url' : 'text'}
            maxLength={field.maxLength}
            placeholder={field.placeholder}
            list={field.suggestions ? `${id}-suggestions` : undefined}
            value={typeof value === 'string' ? value : ''}
            onChange={(event) => onChange(event.target.value)}
          />
          {field.suggestions && <datalist id={`${id}-suggestions`}>{field.suggestions.map((item) => <option key={item} value={item} />)}</datalist>}
        </>
      )
  }
}

async function uploadCv(file: File): Promise<string> {
  if (file.type !== RECRUITING_LIMITS.cvMimeType || file.size > RECRUITING_LIMITS.cvMaxBytes) throw new Error(REASON_TEXT.cv)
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
      setErrors({ [result.field]: REASON_TEXT[result.reason] })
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
                    <FieldControl field={field} value={answers[field.key]} onChange={(value) => set(field.key, value)} onFile={setFile} invalid={Boolean(errors[field.key])} />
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
