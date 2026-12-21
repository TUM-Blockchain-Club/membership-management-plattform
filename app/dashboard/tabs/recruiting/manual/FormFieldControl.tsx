'use client'

// The platform's rendering of an application form field. The website has its own renderer; this
// one is for board-side forms: the manual-add dialog and the form editor's canvas and preview.
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { cn } from '@/lib/utils'
import type { RecruitingAnswerValue, RecruitingFormField } from '@/lib/recruiting/formDefinition'
import type { RecruitingFieldErrorReason } from '@/lib/recruiting/validate'

/** Plain-language text for each validation reason (plus the CV upload and host-specific URL errors). */
export const FIELD_ERROR_TEXT: Record<RecruitingFieldErrorReason | 'cv' | 'linkedin_url' | 'github_url', string> = {
  required: 'This answer is required.',
  type: 'This answer has the wrong format.',
  too_long: 'This answer is too long.',
  option: 'Choose one of the options.',
  range: 'This value is out of range.',
  format: 'Check the format (email or link).',
  linkedin_url: 'Enter a valid LinkedIn URL (linkedin.com).',
  github_url: 'Enter a valid GitHub URL (github.com).',
  consent: 'Consent is required.',
  cv: 'Upload a PDF of at most 5 MB.',
}

export function getFieldErrorText(fieldKey: string, reason: RecruitingFieldErrorReason | 'cv'): string {
  if (reason === 'format') {
    if (fieldKey === 'linkedin_url') return FIELD_ERROR_TEXT.linkedin_url
    if (fieldKey === 'github_url') return FIELD_ERROR_TEXT.github_url
  }
  return FIELD_ERROR_TEXT[reason]
}

export function ChoiceButtons({
  id,
  tabIndex,
  invalid,
  options,
  value,
  onChange,
  label,
}: {
  id?: string
  tabIndex?: number
  invalid?: boolean
  options: { value: string; label: string }[]
  value: string | undefined
  onChange: (value: string) => void
  label: string
}) {
  return (
    <div
      id={id}
      tabIndex={tabIndex}
      role="radiogroup"
      aria-label={label}
      aria-invalid={invalid || undefined}
      className="flex flex-wrap gap-1 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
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

/** One input for a form field, rendered from its definition (manual-add dialog, form editor and preview). */
export function FormFieldControl({ field, value, onChange, onFile, invalid, idPrefix }: {
  field: RecruitingFormField
  value: RecruitingAnswerValue | undefined
  onChange: (value: RecruitingAnswerValue | undefined) => void
  onFile: (file: File | null) => void
  invalid: boolean
  /** Element ids are `${idPrefix}-${field.key}` (labels point at them). */
  idPrefix: string
}) {
  const id = `${idPrefix}-${field.key}`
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
      return (
        <ChoiceButtons
          id={id}
          tabIndex={-1}
          invalid={invalid}
          label={field.label}
          options={[{ value: 'true', label: 'Yes' }, { value: 'false', label: 'No' }]}
          value={value === true ? 'true' : value === false ? 'false' : undefined}
          onChange={(next) => onChange(next === 'true')}
        />
      )
    case 'checkbox':
    case 'consent':
      return (
        <div
          id={id}
          tabIndex={-1}
          aria-invalid={invalid || undefined}
          className="rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <label className="flex items-start gap-2 text-sm">
            <Checkbox aria-invalid={invalid || undefined} checked={value === true} onCheckedChange={(checked) => onChange(checked === true)} className="mt-0.5" />
            <span>{field.checkboxLabel ?? 'Yes'}</span>
          </label>
        </div>
      )
    case 'number':
      return <Input {...common} type="number" inputMode="numeric" min={field.min} max={field.max} className="w-32" value={typeof value === 'number' ? value : ''} onChange={(event) => onChange(event.target.value === '' ? undefined : Number(event.target.value))} />
    case 'rating_group': {
      const ratings = (value && typeof value === 'object' ? value : {}) as Record<string, number>
      const scale = Array.from({ length: (field.max ?? 5) - (field.min ?? 0) + 1 }, (_, index) => String((field.min ?? 0) + index))
      return (
        <div
          id={id}
          tabIndex={-1}
          aria-invalid={invalid || undefined}
          className="flex flex-col gap-2 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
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
