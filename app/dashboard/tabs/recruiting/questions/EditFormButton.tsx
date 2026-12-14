'use client'

import { use } from 'react'
import Link from 'next/link'
import { PencilRulerIcon } from 'lucide-react'
import { DashboardContext } from '@/app/dashboard/DashboardContext'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'

/** "Edit form" for Board Members (hidden in Normal Member View); disabled once the semester has applications. */
export function EditFormButton({ cycleId, frozenReason }: { cycleId: string; frozenReason: string | null }) {
  const dashboard = use(DashboardContext)
  if (dashboard?.forceMemberView) return null
  if (frozenReason) {
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          {/* A disabled button gets no pointer events; the span carries the tooltip. */}
          <span tabIndex={0} className="inline-flex" data-testid="edit-form-frozen">
            <Button variant="outline" size="sm" disabled><PencilRulerIcon data-icon="inline-start" />Edit form</Button>
          </span>
        </TooltipTrigger>
        <TooltipContent className="max-w-xs">{frozenReason}</TooltipContent>
      </Tooltip>
    )
  }
  return (
    <Button variant="outline" size="sm" asChild data-testid="edit-form-button">
      <Link href={`/recruiting/questions/edit?cycle=${encodeURIComponent(cycleId)}`}><PencilRulerIcon data-icon="inline-start" />Edit form</Link>
    </Button>
  )
}
