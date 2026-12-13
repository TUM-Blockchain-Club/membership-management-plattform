'use client'

// Knockout warnings (red) and informational badges (neutral) from `getRecruitingWarnings`, each with
// a tooltip explaining the rule. Reusable by the table, board, side panel and dashboard.
import { AlertTriangleIcon, InfoIcon } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { getRecruitingWarnings, type RecruitingKnockoutInput, type RecruitingWarning } from '@/lib/recruiting/knockouts'
import { cn } from '@/lib/utils'

const KNOCKOUT_NOTE = 'Usually means rejection, but nothing happens automatically.'

export type WarningBadgesProps = {
  warnings: readonly RecruitingWarning[]
  /** `compact` shows icons only for info badges (tables); labels stay on knockouts. */
  compact?: boolean
  className?: string
}

export function WarningBadges({ warnings, compact = false, className }: WarningBadgesProps) {
  if (!warnings.length) return null
  return (
    <ul className={cn('flex flex-wrap items-center gap-1.5', className)} aria-label="Warnings">
      {warnings.map((warning) => {
        const knockout = warning.severity === 'knockout'
        const Icon = knockout ? AlertTriangleIcon : InfoIcon
        const iconOnly = compact && !knockout
        return (
          <li key={warning.key} className="flex">
            <Tooltip>
              <TooltipTrigger asChild>
                <Badge
                  tabIndex={0}
                  variant={knockout ? 'destructive' : 'outline'}
                  className={cn('cursor-default', !knockout && 'text-muted-foreground')}
                  aria-label={iconOnly ? warning.label : undefined}
                >
                  <Icon data-icon="inline-start" aria-hidden />
                  {!iconOnly && warning.label}
                </Badge>
              </TooltipTrigger>
              <TooltipContent side="top" className="flex-col items-start gap-0.5">
                <span className="font-medium">{warning.label}</span>
                <span>{warning.detail}</span>
                {knockout && <span className="opacity-80">{KNOCKOUT_NOTE}</span>}
              </TooltipContent>
            </Tooltip>
          </li>
        )
      })}
    </ul>
  )
}

/** Computes the warnings for one application (pass `duplicateName` from the list projection). */
export function ApplicationWarningBadges({
  application,
  duplicateName = false,
  ...props
}: Omit<WarningBadgesProps, 'warnings'> & { application: RecruitingKnockoutInput & { id: string }; duplicateName?: boolean }) {
  const warnings = getRecruitingWarnings(application, duplicateName ? { duplicateNameIds: new Set([application.id]) } : {})
  return <WarningBadges warnings={warnings} {...props} />
}
