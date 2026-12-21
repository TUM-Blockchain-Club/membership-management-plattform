'use client'

import { useState } from 'react'
import { MoreHorizontalIcon, PlusIcon, UsersIcon } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/utils'
import type { RecruitingSavedViewRow } from '@/lib/recruiting/types'
import { SaveViewDialog } from './SaveViewDialog'
import { BUILTIN_VIEWS } from './viewState'
import type { useViewState } from './useViewState'

type Views = ReturnType<typeof useViewState>

function Tab({ active, onClick, children, testId }: { active: boolean; onClick: () => void; children: React.ReactNode; testId?: string }) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={active}
      data-testid={testId}
      onClick={onClick}
      className={cn(
        'inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md px-2.5 text-sm transition-colors duration-100',
        active ? 'bg-secondary font-medium text-foreground' : 'text-muted-foreground hover:bg-muted/60 hover:text-foreground',
      )}
    >
      {children}
    </button>
  )
}

export function ViewTabs({ views, viewerId }: { views: Views; viewerId: number }) {
  const [dialog, setDialog] = useState<null | { mode: 'create' } | { mode: 'edit'; view: RecruitingSavedViewRow }>(null)

  async function remove(view: RecruitingSavedViewRow) {
    if (!window.confirm(`Delete the view “${view.name}”?`)) return
    try {
      await views.deleteView(view.id)
      toast.success('View deleted.')
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'The view could not be deleted.')
    }
  }

  return (
    <div className="flex min-w-0 items-center gap-2">
      <div role="tablist" aria-label="Views" className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto pb-0.5">
        {BUILTIN_VIEWS.map((view) => (
          <Tab key={view.id} testId={`view-tab-${view.id}`} active={views.viewId === view.id} onClick={() => views.selectView(view.id)}>{view.name}</Tab>
        ))}
        {views.savedViews.length > 0 && <span className="mx-1 h-5 w-px shrink-0 bg-border" aria-hidden />}
        {views.savedViews.map((view) => (
          <span key={view.id} className="flex shrink-0 items-center">
            <Tab testId={`view-tab-saved`} active={views.viewId === view.id} onClick={() => views.selectView(view.id)}>
              {view.shared && <UsersIcon className="size-3.5" aria-label="Shared" />}
              {view.name}
            </Tab>
            {view.owner_member_id === viewerId && views.viewId === view.id && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="ghost" size="icon-xs" aria-label={`Options for ${view.name}`}><MoreHorizontalIcon /></Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start">
                  <DropdownMenuItem onSelect={() => setDialog({ mode: 'edit', view })}>Rename or share…</DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem variant="destructive" onSelect={() => void remove(view)}>Delete view</DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </span>
        ))}
      </div>
      <Button variant="ghost" size="sm" className="shrink-0" onClick={() => setDialog({ mode: 'create' })} data-testid="save-view">
        <PlusIcon data-icon="inline-start" /><span className="hidden sm:inline">Save view</span><span className="sm:hidden">Save</span>
      </Button>
      {dialog && (
        <SaveViewDialog
          key={dialog.mode === 'edit' ? dialog.view.id : 'create'}
          open
          onOpenChange={(open) => { if (!open) setDialog(null) }}
          title={dialog.mode === 'create' ? 'Save as a new view' : 'Edit view'}
          submitLabel={dialog.mode === 'create' ? 'Save view' : 'Save'}
          initialName={dialog.mode === 'edit' ? dialog.view.name : ''}
          initialShared={dialog.mode === 'edit' ? dialog.view.shared : false}
          onSubmit={async (name, shared) => {
            if (dialog.mode === 'create') await views.createView(name, shared)
            else await views.updateView(dialog.view.id, { name, shared })
            toast.success('View saved.')
          }}
        />
      )}
    </div>
  )
}
