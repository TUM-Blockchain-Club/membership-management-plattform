'use client'

import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import type { JoinerPreviewRow } from '@/lib/joiners/types'

interface JoinerConfirmDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  selectedRows: readonly JoinerPreviewRow[]
  semesterJoined: string
  onConfirm: () => void
}

export function JoinerConfirmDialog({
  open,
  onOpenChange,
  selectedRows,
  semesterJoined,
  onConfirm,
}: JoinerConfirmDialogProps) {
  const accountsToCreate = selectedRows.filter(
    (row) => row.steps.googleAccount !== 'done',
  ).length
  const emailsToSend = selectedRows.filter(
    (row) => row.steps.email !== 'sent',
  ).length

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg max-h-[85vh] flex flex-col overflow-hidden">
        <DialogHeader>
          <DialogTitle>Confirm onboarding run</DialogTitle>
          <DialogDescription>
            Review what will happen before any accounts are created or emails are sent.
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-3 overflow-y-auto py-1 text-sm">
          <div className="rounded-lg border border-border bg-muted/40 p-3">
            <p className="font-medium text-foreground">
              {accountsToCreate} {accountsToCreate === 1 ? 'Google account' : 'Google accounts'} will be created
            </p>
            <p className="text-muted-foreground">
              {emailsToSend} {emailsToSend === 1 ? 'sign-in email' : 'sign-in emails'} will be sent (semester: {semesterJoined})
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              Selected joiners: {selectedRows.length}. Requests run one by one; a failure on one person will not stop the rest.
            </p>
          </div>

          <ul className="divide-y divide-border rounded-lg border border-border">
            {selectedRows.map((row) => (
              <li key={row.submissionId} className="flex items-center justify-between gap-2 px-3 py-2 text-xs">
                <span className="truncate font-medium">{row.fullName}</span>
                <span className="truncate font-mono text-muted-foreground">{row.clubEmail}</span>
              </li>
            ))}
          </ul>
        </div>

        <DialogFooter className="shrink-0">
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={onConfirm}>
            Confirm and start
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
