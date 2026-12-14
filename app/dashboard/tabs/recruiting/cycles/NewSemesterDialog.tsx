'use client'

import { useTransition } from 'react'
import dynamic from 'next/dynamic'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import type { RecruitingCycle } from '@/lib/recruiting/types'
import { cycleHref } from '../shell/selectCycle'

// The dialog (date pickers, calendar) loads on first use, not with every recruiting page.
const CycleDialog = dynamic(() => import('./CycleDialog').then((module) => module.CycleDialog), { ssr: false })

/**
 * "New semester" from the semester selector or the empty state (capability `create_cycles`, every
 * Board Member). After creating, the current recruiting page switches to the new semester and the
 * server data (the selector's list included) is reloaded.
 */
export function NewSemesterDialog({ cycles, onClose }: { cycles: RecruitingCycle[]; onClose: () => void }) {
  const router = useRouter()
  const pathname = usePathname()
  const searchParams = useSearchParams()
  const [, startTransition] = useTransition()

  function saved(cycle: RecruitingCycle) {
    onClose()
    startTransition(() => {
      router.push(cycleHref(pathname, searchParams, cycle.id))
      // The layout (semester list) is not re-rendered by a search-param navigation.
      router.refresh()
    })
  }

  return <CycleDialog mode="create" cycles={cycles} onClose={onClose} onSaved={saved} />
}
