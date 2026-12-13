import { Skeleton } from '@/components/ui/skeleton'

/** Layout-matching placeholder for the dashboard while the server renders it. */
export function DashboardSkeleton() {
  return (
    <div className="delayed-reveal flex flex-col gap-6" aria-busy="true" aria-label="Loading the recruiting dashboard">
      <Skeleton className="h-4 w-64" />
      <div className="flex flex-col gap-3">
        <Skeleton className="h-6 w-40" />
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 2xl:grid-cols-3">
          {Array.from({ length: 3 }, (_, index) => <Skeleton key={index} className="h-44 rounded-lg" />)}
        </div>
      </div>
      <div className="flex flex-col gap-3">
        <Skeleton className="h-6 w-32" />
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          {Array.from({ length: 8 }, (_, index) => <Skeleton key={index} className="h-[5.25rem] rounded-xl" />)}
        </div>
      </div>
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        {Array.from({ length: 4 }, (_, index) => <Skeleton key={index} className="h-80 rounded-xl" />)}
      </div>
    </div>
  )
}
