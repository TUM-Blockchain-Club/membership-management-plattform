'use client'

import { useEffect } from 'react'
import { AlertCircleIcon, RotateCcwIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'

export default function RecruitingDashboardError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    console.error('[recruiting] dashboard failed', error)
  }, [error])

  return (
    <Empty className="border border-dashed border-border bg-card/40" data-testid="dashboard-error">
      <EmptyHeader>
        <EmptyMedia variant="icon"><AlertCircleIcon /></EmptyMedia>
        <EmptyTitle>The dashboard could not be loaded</EmptyTitle>
        <EmptyDescription>Nothing was changed. Try again; if it keeps failing, contact the IT team.</EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button onClick={reset}>
          <RotateCcwIcon data-icon="inline-start" />
          Try again
        </Button>
      </EmptyContent>
    </Empty>
  )
}
