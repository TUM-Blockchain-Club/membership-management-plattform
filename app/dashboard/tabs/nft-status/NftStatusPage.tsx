'use client'

import type { DashboardMember } from '@/app/components/dashboard/types'
import { NftRequestPanel, NftStatusPreview } from './components'
import { useNftStatus } from './useNftStatus'

export function NftStatusPage({ member }: { member: DashboardMember | null }) {
  const state = useNftStatus(member)

  return (
    <div className="@container mx-auto max-w-5xl">
      <div className="grid gap-6 @min-[49rem]:grid-cols-[minmax(0,1fr)_minmax(0,20rem)] @min-[49rem]:items-start">
        <NftStatusPreview state={state} />
        <div className="min-w-0 @min-[49rem]:col-start-1 @min-[49rem]:row-start-1">
          <NftRequestPanel state={state} />
        </div>
      </div>
    </div>
  )
}
