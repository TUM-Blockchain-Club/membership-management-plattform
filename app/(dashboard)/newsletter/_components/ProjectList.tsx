'use client'

import {
FilePlus2Icon,Trash2Icon
} from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
Empty,
EmptyDescription,
EmptyHeader,
EmptyMedia,
EmptyTitle,
} from '@/components/ui/empty'
import { Spinner } from '@/components/ui/spinner'
import type { NewsletterProject } from './types'
import 'grapesjs/dist/css/grapes.min.css'
import './grapesDark.css'
import { formatUpdatedAt } from './newsletterFormat'


export function ProjectList({
  currentProjectId,
  loading,
  projects,
  onDelete,
  onLoad,
}: {
  currentProjectId: string | null
  loading: boolean
  projects: NewsletterProject[]
  onDelete: (project: NewsletterProject) => void
  onLoad: (project: NewsletterProject) => void
}) {
  if (loading) {
    return (
      <div className="flex items-center gap-2 text-sm text-muted-foreground">
        <Spinner />
        Loading projects
      </div>
    )
  }

  if (projects.length === 0) {
    return (
      <Empty className="min-h-32">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <FilePlus2Icon />
          </EmptyMedia>
          <EmptyTitle>No saved projects</EmptyTitle>
          <EmptyDescription>Save the current campaign to keep it here.</EmptyDescription>
        </EmptyHeader>
      </Empty>
    )
  }

  return (
    <div className="flex flex-col gap-2">
      {projects.map((project) => (
        <div key={project.id} className="rounded-lg border bg-muted/20 p-3">
          <div className="flex items-start justify-between gap-2">
            <Button
              type="button"
              variant="ghost"
              className="h-auto min-w-0 flex-1 justify-start px-2 py-1 text-left"
              onClick={() => onLoad(project)}
            >
              <span className="min-w-0">
                <span className="block truncate text-sm font-medium">{project.name}</span>
                <span className="block text-xs text-muted-foreground">{formatUpdatedAt(project.updated_at)}</span>
              </span>
            </Button>
            <div className="flex shrink-0 items-center gap-1">
              {currentProjectId === project.id && <Badge variant="secondary">Open</Badge>}
              <Button type="button" variant="ghost" size="icon-sm" onClick={() => onDelete(project)}>
                <Trash2Icon />
                <span className="sr-only">Delete project</span>
              </Button>
            </div>
          </div>
        </div>
      ))}
    </div>
  )
}
