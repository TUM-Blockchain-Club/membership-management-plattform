'use client'

// "Reject selected" for the bulk bar: one approval pop-up listing every recipient (with one example
// email), then the bulk endpoint rejects and emails them one by one and reports failures per item.
import { useState } from 'react'
import { toast } from 'sonner'
import { XIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import type { RecruitingApplicationListItem } from '@/lib/recruiting/types'
import { CONFLICT_MESSAGE, RECRUITING_BULK_MAX_ITEMS } from './actionModel'
import { ApprovalDialog } from './ApprovalDialog'
import { runBulkAction } from './useRecruitingAction'

export type BulkRejectButtonProps = {
  selected: RecruitingApplicationListItem[]
  /** Called after the run (also after partial failures): clear the selection and refetch. */
  onDone: () => void
}

export function BulkRejectButton({ selected, onDone }: BulkRejectButtonProps) {
  const [open, setOpen] = useState(false)
  // Only active applications can be rejected; decided ones are skipped with a note.
  const targets = selected.filter((item) => item.outcome === null)
  const skipped = selected.length - targets.length
  const tooMany = targets.length > RECRUITING_BULK_MAX_ITEMS

  async function confirm(payload: { reason?: string | null }) {
    const result = await runBulkAction({
      action: 'reject',
      items: targets.map((item) => ({ id: item.id, expected_updated_at: item.updated_at })),
      payload,
    })
    if (!result.ok) {
      toast.error(result.message)
      return false
    }
    const { results, succeeded, failed } = result.body
    const byId = new Map(targets.map((item) => [item.id, item]))
    const queued = results.filter((item) => item.ok && item.email && item.email.state !== 'sent').length
    if (succeeded) {
      toast.success(`Rejected ${succeeded} applicant${succeeded === 1 ? '' : 's'}.`, {
        description: queued ? `${queued} email${queued === 1 ? ' is' : 's are'} queued and will be retried automatically.` : undefined,
      })
    }
    if (failed) {
      const lines = results.filter((item) => !item.ok).slice(0, 5).map((item) =>
        `${byId.get(item.id)?.full_name ?? item.id}: ${item.error === 'conflict' ? CONFLICT_MESSAGE : item.message ?? item.error}`)
      toast.error(`${failed} of ${results.length} could not be rejected.`, {
        description: lines.join('\n') + (failed > 5 ? `\n… and ${failed - 5} more` : ''),
        duration: 12000,
      })
    }
    onDone()
    return true
  }

  const disabledReason = !targets.length
    ? 'All selected applications are already decided.'
    : tooMany ? `Select at most ${RECRUITING_BULK_MAX_ITEMS} applications at once.` : null

  const button = (
    <Button variant="destructive" size="sm" disabled={Boolean(disabledReason)} onClick={() => setOpen(true)} data-testid="bulk-reject">
      <XIcon data-icon="inline-start" />
      Reject{targets.length ? ` ${targets.length}` : ''}
    </Button>
  )

  return (
    <>
      {disabledReason ? (
        <Tooltip>
          <TooltipTrigger asChild><span tabIndex={0} className="inline-flex shrink-0 rounded-lg">{button}</span></TooltipTrigger>
          <TooltipContent>{disabledReason}</TooltipContent>
        </Tooltip>
      ) : skipped > 0 ? (
        <Tooltip>
          <TooltipTrigger asChild>{button}</TooltipTrigger>
          <TooltipContent>{skipped} already decided {skipped === 1 ? 'is' : 'are'} skipped.</TooltipContent>
        </Tooltip>
      ) : button}
      {open && (
        <ApprovalDialog open onOpenChange={setOpen} action="reject" applications={targets} onConfirm={confirm} />
      )}
    </>
  )
}
