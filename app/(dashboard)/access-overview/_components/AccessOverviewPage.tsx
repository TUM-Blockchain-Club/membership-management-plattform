'use client'

import { use, useState, useSyncExternalStore } from 'react'
import { KeyRoundIcon } from 'lucide-react'
import { DashboardContext } from '@/app/(dashboard)/_shell/DashboardContext'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { AdminAccessSection } from './AdminAccessSection'
import { ChangesSection } from './changes/ChangesSection'
import { PlatformAccessSection } from './platform/PlatformAccessSection'
import { AccessRulesSection } from './rules/AccessRulesSection'
import { showTab } from './showTab'

// Platform access, Rules and Changes share the Platform Access permission; Admin access has its own.
const TABS = [
  { value: 'platform-access', label: 'Platform access', section: 'platform' },
  { value: 'rules', label: 'Rules', section: 'platform' },
  { value: 'changes', label: 'Changes', section: 'platform' },
  { value: 'admin-access', label: 'Admin access', section: 'admin' },
] as const

// The tab lives in the URL hash, so links such as /admin-access → #admin-access open it.
const subscribeToHash = (onChange: () => void) => {
  window.addEventListener('hashchange', onChange)
  return () => window.removeEventListener('hashchange', onChange)
}
const readHash = () => decodeURIComponent(window.location.hash.slice(1))
// Unknown until hydration: no tab mounts before the hash is read, so opening
// #admin-access never starts the Platform access checks.
const readServerHash = () => null

export function AccessOverviewPage() {
  const dashboard = use(DashboardContext)
  const hash = useSyncExternalStore<string | null>(subscribeToHash, readHash, readServerHash)
  const [visitedTabs, setVisitedTabs] = useState<readonly string[]>([])
  if (dashboard?.showAccessOverviewTab !== true) return null

  const tabs = TABS.filter((tab) =>
    tab.section === 'admin' ? dashboard.showAdminAccess : dashboard.showPlatformAccess,
  )
  const activeTab = hash === null ? undefined : (tabs.find((tab) => tab.value === hash)?.value ?? tabs[0]?.value)
  if (activeTab && !visitedTabs.includes(activeTab)) setVisitedTabs([...visitedTabs, activeTab])
  // A tab mounts when first opened and then stays mounted while hidden, so returning to
  // Platform access does not scan every platform again.
  const keepMounted = (value: string) => ({
    forceMount: visitedTabs.includes(value) ? (true as const) : undefined,
    className: 'data-[state=inactive]:hidden',
  })

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-6">
      <h2 className="flex items-center gap-3 text-2xl font-semibold tracking-tight sm:text-3xl">
        <KeyRoundIcon className="size-7 text-primary" />
        Access Management
      </h2>
      <Tabs value={activeTab ?? ''} onValueChange={showTab} className="gap-6">
        {tabs.length > 1 && (
          <TabsList aria-label="Access Management sections">
            {tabs.map((tab) => (
              <TabsTrigger key={tab.value} value={tab.value} className="px-3">
                {tab.label}
              </TabsTrigger>
            ))}
          </TabsList>
        )}
        {dashboard.showPlatformAccess && (
          <TabsContent value="platform-access" {...keepMounted('platform-access')}>
            <section aria-labelledby="platform-access-heading" className="flex flex-col gap-6">
              <header className="flex flex-col gap-2">
                <h3 id="platform-access-heading" className="text-xl font-semibold tracking-tight">
                  Platform Access
                </h3>
                <p className="text-sm text-muted-foreground">
                  Compares who should have access to each platform with who has it now. Comparing only reads. Plan
                  changes records what a platform needs without changing it; a change runs only when a manager runs it
                  and the server allows writes.
                </p>
                <p className="text-sm text-muted-foreground">
                  Checks run when you open this tab. A result is reused for up to 2 minutes, so opening the tab again
                  does not ask every platform again; Refresh always asks. There is no automatic schedule yet.
                </p>
              </header>
              <PlatformAccessSection />
            </section>
          </TabsContent>
        )}
        {dashboard.showPlatformAccess && (
          <TabsContent value="rules" {...keepMounted('rules')}>
            <AccessRulesSection />
          </TabsContent>
        )}
        {dashboard.showPlatformAccess && (
          <TabsContent value="changes" {...keepMounted('changes')}>
            <ChangesSection />
          </TabsContent>
        )}
        {dashboard.showAdminAccess && (
          <TabsContent value="admin-access" {...keepMounted('admin-access')}>
            <AdminAccessSection />
          </TabsContent>
        )}
      </Tabs>
    </div>
  )
}
