'use client'

import type { ReactNode } from 'react'
import { useSearchParams } from 'next/navigation'
import useSWR from 'swr'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { nftRequestService } from '@/lib/nftRequests'
import { NftApprovalsPage } from './approvals/NftApprovalsPage'

export function NftStatusTabs({ status }: { status: ReactNode }) {
  const searchParams = useSearchParams()
  const tab = searchParams.get('tab') === 'approvals' ? 'approvals' : 'status'
  const { data: hasPendingApproval, mutate: revalidatePendingApproval } = useSWR(
    'nft-pending-approval',
    nftRequestService.hasPendingApproval,
    { refreshInterval: 15000 },
  )

  const selectTab = (value: string) => {
    const url = new URL(window.location.href)
    if (value === 'approvals') url.searchParams.set('tab', value)
    else url.searchParams.delete('tab')
    window.history.pushState(null, '', url)
  }

  return (
    <Tabs value={tab} onValueChange={selectTab} activationMode="manual" className="mx-auto max-w-7xl gap-6">
      <TabsList aria-label="NFT Status" className="self-start">
        <TabsTrigger value="status" className="px-3">
          My NFT
        </TabsTrigger>
        <TabsTrigger value="approvals" className="px-3">
          Approvals
          {hasPendingApproval && (
            <>
              <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-red-500" />
              <span className="sr-only">, requests awaiting approval</span>
            </>
          )}
        </TabsTrigger>
      </TabsList>
      <TabsContent value="status" forceMount hidden={tab !== 'status'}>
        {status}
      </TabsContent>
      <TabsContent value="approvals">
        <NftApprovalsPage onQueueChange={() => void revalidatePendingApproval()} />
      </TabsContent>
    </Tabs>
  )
}
