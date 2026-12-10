# Dashboard loading and region

Vercel Functions run in `dub1` (Dublin), configured in `vercel.json` alongside the existing cron. This places application execution near the Supabase database in AWS `eu-west-1`. Vercel Hobby supports one selectable function region; multiple regions require a higher plan. Existing deployments retain their region until redeployed with this configuration. CDN ingress and routing middleware location can differ from function execution.

Reference: https://vercel.com/docs/functions/configuring-functions/region

## Request and navigation boundaries

- The persistent dashboard layout loads only the current member and navigation permissions. It no longer serializes the whole directory or event history into every initial page.
- `getRequestMember`, the server Supabase client, and `getSupabaseUser` use React request-scoped caching. Home and Coffee Chats share the identity/member read with the layout. These are not process-wide caches and never share authenticated data between users. Middleware and separate HTTP/API requests still perform their own authentication.
- The current member's Special Access result is reused for their profile. Five independent navigation permission checks run concurrently, preserving their existing database authority.
- Home queries only the next two non-ended events and does not load event registrations or interest rosters. Its event summary runs concurrently with the Coffee Chat summary.
- Members, Statistics and Attendance load the directory on demand. Events loads its full listing on demand. `/api/dashboard/data` verifies the current user/member, permits only these two named resources, and uses the user-scoped Supabase client/RLS. The existing localhost-only profiling bypass remains available.
- Loaded collections belong to the mounted dashboard shell and are reused across tabs. Mutations update these collections. Leaving the shell discards them. Failed requests show an explicit retry action; leaving a loading tab aborts its request. Profile edits before directory loading do not mark an empty directory as loaded.
- Hovering or focusing a sidebar link starts that tab's collection request (`prefetchTabData` → `useDashboardResource().prefetch`), so Members/Events data is usually in flight or loaded before the click. The prefetched state stays in the mounted shell like any other loaded collection.
- `proxy.ts` verifies the session with `auth.getClaims()` (local ES256 JWKS verification, refreshing an expired session) instead of a Supabase Auth round trip per request. It only routes; pages and API routes keep authorizing with `getUser()` and RLS.
- While route data loads, the frame shows `DashboardPageSkeleton` (revealed after 150 ms) and keeps the content area at least one viewport tall so the footer cannot shift.
- Sidebar destinations use Next.js Links composed with Radix SidebarMenuButton. Next.js performs its default route prefetching; dynamic routes can prefetch the layout/loading boundary without eagerly fetching every collection. Mobile navigation closes the drawer; modified clicks retain native link behavior.

## Verification

`pnpm test:dashboard` checks resource validation, authentication, user-scoped reads, private response caching, no eager collections in the shell, reuse of Special Access and the bounded Home query. Existing lint, type checks, build and full test suite remain required.

Browser checks should cover Home → Members → Events → Members, direct entry to collection routes, failed loads/retry, and a persistent sidebar without document reloads. Performance conclusions require authenticated navigation timing on the deployed preview; local bypass tests validate behavior but do not measure production authentication latency.

The Home and NFT status collectible tilts toward the pointer only while it is
hovered (up to 8°/11°, with a moving spotlight) and resets when the pointer
leaves. It does not track the pointer across the page and has no idle
animation; the earlier page-wide tilt, levitation and animated metallic
gradient were removed on 2026-12-10 as distracting and as a continuous paint
cost. Clicking or pressing Enter flips it (600 ms); Escape flips it back.
Touch and reduced-motion users get no tilt.
