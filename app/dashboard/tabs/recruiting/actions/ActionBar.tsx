'use client'

// STUB owned by E6 (pipeline buttons, approval pop-ups, conflict handling). Props are the final contract.
import type { RecruitingApplicationListItem } from '@/lib/recruiting/types'

export type ActionBarProps = { application: RecruitingApplicationListItem; onChanged: () => void }

export function ActionBar({ application }: ActionBarProps) {
  return (
    <div data-recruiting-stub="actions" data-application-id={application.id} className="text-sm text-muted-foreground">
      Actions are coming soon.
    </div>
  )
}
