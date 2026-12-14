'use client'

import { use } from 'react'
import { DashboardContext } from '@/app/dashboard/DashboardContext'
import { NftStatusTabs } from '@/app/dashboard/tabs/nft-status/NftStatusTabs'
import { NftStatusPage } from '@/app/dashboard/tabs/nft-status/NftStatusPage'

export default function NftStatusPageRoute() {
  const d = use(DashboardContext)!
  const status = <NftStatusPage member={d.member} />
  return d.showNftApprovalsTab ? <NftStatusTabs status={status} /> : status
}
