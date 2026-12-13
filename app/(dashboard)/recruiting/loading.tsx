import { Skeleton } from '@/components/ui/skeleton'

export default function RecruitingLoading() {
  return (
    <div className="flex flex-col gap-3" role="status" aria-busy="true" aria-label="Loading recruiting">
      <div className="flex gap-2">
        {Array.from({ length: 5 }, (_, index) => <Skeleton key={index} className="h-8 w-24" />)}
      </div>
      <Skeleton className="h-9 w-full" />
      <div className="overflow-hidden rounded-xl ring-1 ring-border">
        {Array.from({ length: 10 }, (_, index) => <Skeleton key={index} className="h-10 w-full rounded-none border-b border-border/40" />)}
      </div>
    </div>
  )
}
