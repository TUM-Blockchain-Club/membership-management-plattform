'use client'

import { use, useEffect, useMemo, useState } from 'react'
import { DashboardContext } from '@/app/(dashboard)/_shell/DashboardContext'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { CHECKED_PLATFORMS, type CheckedPlatformId } from '@/lib/accessOverview'
import { ConnectionsCard } from '../ConnectionsCard'
import { ACTION_CATEGORIES, countPeople } from './accessViews'
import { MemberAccessTable } from './MemberAccessTable'
import { PlanChangesPanel } from './PlanChangesPanel'
import { PlatformDetailCard, type ProfileEditor } from './PlatformDetailCard'
import { PlatformSummaryCard } from './PlatformSummaryCard'
import { usePlatformAccess, type PlatformAccess } from './usePlatformAccess'

type View = 'platform' | 'member'

/** One sentence for screen readers: "checking" while anything runs, then the outcome. */
function describeOutcome(access: PlatformAccess) {
  const states = CHECKED_PLATFORMS.map(({ id }) => access.platforms[id])
  if (states.some((state) => state.loading)) return 'Checking platforms…'
  const failed = states.filter((state) => state.failure).length
  const needAction = states.filter((state) => {
    if (state.failure || state.data?.status !== 'checked') return false
    const counts = countPeople(state.data)
    return ACTION_CATEGORIES.some((category) => counts[category] > 0)
  }).length
  const parts = [
    needAction === 0
      ? 'no platform needs attention'
      : `${needAction} ${needAction === 1 ? 'platform needs' : 'platforms need'} attention`,
    ...(failed > 0 ? [`${failed} could not be checked`] : []),
  ]
  return `Checks finished: ${parts.join(', ')}.`
}

export function PlatformAccessSection() {
  const dashboard = use(DashboardContext)
  const access = usePlatformAccess()
  const [view, setView] = useState<View>('platform')

  const directory = dashboard?.membersDirectory
  const loadDirectory = directory?.load
  // Names and statuses for the member view, and the profile editor, come from the
  // same directory the Members page uses; it is not part of the access check.
  useEffect(() => {
    loadDirectory?.()
  }, [loadDirectory])

  const membersById = useMemo(
    () => new Map((directory?.members ?? []).map((member) => [member.id, member])),
    [directory?.members],
  )
  const editOther = dashboard?.handleEditOtherMember
  // Board tools gate the profile editor everywhere else too (Normal Member View hides it).
  const profiles: ProfileEditor | undefined =
    dashboard?.effectiveCanManageBoardTools && editOther
      ? {
          canEdit: (memberKey) => membersById.has(memberKey),
          open: (memberKey) => {
            const member = membersById.get(memberKey)
            if (member) void editOther(member)
          },
        }
      : undefined

  const openPlatform = (id: CheckedPlatformId) => {
    setView('platform')
    // After the view is shown: a click commits synchronously, so the card exists by the next frame.
    requestAnimationFrame(() => {
      const card = document.getElementById(`platform-${id}`)
      card?.scrollIntoView({
        behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
        block: 'start',
      })
      card?.focus({ preventScroll: true })
    })
  }

  return (
    <div className="flex flex-col gap-6">
      <p role="status" className="sr-only">
        {describeOutcome(access)}
      </p>
      <PlatformSummaryCard access={access} onOpen={openPlatform} />
      <ToggleGroup
        type="single"
        variant="outline"
        value={view}
        onValueChange={(value) => {
          if (value) setView(value as View)
        }}
        aria-label="Show results"
        className="self-start"
      >
        <ToggleGroupItem value="platform" className="px-3">
          By platform
        </ToggleGroupItem>
        <ToggleGroupItem value="member" className="px-3">
          By member
        </ToggleGroupItem>
      </ToggleGroup>
      {/* Both views stay mounted, so switching keeps searches and filters. */}
      <div hidden={view !== 'platform'} className="flex flex-col gap-6">
        {CHECKED_PLATFORMS.map(({ id, name }) => (
          <PlatformDetailCard
            key={id}
            id={id}
            name={name}
            state={access.platforms[id]}
            onRefresh={() => access.refresh(id)}
            profiles={profiles}
            planPanel={<PlanChangesPanel platformId={id} name={name} members={membersById} />}
          />
        ))}
        <ConnectionsCard state={access.connections} onRefresh={() => access.refresh('connections')} />
      </div>
      <div hidden={view !== 'member'}>
        <MemberAccessTable
          access={access}
          directory={{
            members: directory?.members ?? [],
            loaded: directory?.loaded ?? false,
            error: directory?.error ?? null,
            retry: directory?.retry ?? (() => {}),
          }}
          profiles={profiles}
        />
      </div>
    </div>
  )
}
