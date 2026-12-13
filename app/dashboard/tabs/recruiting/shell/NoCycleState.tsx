import Link from 'next/link'
import { CalendarPlusIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'

export function NoCycleState({ canManageCycles }: { canManageCycles: boolean }) {
  return (
    <Empty className="border border-dashed border-border bg-card/40" data-testid="no-cycle">
      <EmptyHeader>
        <EmptyMedia variant="icon"><CalendarPlusIcon /></EmptyMedia>
        <EmptyTitle>No semester yet</EmptyTitle>
        <EmptyDescription>
          {canManageCycles
            ? 'Create the first recruiting semester with its application dates to start collecting applications.'
            : 'The President or Vice President creates recruiting semesters. Applications appear here once one exists.'}
        </EmptyDescription>
      </EmptyHeader>
      {canManageCycles && (
        <EmptyContent>
          <Button asChild><Link href="/recruiting/settings">Create a semester</Link></Button>
        </EmptyContent>
      )}
    </Empty>
  )
}
