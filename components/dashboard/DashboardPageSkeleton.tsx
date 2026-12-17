import { Skeleton } from '@/components/ui/skeleton'

/**
 * Placeholder in the shape of a dashboard page: title, toolbar and a card grid.
 * Replaces the centred spinner, which made every tab switch jump from an empty
 * screen to full content. `delayed-reveal` keeps it invisible for the first
 * 150 ms, so fast navigations never flash a placeholder.
 */
export function DashboardPageSkeleton({ label = 'Loading page' }: { label?: string }) {
  return (
    <div className="delayed-reveal flex flex-col" role="status" aria-busy="true" aria-label={label}>
      <Skeleton className="h-6 w-40" />
      <Skeleton className="mt-2 h-4 w-24" />
      <div className="mt-6 mb-8 flex flex-wrap gap-2">
        <Skeleton className="h-8 w-48" />
        <Skeleton className="h-8 w-36" />
        <Skeleton className="h-8 w-44" />
      </div>
      <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,360px),1fr))] gap-3">
        {Array.from({ length: 6 }, (_, index) => (
          <div
            key={index}
            className="grid min-h-44 grid-cols-[34%_minmax(0,1fr)] rounded-xl bg-card ring-1 ring-border"
          >
            <div className="flex items-center justify-center py-4 pl-4">
              <Skeleton className="aspect-square w-full rounded-full" />
            </div>
            <div className="flex flex-col gap-2 p-4">
              <Skeleton className="h-4 w-3/4" />
              <Skeleton className="h-3 w-1/2" />
              <Skeleton className="mt-auto h-6 w-2/3" />
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}
