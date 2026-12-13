'use client'

import type { ReactNode } from 'react'
import Link from 'next/link'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { Badge } from '@/components/ui/badge'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { cn } from '@/lib/utils'
import type { RecruitingCycle } from '@/lib/recruiting/types'
import { BookingLinkGate } from '../booking-link/BookingLinkGate'
import { PHASE_LABELS, selectCycle } from './selectCycle'

const NAV = [
  { href: '/recruiting', label: 'Applications' },
  { href: '/recruiting/review', label: 'Review' },
  { href: '/recruiting/dashboard', label: 'Dashboard' },
  { href: '/recruiting/questions', label: 'Questions' },
  { href: '/recruiting/templates', label: 'Templates' },
  { href: '/recruiting/settings', label: 'Settings', manageOnly: true },
] as const

export function RecruitingShell({
  cycles,
  canManageCycles,
  children,
}: {
  cycles: RecruitingCycle[]
  canManageCycles: boolean
  children: ReactNode
}) {
  const pathname = usePathname()
  const router = useRouter()
  const searchParams = useSearchParams()
  const selected = selectCycle(cycles, searchParams.get('cycle'))
  const cycleQuery = searchParams.get('cycle') ? `?cycle=${encodeURIComponent(searchParams.get('cycle')!)}` : ''

  function changeCycle(id: string) {
    const params = new URLSearchParams(searchParams.toString())
    params.set('cycle', id)
    // The open side panel belongs to the previous semester.
    params.delete('app')
    router.push(`${pathname}?${params.toString()}`)
  }

  const isActive = (href: string) => (href === '/recruiting' ? pathname === href : pathname === href || pathname.startsWith(`${href}/`))

  return (
    <section className="flex w-full min-w-0 flex-col gap-4">
      <header className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div className="flex min-w-0 flex-col gap-1">
          <h1 className="text-2xl font-semibold tracking-tight text-foreground sm:text-3xl">Recruiting</h1>
          <p className="text-sm text-muted-foreground">Screen applications, coordinate interviews and decide together.</p>
        </div>
        {cycles.length > 0 && selected && (
          <div className="flex items-center gap-2">
            <span className="text-sm text-muted-foreground" id="recruiting-semester-label">Semester</span>
            <Select value={selected.id} onValueChange={changeCycle}>
              <SelectTrigger aria-labelledby="recruiting-semester-label" className="min-w-52" data-testid="semester-select">
                <SelectValue />
              </SelectTrigger>
              <SelectContent align="end">
                {cycles.map((cycle) => (
                  <SelectItem key={cycle.id} value={cycle.id}>
                    {cycle.name}
                    <span className="text-xs text-muted-foreground">{PHASE_LABELS[cycle.phase]}</span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Badge variant="outline" className="hidden sm:inline-flex">{PHASE_LABELS[selected.phase]}</Badge>
          </div>
        )}
      </header>

      <nav aria-label="Recruiting" className="-mx-1 overflow-x-auto">
        <ul className="flex min-w-max gap-1 border-b border-border px-1">
          {NAV.filter((item) => !('manageOnly' in item) || canManageCycles).map((item) => (
            <li key={item.href}>
              <Link
                href={`${item.href}${cycleQuery}`}
                aria-current={isActive(item.href) ? 'page' : undefined}
                className={cn(
                  '-mb-px inline-flex h-9 items-center border-b-2 px-3 text-sm font-medium transition-colors duration-100',
                  isActive(item.href)
                    ? 'border-primary text-foreground'
                    : 'border-transparent text-muted-foreground hover:text-foreground',
                )}
              >
                {item.label}
              </Link>
            </li>
          ))}
        </ul>
      </nav>

      <BookingLinkGate>{children}</BookingLinkGate>
    </section>
  )
}
