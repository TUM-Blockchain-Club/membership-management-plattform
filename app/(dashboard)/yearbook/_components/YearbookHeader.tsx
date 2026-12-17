'use client'

import Link from 'next/link'
import { use } from 'react'
import { usePathname } from 'next/navigation'
import { BookHeartIcon, ShieldCheckIcon } from 'lucide-react'
import { DashboardContext } from '@/app/(dashboard)/_shell/DashboardContext'
import { getDashboardTabForPathname, TAB_ROUTES } from '@/app/(dashboard)/_shell/routes'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

export function YearbookHeader() {
  const dashboard = use(DashboardContext)
  const pathname = usePathname()
  const isAdmin = getDashboardTabForPathname(pathname) === 'yearbook-admin'

  return (
    <div className="flex flex-col gap-4">
      <div className="flex max-w-3xl flex-col gap-1">
        <h1 className="text-2xl font-semibold tracking-tight text-foreground sm:text-3xl">Yearbook</h1>
        <p className="text-sm text-muted-foreground sm:text-base">
          {isAdmin
            ? 'Open and close the yearbook, moderate messages and export everything for print.'
            : 'As TUM Blockchain Club, we want to make this year memorable — that is why the Marketing department is organizing a yearbook.'}
        </p>
      </div>
      {dashboard?.showYearbookAdminTab && (
        <nav aria-label="Yearbook" className="flex flex-wrap gap-2">
          <Button
            variant={isAdmin ? 'ghost' : 'secondary'}
            size="sm"
            asChild
            className={cn(isAdmin && 'text-muted-foreground')}
          >
            <Link href={TAB_ROUTES.yearbook} aria-current={isAdmin ? undefined : 'page'}>
              <BookHeartIcon data-icon="inline-start" />
              Yearbook
            </Link>
          </Button>
          <Button
            variant={isAdmin ? 'secondary' : 'ghost'}
            size="sm"
            asChild
            className={cn(!isAdmin && 'text-muted-foreground')}
          >
            <Link href={TAB_ROUTES['yearbook-admin']} aria-current={isAdmin ? 'page' : undefined}>
              <ShieldCheckIcon data-icon="inline-start" />
              Admin
            </Link>
          </Button>
        </nav>
      )}
    </div>
  )
}
