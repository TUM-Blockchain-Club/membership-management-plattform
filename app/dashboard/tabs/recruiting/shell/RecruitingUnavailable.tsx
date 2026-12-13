import { AlertCircleIcon } from 'lucide-react'
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'

export function RecruitingUnavailable({ message }: { message?: string }) {
  return (
    <Empty className="border border-dashed border-border bg-card/40">
      <EmptyHeader>
        <EmptyMedia variant="icon"><AlertCircleIcon /></EmptyMedia>
        <EmptyTitle>Recruiting is not available</EmptyTitle>
        <EmptyDescription>{message ?? "Recruiting isn't set up on this server yet. Contact the IT team."}</EmptyDescription>
      </EmptyHeader>
    </Empty>
  )
}
