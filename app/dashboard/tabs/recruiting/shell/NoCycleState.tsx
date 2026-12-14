'use client'

import { use, useState } from 'react'
import { CalendarPlusIcon } from 'lucide-react'
import { DashboardContext } from '@/app/dashboard/DashboardContext'
import { Button } from '@/components/ui/button'
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import { NewSemesterDialog } from '../cycles/NewSemesterDialog'

const TEXT = {
  applications: {
    creator: 'Create the first recruiting semester with its application dates to start collecting applications.',
    viewer: 'A Board Member creates recruiting semesters. Applications appear here once one exists.',
    testId: 'no-cycle',
  },
  dashboard: {
    creator: 'Create the first recruiting semester with its dates. The dashboard fills in as applications arrive.',
    viewer: 'A Board Member creates recruiting semesters. The dashboard fills in once one exists.',
    testId: 'dashboard-no-cycle',
  },
} as const

/**
 * Shown while there is no semester at all. Members with `manage_cycles` (every Board Member) open the
 * same "New semester" dialog as the semester selector; Normal Member View hides the button.
 */
export function NoCycleState({ canManageCycles, page = 'applications' }: { canManageCycles: boolean; page?: keyof typeof TEXT }) {
  const dashboard = use(DashboardContext)
  const [creating, setCreating] = useState(false)
  const canCreate = canManageCycles && !dashboard?.forceMemberView
  const text = TEXT[page]

  return (
    <Empty className="border border-dashed border-border bg-card/40" data-testid={text.testId}>
      <EmptyHeader>
        <EmptyMedia variant="icon"><CalendarPlusIcon /></EmptyMedia>
        <EmptyTitle>No semester yet</EmptyTitle>
        <EmptyDescription>{canCreate ? text.creator : text.viewer}</EmptyDescription>
      </EmptyHeader>
      {canCreate && (
        <EmptyContent>
          <Button onClick={() => setCreating(true)}>
            <CalendarPlusIcon data-icon="inline-start" />
            New semester
          </Button>
        </EmptyContent>
      )}
      {creating && <NewSemesterDialog cycles={[]} onClose={() => setCreating(false)} />}
    </Empty>
  )
}
