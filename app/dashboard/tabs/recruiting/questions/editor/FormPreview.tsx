'use client'

// Step-by-step preview of a form definition as an applicant goes through it: conditional questions
// appear as you answer, "Next" validates the step with the same rules as the database. Uses the
// platform's field rendering; the website applies its own styling to the same definition.
import { useState } from 'react'
import { CheckCircle2Icon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Field, FieldDescription, FieldError, FieldLabel } from '@/components/ui/field'
import type { RecruitingAnswers, RecruitingAnswerValue, RecruitingFormDefinition } from '@/lib/recruiting/formDefinition'
import { isFieldVisible, validateApplicationAnswers, validateFormStep, type RecruitingNormalizedValue } from '@/lib/recruiting/validate'
import { questionHelp } from '../describeField'
import { cn } from '@/lib/utils'
import { FIELD_ERROR_TEXT, FormFieldControl } from '../../manual/FormFieldControl'

export function FormPreview({ definition }: { definition: RecruitingFormDefinition }) {
  const [stepIndex, setStepIndex] = useState(0)
  const [answers, setAnswers] = useState<RecruitingAnswers>({})
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [finished, setFinished] = useState(false)
  const steps = definition.steps
  const index = Math.min(stepIndex, steps.length - 1)
  const step = steps[index]
  const values = answers as Record<string, RecruitingNormalizedValue | undefined>
  const fields = definition.fields.filter((field) => field.step === step.key && isFieldVisible(field, values))

  function set(key: string, value: RecruitingAnswerValue | undefined) {
    setAnswers((current) => ({ ...current, [key]: value }))
    setErrors((current) => { const next = { ...current }; delete next[key]; return next })
    setFinished(false)
  }

  function goTo(next: number) {
    setErrors({})
    setStepIndex(Math.max(0, Math.min(steps.length - 1, next)))
  }

  function next() {
    const result = index === steps.length - 1 ? validateApplicationAnswers(definition, answers) : validateFormStep(definition, step.key, answers)
    if (!result.ok) {
      setErrors({ [result.field]: FIELD_ERROR_TEXT[result.reason] })
      const target = definition.fields.find((field) => field.key === result.field)
      const targetIndex = steps.findIndex((item) => item.key === target?.step)
      if (targetIndex !== -1 && targetIndex !== index) setStepIndex(targetIndex)
      return
    }
    if (index === steps.length - 1) setFinished(true)
    else goTo(index + 1)
  }

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-5" data-testid="form-preview">
      <ol className="flex flex-wrap gap-1.5" aria-label="Steps">
        {steps.map((item, position) => (
          <li key={item.key}>
            <button
              type="button"
              onClick={() => goTo(position)}
              aria-current={position === index ? 'step' : undefined}
              className={cn(
                'rounded-full border px-3 py-1 text-xs transition-colors duration-100',
                position === index ? 'border-primary bg-primary/15 text-foreground' : 'border-border text-muted-foreground hover:text-foreground',
              )}
            >
              {position + 1}. {item.title}
            </button>
          </li>
        ))}
      </ol>
      <div className="flex flex-col gap-1">
        <p className="text-xs text-muted-foreground">Step {index + 1} of {steps.length}</p>
        <h2 className="text-lg font-semibold text-foreground">{step.title}</h2>
      </div>
      <div className="flex flex-col gap-5">
        {fields.map((field) => (
          <Field key={field.key} data-invalid={errors[field.key] ? true : undefined}>
            <FieldLabel htmlFor={`preview-${field.key}`}>
              {field.label}
              {!field.required && <span className="font-normal text-muted-foreground"> (optional)</span>}
            </FieldLabel>
            {questionHelp(field) && <FieldDescription>{questionHelp(field)}</FieldDescription>}
            <FormFieldControl idPrefix="preview" field={field.type === 'file' ? { ...field, accept: '.pdf,.docx' } : field} value={answers[field.key]} onChange={(value) => set(field.key, value)} onFile={() => undefined} invalid={Boolean(errors[field.key])} />
            {field.type === 'file' && <FieldDescription>The preview does not upload files.</FieldDescription>}
            {errors[field.key] && <FieldError>{errors[field.key]}</FieldError>}
          </Field>
        ))}
      </div>
      {finished && (
        <p className="flex items-center gap-2 rounded-lg border border-border bg-card px-3 py-2 text-sm text-foreground" role="status">
          <CheckCircle2Icon className="size-4 text-primary" />All answers are valid. Nothing was sent: this is a preview.
        </p>
      )}
      <div className="flex justify-between gap-2 border-t border-border pt-4">
        <Button type="button" variant="outline" onClick={() => goTo(index - 1)} disabled={index === 0}>Back</Button>
        <Button type="button" onClick={next} data-testid="preview-next">{index === steps.length - 1 ? 'Check answers' : 'Next'}</Button>
      </div>
    </div>
  )
}
