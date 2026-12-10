import { DashboardPageSkeleton } from '@/app/components/dashboard/DashboardPageSkeleton'

// Shown as the Suspense fallback while the page chunk streams in.
// The persistent DashboardShell (header + nav) stays mounted around this.
export default function Loading() {
  return <DashboardPageSkeleton />
}
