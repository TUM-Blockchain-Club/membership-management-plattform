import { Skeleton } from '@/components/ui/skeleton'

export default function YearbookLoading() {
  return (
    <div className="flex flex-col gap-6" role="status" aria-busy="true" aria-label="Loading the yearbook">
      <Skeleton className="h-8 w-56 max-w-full" />
      <div className="@container">
        <div className="grid grid-cols-2 gap-3 @md:grid-cols-3 @2xl:grid-cols-4 @4xl:grid-cols-5">
          {Array.from({ length: 10 }, (_, index) => (
            <div key={index} className="overflow-hidden rounded-xl bg-card ring-1 ring-border">
              <Skeleton className="aspect-square w-full rounded-none" />
              <div className="space-y-2 p-2.5">
                <Skeleton className="h-4 w-3/4" />
                <Skeleton className="h-3 w-1/2" />
                <Skeleton className="h-5 w-16 rounded-full" />
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
