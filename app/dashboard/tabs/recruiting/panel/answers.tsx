'use client'

import { ExternalLinkIcon } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import {
  normalizeDepartmentName,
  normalizeDepartmentRatings,
  RECRUITING_DEPARTMENTS,
} from '@/lib/recruiting/constants'
import type { RecruitingFormDefinition, RecruitingFormField } from '@/lib/recruiting/formDefinition'
import type { RecruitingApplicationDetail } from '@/lib/recruiting/types'
import { cn } from '@/lib/utils'
import { formatDateTime } from '../table/cells'

type Value = string | number | boolean | Record<string, number> | null | undefined

/** The stored answer for a form field, wherever its `maps_to` puts it. */
export function answerFor(detail: RecruitingApplicationDetail, field: RecruitingFormField): Value {
  if (field.maps_to === 'answers') return detail.answers?.[field.key] ?? null
  if (field.maps_to === 'department_ratings') return detail.department_ratings
  if (field.maps_to === 'privacy_consent_at') return detail.privacy_consent_at
  if (field.maps_to === 'cv_path') return detail.has_cv ? 'Uploaded' : null
  return (detail as unknown as Record<string, Value>)[field.maps_to] ?? null
}

export function DepartmentRatings({ ratings, max = 5, highlight }: { ratings: Record<string, number>; max?: number; highlight?: string | null }) {
  const normalized = normalizeDepartmentRatings(ratings)
  const normalizedHighlight = normalizeDepartmentName(highlight)
  const departments = [
    ...RECRUITING_DEPARTMENTS,
    ...Object.keys(normalized).filter((key) => !(RECRUITING_DEPARTMENTS as readonly string[]).includes(key)),
  ]
  return (
    <ul className="flex flex-col gap-1.5" aria-label="Department interest ratings">
      {departments.map((department) => {
        const value = normalized[department] ?? 0
        const isFinal = normalizedHighlight === department
        return (
          <li key={department} className="grid grid-cols-[minmax(8.5rem,auto)_1fr_1.5rem] items-center gap-2 text-xs">
            <span className={cn('flex min-w-0 items-center gap-1.5 text-muted-foreground', isFinal && 'font-medium text-foreground')}>
              <span className="truncate">{department}</span>
              {isFinal && (
                <Badge variant="secondary" className="h-4 shrink-0 px-1 text-[10px] font-medium">
                  Final
                </Badge>
              )}
            </span>
            <span className="h-2 overflow-hidden rounded-full bg-muted" role="presentation">
              <span
                className={cn('block h-full rounded-full', isFinal ? 'bg-emerald-500' : value >= 4 ? 'bg-primary' : value >= 2 ? 'bg-primary/60' : 'bg-primary/30')}
                style={{ width: `${(value / max) * 100}%` }}
              />
            </span>
            <span className="text-right tabular-nums text-foreground" aria-label={`${department}: ${value} of ${max}`}>{value}</span>
          </li>
        )
      })}
    </ul>
  )
}

function AnswerValue({ field, value, finalDepartment }: { field: RecruitingFormField; value: Value; finalDepartment?: string | null }) {
  if (value === null || value === undefined || value === '') return <span className="text-muted-foreground/60">No answer</span>
  if (field.type === 'rating_group' && typeof value === 'object') {
    return <DepartmentRatings ratings={value} max={field.max ?? 5} highlight={finalDepartment} />
  }
  if (field.type === 'consent' && typeof value === 'string') return <span>Given {formatDateTime(value)}</span>
  if (typeof value === 'boolean') return <span>{value ? 'Yes' : 'No'}</span>
  if (field.type === 'select') {
    if (value === 'not_enrolled') return <span>{field.options?.find((option) => option.value === value)?.label ?? 'Not enrolled'}</span>
    return <span>{field.options?.find((option) => option.value === String(value))?.label ?? String(value)}</span>
  }
  if (field.type === 'url' && typeof value === 'string' && /^https?:\/\//.test(value)) {
    return (
      <a href={value} target="_blank" rel="noreferrer noopener" className="inline-flex max-w-full items-center gap-1 text-primary underline-offset-4 hover:underline">
        <span className="truncate">{value.replace(/^https?:\/\/(www\.)?/, '')}</span><ExternalLinkIcon className="size-3 shrink-0" />
      </a>
    )
  }
  if (field.type === 'email') return <a href={`mailto:${value}`} className="text-primary underline-offset-4 hover:underline">{String(value)}</a>
  return <span className={cn(field.type === 'long_text' && 'whitespace-pre-wrap')}>{String(value)}</span>
}

/** All answers grouped by the form's steps, rendered from the form definition. */
export function AnswersByStep({ detail, definition }: { detail: RecruitingApplicationDetail; definition: RecruitingFormDefinition | null }) {
  if (!definition) return <p className="text-sm text-muted-foreground">The form for this semester is not available.</p>
  return (
    <div className="flex flex-col gap-5">
      {definition.steps.map((step) => {
        const fields = definition.fields.filter((field) => field.step === step.key && field.type !== 'file')
        const shown = fields.filter((field) => {
          if (!field.showIf) return true
          const value = answerFor(detail, field)
          return value !== null && value !== undefined && value !== ''
        })
        if (!shown.length) return null
        return (
          <section key={step.key} className="flex flex-col gap-3">
            <h3 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">{step.title}</h3>
            <dl className="flex flex-col gap-3">
              {shown.map((field) => (
                <div key={field.key} className="flex flex-col gap-1">
                  <dt className="text-xs text-muted-foreground">{field.label}</dt>
                  <dd className="text-sm text-foreground">
                    <AnswerValue
                      field={field}
                      value={field.key === 'department_ratings' ? detail.department_ratings : answerFor(detail, field)}
                      finalDepartment={detail.final_department}
                    />
                  </dd>
                </div>
              ))}
            </dl>
          </section>
        )
      })}
    </div>
  )
}
