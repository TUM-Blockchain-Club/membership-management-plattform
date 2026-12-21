'use client'

// An application's answers rendered from its form definition, grouped by step: short answers as a
// compact fact grid, essays as readable paragraphs, department interest as small bars.
import { useState } from 'react'
import { toast } from 'sonner'
import { ExternalLinkIcon, FileTextIcon, Loader2Icon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { formatExternalLinkLabel, normalizeDepartmentRatings } from '@/lib/recruiting/constants'
import type { RecruitingFormDefinition, RecruitingFormField } from '@/lib/recruiting/formDefinition'
import { cn } from '@/lib/utils'
import type { RecruitingReviewQueueItem } from './reviewTypes'
import { ApplicationWarningBadges } from './WarningBadges'

/** Short labels for compact facts; essays keep the question as asked. */
const FACT_LABELS: Record<string, string> = {
  in_munich: 'In Munich next semester',
  university: 'University',
  university_other: 'University name',
  subject: 'Subject',
  degree: 'Degree',
  degree_other: 'Degree (specified)',
  semester: 'Semester',
  hackathon_before: 'Hackathon before',
  hours_per_week: 'Hours per week',
  onboarding_available: 'Onboarding weekend',
}

/** Shown in the header instead of the step list. */
const HEADER_FIELDS = new Set(['full_name', 'email', 'linkedin_url', 'github_url'])
const HIDDEN_TYPES = new Set(['file', 'consent'])

type Answer = string | number | boolean | Record<string, number> | null | undefined

function answerFor(item: RecruitingReviewQueueItem, field: RecruitingFormField): Answer {
  if (field.maps_to === 'answers') return item.answers[field.key]
  if (field.maps_to === 'department_ratings') return item.department_ratings
  return (item as unknown as Record<string, Answer>)[field.maps_to]
}

function isVisible(item: RecruitingReviewQueueItem, definition: RecruitingFormDefinition, field: RecruitingFormField) {
  if (!field.showIf) return true
  const source = definition.fields.find((candidate) => candidate.key === field.showIf?.field)
  return source ? answerFor(item, source) === field.showIf.equals : true
}

function formatFact(field: RecruitingFormField, value: Answer): string {
  if (value === null || value === undefined || value === '') return '–'
  if (typeof value === 'boolean') {
    if (field.key === 'onboarding_available') return value ? 'Available' : 'Not available'
    return value ? 'Yes' : 'No'
  }
  if (field.type === 'select') return field.options?.find((option) => option.value === value)?.label ?? String(value)
  return String(value)
}

function RatingBars({ field, ratings }: { field: RecruitingFormField; ratings: Record<string, number> }) {
  const max = field.max ?? 5
  const normalized = normalizeDepartmentRatings(ratings)
  const top = Math.max(0, ...Object.values(normalized))
  return (
    <ul className="grid gap-1.5 sm:grid-cols-2 sm:gap-x-6">
      {(field.options ?? []).map((option) => {
        const value = normalized[option.value] ?? 0
        const isTop = value > 0 && value === top
        return (
          <li key={option.value} className="grid grid-cols-[8.5rem_1fr_1.25rem] items-center gap-2 text-sm">
            <span className={cn('truncate', isTop ? 'font-medium text-foreground' : 'text-muted-foreground')}>{option.label}</span>
            <span className="h-1.5 overflow-hidden rounded-full bg-muted" aria-hidden>
              <span
                className={cn('block h-full rounded-full', isTop ? 'bg-primary' : 'bg-primary/40')}
                style={{ width: `${(value / max) * 100}%` }}
              />
            </span>
            <span className="text-right tabular-nums text-foreground" aria-label={`${value} of ${max}`}>{value}</span>
          </li>
        )
      })}
    </ul>
  )
}

function CvButton({ applicationId, hasCv }: { applicationId: string; hasCv: boolean }) {
  const [opening, setOpening] = useState(false)
  if (!hasCv) {
    return (
      <Button size="sm" variant="outline" disabled>
        <FileTextIcon aria-hidden />
        No CV
      </Button>
    )
  }
  async function open() {
    setOpening(true)
    // Open the tab synchronously so pop-up blockers allow it; point it at the signed URL afterwards.
    const tab = window.open('', '_blank')
    try {
      const response = await fetch(`/api/recruiting/applications/${encodeURIComponent(applicationId)}/cv`, { cache: 'no-store' })
      const body = (await response.json().catch(() => null)) as { ok?: boolean; url?: string; error?: string; message?: string } | null
      if (!response.ok || !body?.ok || !body.url) {
        tab?.close()
        if (body?.error === 'not_found') toast.error('No CV found for this application.')
        else if (body?.message) toast.error(body.message)
        else toast.error('Opening CVs is not available yet.')
        return
      }
      if (tab) tab.location.href = body.url
      else window.open(body.url, '_blank', 'noopener')
    } catch {
      tab?.close()
      toast.error('The CV could not be opened.')
    } finally {
      setOpening(false)
    }
  }
  return (
    <Button size="sm" variant="outline" onClick={open} disabled={opening}>
      {opening ? <Loader2Icon className="animate-spin" aria-hidden /> : <FileTextIcon aria-hidden />}
      Open CV
    </Button>
  )
}

function LinkButton({
  href,
  expectedHost,
  defaultLabel,
}: {
  href: string | null
  expectedHost: 'linkedin.com' | 'github.com'
  defaultLabel: string
}) {
  if (!href) return null
  const { label } = formatExternalLinkLabel(href, expectedHost, defaultLabel)
  return (
    <Button size="sm" variant="outline" asChild>
      <a href={href} title={href} target="_blank" rel="noopener noreferrer nofollow">
        {label}
        <ExternalLinkIcon aria-hidden />
      </a>
    </Button>
  )
}

const dateFormat = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })

export function ApplicationAnswers({
  item,
  definition,
  className,
}: {
  item: RecruitingReviewQueueItem
  definition: RecruitingFormDefinition
  className?: string
}) {
  const steps = definition.steps
    .map((step) => ({
      ...step,
      fields: definition.fields.filter(
        (field) => field.step === step.key && !HEADER_FIELDS.has(field.key) && !HIDDEN_TYPES.has(field.type) && isVisible(item, definition, field),
      ),
    }))
    .filter((step) => step.fields.length > 0)

  return (
    <article className={cn('flex min-w-0 flex-col gap-6', className)} aria-label={`Application of ${item.full_name}`}>
      <header className="flex flex-col gap-3">
        <div className="flex flex-col gap-0.5">
          <h2 className="text-xl font-semibold tracking-tight text-foreground sm:text-2xl">{item.full_name}</h2>
          <p className="text-sm text-muted-foreground">
            <span className="break-all">{item.email}</span> · Applied {dateFormat.format(new Date(item.submitted_at))}
            {item.source !== 'website' && ` · ${item.source === 'manual' ? 'added manually' : 'imported'}`}
          </p>
        </div>
        <ApplicationWarningBadges application={item} duplicateName={item.duplicate_name} />
        <div className="flex flex-wrap gap-2">
          <LinkButton href={item.linkedin_url} expectedHost="linkedin.com" defaultLabel="LinkedIn" />
          <LinkButton href={item.github_url} expectedHost="github.com" defaultLabel="GitHub" />
          <CvButton applicationId={item.id} hasCv={item.has_cv} />
        </div>
      </header>

      {steps.map((step) => {
        const facts = step.fields.filter((field) => field.type !== 'long_text' && field.type !== 'rating_group')
        const blocks = step.fields.filter((field) => field.type === 'long_text' || field.type === 'rating_group')
        return (
          <section key={step.key} className="flex flex-col gap-3 border-t border-border pt-4">
            <h3 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">{step.title}</h3>
            {facts.length > 0 && (
              <dl className="grid grid-cols-2 gap-x-6 gap-y-2 sm:grid-cols-3">
                {facts.map((field) => (
                  <div key={field.key} className="min-w-0">
                    <dt className="text-xs text-muted-foreground">{FACT_LABELS[field.key] ?? field.label}</dt>
                    <dd className="text-sm font-medium break-words text-foreground">{formatFact(field, answerFor(item, field))}</dd>
                  </div>
                ))}
              </dl>
            )}
            {blocks.map((field) => {
              const value = answerFor(item, field)
              return (
                <div key={field.key} className="flex flex-col gap-1.5">
                  <h4 className="text-sm font-medium text-foreground">{field.label}</h4>
                  {field.type === 'rating_group' ? (
                    <RatingBars field={field} ratings={(value as Record<string, number> | null) ?? {}} />
                  ) : typeof value === 'string' && value.trim() ? (
                    <p className="max-w-[70ch] text-[0.9375rem] leading-relaxed whitespace-pre-line break-words text-foreground/90">{value}</p>
                  ) : (
                    <p className="text-sm text-muted-foreground italic">No answer</p>
                  )}
                </div>
              )
            })}
          </section>
        )
      })}
    </article>
  )
}
