'use client'

import { use } from 'react'
import { DashboardContext } from '@/app/(dashboard)/_shell/DashboardContext'
import { NftStatusTabs } from '@/app/(dashboard)/nft-status/_components/NftStatusTabs'
import { NftStatusPage } from '@/app/(dashboard)/nft-status/_components/NftStatusPage'

export default function NftStatusPageRoute() {
  const d = use(DashboardContext)!
  const status = <NftStatusPage member={d.member} />
  return d.showNftApprovalsTab ? <NftStatusTabs status={status} /> : status
}
