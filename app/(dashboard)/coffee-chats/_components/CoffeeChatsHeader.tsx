'use client'

import Link from 'next/link'
import { use } from 'react'
import { usePathname } from 'next/navigation'
import { ImagesIcon, Settings2Icon, ShieldCheckIcon, SparklesIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DashboardContext } from '@/app/(dashboard)/_shell/DashboardContext'
import { getDashboardTabForPathname, TAB_ROUTES } from '@/app/(dashboard)/_shell/routes'
import { cn } from '@/lib/utils'

const MEMBER_ITEMS = [
  { href: TAB_ROUTES['coffee-chats'], label: 'Current round', icon: SparklesIcon },
  { href: '/coffee-chats/setup', label: 'Preferences', icon: Settings2Icon },
  { href: '/coffee-chats/gallery', label: 'Gallery', icon: ImagesIcon },
] as const

const ADMIN_ITEM = { href: TAB_ROUTES['coffee-chats-admin'], label: 'Admin', icon: ShieldCheckIcon }

export function CoffeeChatsHeader({ demoMode }: { demoMode: boolean }) {
  const dashboard = use(DashboardContext)
  const pathname = usePathname()
  const isAdmin = getDashboardTabForPathname(pathname) === 'coffee-chats-admin'
  const items = dashboard?.canManageCoffeeChats ? [...MEMBER_ITEMS, ADMIN_ITEM] : MEMBER_ITEMS

  return (
    <div className="flex flex-col gap-4">
      <div className="flex max-w-3xl flex-col gap-1">
        <h2 className="text-2xl font-semibold tracking-tight text-foreground sm:text-3xl">Coffee Chats</h2>
        {demoMode && <p className="text-xs font-medium text-amber-400">Demo mode · fake review data</p>}
        <p className="text-sm text-muted-foreground sm:text-base">
          {isAdmin
            ? 'Manage rounds and pairings.'
            : 'Meet one member each month over coffee and keep the club connected.'}
        </p>
      </div>
      <nav aria-label="Coffee Chats" className="flex flex-wrap gap-2">
        {items.map(({ href, label, icon: Icon }) => {
          const isActive =
            href === ADMIN_ITEM.href
              ? isAdmin
              : pathname === href ||
                (href === TAB_ROUTES['coffee-chats'] &&
                  (pathname === '/coffee-chats/join' || pathname === '/coffee-chats/my-match'))

          return (
            <Button
              key={href}
              variant={isActive ? 'secondary' : 'ghost'}
              size="sm"
              asChild
              className={cn(!isActive && 'text-muted-foreground')}
            >
              <Link href={href} aria-current={isActive ? 'page' : undefined}>
                <Icon data-icon="inline-start" />
                {label}
              </Link>
            </Button>
          )
        })}
      </nav>
    </div>
  )
}
