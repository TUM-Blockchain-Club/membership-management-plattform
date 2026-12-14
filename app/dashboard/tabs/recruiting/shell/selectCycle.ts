import type { RecruitingCycle } from '@/lib/recruiting/types'

/** Browser copy of `pickSelectedCycle` (server-only db.ts): requested, else the open one, else the latest. */
export function selectCycle(cycles: RecruitingCycle[], requested: string | null | undefined): RecruitingCycle | null {
  if (requested) {
    const match = cycles.find((cycle) => cycle.id === requested)
    if (match) return match
  }
  return cycles.find((cycle) => cycle.phase === 'open') ?? [...cycles].sort((a, b) => Date.parse(b.opens_at) - Date.parse(a.opens_at))[0] ?? null
}

export const PHASE_LABELS: Record<RecruitingCycle['phase'], string> = {
  upcoming: 'Upcoming',
  open: 'Open',
  screening: 'Screening',
  closed: 'Closed',
}

/** `pathname?…&cycle=<id>`: keeps the page and its view params, drops the open side panel (`app`). */
export function cycleHref(pathname: string, searchParams: { toString(): string }, cycleId: string): string {
  const params = new URLSearchParams(searchParams.toString())
  params.set('cycle', cycleId)
  // The open side panel belongs to the previous semester.
  params.delete('app')
  return `${pathname}?${params.toString()}`
}
