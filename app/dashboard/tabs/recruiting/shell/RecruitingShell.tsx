'use client'

import { use, useState, type ReactNode } from 'react'
import Link from 'next/link'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { PlusIcon } from 'lucide-react'
import { DashboardContext } from '@/app/dashboard/DashboardContext'
import { Select, SelectContent, SelectItem, SelectSeparator, SelectTrigger, SelectValue } from '@/components/ui/select'
import { cn } from '@/lib/utils'
import type { RecruitingCycle } from '@/lib/recruiting/types'
import { BookingLinkGate } from '../booking-link/BookingLinkGate'
import { NewSemesterDialog } from '../cycles/NewSemesterDialog'
import { cycleHref, PHASE_LABELS, selectCycle } from './selectCycle'

/** Select value of the "New semester" entry; never a cycle id (those match RECRUITING_CYCLE_ID_PATTERN). */
const NEW_SEMESTER_VALUE = '__new_semester__'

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
  /** Real `manage_cycles` capability (every Board Member); Normal Member View hides "New semester" on top of it. */
  canManageCycles: boolean
  children: ReactNode
}) {
  const pathname = usePathname()
  const router = useRouter()
  const searchParams = useSearchParams()
  const dashboard = use(DashboardContext)
  const [creating, setCreating] = useState(false)
  const selected = selectCycle(cycles, searchParams.get('cycle'))
  const cycleQuery = searchParams.get('cycle') ? `?cycle=${encodeURIComponent(searchParams.get('cycle')!)}` : ''
  // Board tool: hidden in Normal Member View like the other board controls (AGENTS.md).
  const showNewSemester = canManageCycles && !dashboard?.forceMemberView

  function changeCycle(value: string) {
    if (value === NEW_SEMESTER_VALUE) {
      setCreating(true)
      return
    }
    router.push(cycleHref(pathname, searchParams, value))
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
          <div className="flex w-full min-w-0 items-center gap-2 sm:w-auto">
            <span className="shrink-0 text-sm text-muted-foreground" id="recruiting-semester-label">Semester</span>
            <Select value={selected.id} onValueChange={changeCycle}>
              <SelectTrigger aria-labelledby="recruiting-semester-label" className="min-w-0 flex-1 sm:min-w-52 sm:flex-none" data-testid="semester-select">
                <SelectValue />
              </SelectTrigger>
              <SelectContent align="end">
                {cycles.map((cycle) => (
                  <SelectItem key={cycle.id} value={cycle.id}>
                    {cycle.name}
                    <span className="text-xs text-muted-foreground">{PHASE_LABELS[cycle.phase]}</span>
                  </SelectItem>
                ))}
                {showNewSemester && (
                  <>
                    <SelectSeparator />
                    <SelectItem value={NEW_SEMESTER_VALUE} data-testid="new-semester-option">
                      <PlusIcon />
                      New semester
                    </SelectItem>
                  </>
                )}
              </SelectContent>
            </Select>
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

      {creating && <NewSemesterDialog cycles={cycles} onClose={() => setCreating(false)} />}
    </section>
  )
}
