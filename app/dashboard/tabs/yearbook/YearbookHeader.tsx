'use client'

import { usePathname } from 'next/navigation'
import { getDashboardTabForPathname } from '@/app/dashboard/lib/routes'

export function YearbookHeader() {
  const pathname = usePathname()
  const isAdmin = getDashboardTabForPathname(pathname) === 'yearbook-admin'

  return (
    <div className="flex max-w-3xl flex-col gap-1">
      <h1 className="text-2xl font-semibold tracking-tight text-foreground sm:text-3xl">
        {isAdmin ? 'Yearbook Admin' : 'Yearbook'}
      </h1>
      <p className="text-sm text-muted-foreground sm:text-base">
        {isAdmin
          ? 'Open and close the yearbook, moderate messages and export everything for print.'
          : 'As TUM Blockchain Club, we want to make this year memorable — that is why the Marketing department is organizing a yearbook.'}
      </p>
    </div>
  )
}
