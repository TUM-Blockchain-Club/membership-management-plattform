'use client'

import { type RefObject } from 'react'
import { Sheet, SheetContent } from '@/components/ui/sheet'
import { EditorProps } from './ruleEditorUtils'
import { RuleEditorForm } from './RuleEditorForm'

export function RuleEditorSheet({
  open,
  onOpenChange,
  platform,
  row,
  rule,
  cell,
  followers,
  onSaved,
  onReload,
  returnFocusTo,
}: Partial<Omit<EditorProps, 'onSaved' | 'onReload'>> &
  Pick<EditorProps, 'onSaved' | 'onReload'> & {
    open: boolean
    onOpenChange: (open: boolean) => void
    returnFocusTo: RefObject<HTMLElement | null>
  }) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        className="gap-0 data-[side=right]:w-full data-[side=right]:sm:max-w-lg"
        onCloseAutoFocus={(event) => {
          if (!returnFocusTo.current?.isConnected) return
          event.preventDefault()
          returnFocusTo.current.focus()
        }}
      >
        {platform && row && (
          // A new version (after Reload or a save) starts the editor again from the stored rule.
          <RuleEditorForm
            key={`${platform.id}|${row.subjectKey}|${rule?.id ?? 'new'}|${rule?.version ?? 0}`}
            platform={platform}
            row={row}
            rule={rule}
            cell={cell}
            followers={followers}
            onSaved={() => {
              onSaved()
              onOpenChange(false)
            }}
            onReload={onReload}
          />
        )}
      </SheetContent>
    </Sheet>
  )
}
