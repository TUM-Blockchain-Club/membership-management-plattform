import type { ReactNode } from 'react'
import { LockIcon, WrenchIcon } from 'lucide-react'
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'

/** Full-page notice for the recruiting admin pages: no permission (403) or not set up (503). */
export function RecruitingNotice({
  kind,
  title,
  children,
  action,
}: {
  kind: 'forbidden' | 'unavailable'
  title: string
  children: ReactNode
  action?: ReactNode
}) {
  return (
    <Empty className="border border-dashed border-border bg-card/40">
      <EmptyHeader>
        <EmptyMedia variant="icon">{kind === 'forbidden' ? <LockIcon /> : <WrenchIcon />}</EmptyMedia>
        <EmptyTitle>{title}</EmptyTitle>
        <EmptyDescription>{children}</EmptyDescription>
      </EmptyHeader>
      {action ? <EmptyContent>{action}</EmptyContent> : null}
    </Empty>
  )
}
