import { Badge } from '@/components/ui/badge'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import type { ReactNode } from 'react'
import type { RecruitingFormDefinition } from '@/lib/recruiting/formDefinition'
import { describeCondition, describeConstraints, questionHelp, FIELD_TYPE_LABELS } from './describeField'

/** Read-only list of a semester's application form (plan 8.1). `action`: the board's "Edit form" button. */
export function QuestionsList({ definition, cycleName, action }: { definition: RecruitingFormDefinition; cycleName: string; action?: ReactNode }) {
  const numbers = new Map(definition.steps.flatMap((step) => definition.fields.filter((field) => field.step === step.key)).map((field, index) => [field.key, index + 1]))
  return (
    <div className="flex flex-col gap-4" data-testid="questions-page">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <p className="min-w-0 flex-1 text-sm text-muted-foreground">
          The questions applicants answer for <span className="font-medium text-foreground">{cycleName}</span> (form version {definition.version}).
          The form is fixed once applications arrive; this page is for reference while screening.
        </p>
        {action}
      </div>
      {definition.steps.map((step, stepIndex) => {
        const fields = definition.fields.filter((field) => field.step === step.key)
        return (
          <Card key={step.key}>
            <CardHeader className="pb-2">
              <CardTitle className="text-base">
                <span className="mr-2 text-muted-foreground">Step {stepIndex + 1}</span>{step.title}
              </CardTitle>
            </CardHeader>
            <CardContent className="p-0">
              <ol className="divide-y divide-border">
                {fields.map((field) => {
                  const condition = describeCondition(definition, field)
                  const constraints = describeConstraints(field)
                  return (
                    <li key={field.key} className="grid gap-2 px-4 py-3 sm:grid-cols-[2.5rem_1fr]">
                      <span className="text-sm tabular-nums text-muted-foreground">{numbers.get(field.key)}.</span>
                      <div className="flex min-w-0 flex-col gap-1.5">
                        <div className="flex flex-wrap items-start gap-2">
                          <p className="min-w-0 flex-1 font-medium text-foreground">{field.label}</p>
                          <div className="flex shrink-0 gap-1">
                            <Badge variant="secondary">{FIELD_TYPE_LABELS[field.type]}</Badge>
                            <Badge variant={field.required ? 'outline' : 'ghost'}>{field.required ? 'Required' : 'Optional'}</Badge>
                          </div>
                        </div>
                        {questionHelp(field) && <p className="text-sm text-muted-foreground">{questionHelp(field)}</p>}
                        {field.options && field.options.length > 0 && (
                          <ul className="flex flex-wrap gap-1" aria-label="Options">
                            {field.options.map((option) => <li key={option.value}><Badge variant="outline" className="font-normal">{option.label}</Badge></li>)}
                          </ul>
                        )}
                        {(constraints.length > 0 || condition) && (
                          <p className="text-xs text-muted-foreground">{[...constraints, condition].filter(Boolean).join(' · ')}</p>
                        )}
                        <p className="font-mono text-[11px] text-muted-foreground/70">{field.key}</p>
                      </div>
                    </li>
                  )
                })}
              </ol>
            </CardContent>
          </Card>
        )
      })}
    </div>
  )
}
