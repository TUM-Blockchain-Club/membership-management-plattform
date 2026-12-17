# Performance audit — 2026-12-10

A full pass over loading, images, navigation, motion and the server request path of the member platform, following the `addyosmani/web-quality-skills` *performance* workflow: measure first, fix what the measurements point to, measure again.

## How it was measured

- **Lab only.** Field data (CrUX) is unavailable for an authenticated, low-traffic app and was not assumed. There is no production RUM yet (see proposal B6).
- Production builds (`pnpm build && pnpm start`) of `HEAD` (3953555) and of this branch, side by side, with the localhost-only `DEV_AUTH_BYPASS` as an active Core Member. The bypass skips Supabase Auth, so **the proxy change below is not reflected in these numbers**.
- Headless Chromium through `pnpm bench:pages:browser` (new, `scripts/bench-pages-browser.mjs`): cold browser cache, analytics blocked, one warm-up pass, then the **median of 3 navigations**.
  - *Desktop*: 1440×900, DPR 2, no throttling.
  - *Mobile*: 390×844, DPR 3, 4× CPU slowdown, 1.6 Mbit/s with 150 ms latency.
- "Content" is the time until the page's main content is in the DOM (member cards on `/members`).

## Results

| Page / profile | Signal | Before | After |
|---|---|---|---|
| `/members` desktop | Bytes transferred | **13,752 KB** | **658 KB** (−95%) |
| | Image requests / bytes | 131 / 13,217 KB | 26 / 145 KB |
| | CLS | 0.073 | **0** |
| | LCP (range) | 960 ms (940–1052) | 972 ms (924–996) |
| `/members` mobile | Image requests | 132, ~13 MB still downloading when the run ended | 12 / 86 KB |
| | CLS | 0.096 | **0** |
| | Content visible | 4,060 ms | 3,621 ms |
| | LCP | 1,540 ms* | 4,120 ms* |
| `/home` desktop / mobile | Bytes transferred | 827 / 826 KB | 435 / 445 KB |
| | CLS (mobile) | 0.096 | **0** |
| | LCP (mobile) | 1,552 ms | 1,376 ms |
| `/events` desktop / mobile | Bytes transferred | 1,011 / 1,006 KB | 529 / 587 KB |
| | CLS (mobile) | 0.096 | **0** |
| | LCP (mobile) | 4,124 ms | 3,580 ms |

\* *Not comparable.* Before, the mobile LCP element on `/members` was text, because none of the 13 MB of photos finished within the run; photos kept popping in long afterwards. After, the LCP element is a member photo that arrives right after the cards. The cards themselves appear sooner. The remaining ~3.6 s is the data waterfall described in proposal A1, not images.

## Measured causes and fixes

### 1. `/members` downloaded every member photo at full size (fixed)

- The V2 directory dropped the old virtualized list, so all 156 cards mounted at once.
- Radix `AvatarImage` preloads its source with `new Image()`, which **ignores `loading="lazy"`**. Every photo started downloading on open.
- Photos are stored at up to 800 px and older uploads are larger: the 147 photos in use total 13.7 MB (avg 95 KB, max 394 KB), but show at 24–150 px.

Fix:
- `AvatarLazyImage` (`components/ui/avatar.tsx`) renders a native lazy `<img>` over `AvatarFallback`. It fades in over 200 ms once decoded, instead of popping in, and handles cached images that finish before hydration.
- `lib/images.ts` sends public Supabase Storage URLs through `/_next/image` with 1x/2x `srcSet` sizes. `next.config.ts` allowlists only `/storage/v1/object/public/**` on the project's Supabase host. `minimumCacheTTL` is 31 days, which is safe because replaced uploads get a new `?t=` URL.
- Member cards use `content-visibility: auto` with an intrinsic size, so off-screen cards skip layout and paint.
- Applied to every member-photo avatar: sidebar, profile, home, editor, coffee chat partner, NFT approvals and the event-interest list. Event images on home and events (previously `unoptimized`) use the optimizer when they live in Supabase Storage. The blurred event backdrop now requests a 48 px copy.
- `NftRequestCard` appended `?v=${Date.now()}` to the avatar on **every render**, defeating all caching. Removed.

Cost note: Vercel bills image optimization per source-image transformation. About 150 photos × 2–3 widths, refreshed at most monthly, stays far below Hobby limits. Proposal A6 removes this dependency entirely.

### 2. Layout shift on every dashboard page (fixed)

The footer sat inside the viewport while route data loaded, then jumped down when content arrived (CLS 0.07–0.10). The content area now has `min-h-svh`, so the footer always starts below the fold. CLS is 0 on every measured page and profile.

### 3. Navigation felt like "blank, spinner, content" (improved)

- `(dashboard)/loading.tsx` and the route-data state showed a centred spinner. Both now use `DashboardPageSkeleton`, shaped like the page: title, toolbar and card grid. It stays invisible for the first 150 ms (`.delayed-reveal`), so fast navigations never flash a placeholder.
- Hovering or focusing a sidebar link now starts that tab's data request. Verified: hovering *Events* fired `/api/dashboard/data?resource=events` (1.7 s locally). The click then rendered from that response with no second request and no skeleton.

### 4. Whole-shell re-renders on every state change (reduced)

`useDashboardController` returns a new 90-key object on every render, and the shell passes it through context and props. Every keystroke in the member search re-rendered the sidebar, the topbar and every context consumer. `DashboardSidebar` and `DashboardTopbar` are now `memo`ised; their props are stable callbacks and primitives. The structural fix is proposal A2.

### 5. Auth round trip on every request (fixed in proxy; not measurable locally)

`proxy.ts` called `supabase.auth.getUser()`, a network call to Supabase Auth, on every page, RSC navigation and API request, before the route did its own `getUser()`. The project signs JWTs with ES256 (JWKS published), so the proxy now uses `auth.getClaims()`. It verifies locally against the cached JWKS and still refreshes expired sessions; this is Supabase's recommended middleware pattern. Pages and API routes are unchanged and keep authorizing with `getUser()` and RLS.

Trade-off: a signed-out session's access token still passes the proxy's *routing* check until it expires (≤1 h). Data access is unaffected, because every page and API route still calls `getUser()`.

### 6. Motion and interaction polish

- The default `Button` had **no hover state** on `<button>` elements; only `<a>` buttons changed colour. It now uses `hover:bg-primary/90`.
- `Button` and `Toggle` used `transition-all`, which animates layout properties such as width when labels change ("Save" → "Saving…"). They now use Tailwind's `transition`: colour, shadow, opacity and transform only.
- `prefers-reduced-motion` is now honoured globally (animations, transitions, smooth scrolling).
- Removed `backdrop-blur-md` from static cards that sit on a solid background: StatCard, Breakdowns, Attendance and NFT panels, and the per-card Yearbook badges. The blur was invisible but cost GPU compositing on scroll. Overlays and sticky bars keep theirs.
- Removed ~200 lines of dead CSS from `globals.css`: unused keyframes, `.btn-*`, `.text-gradient`, `.animate-*` and `.delay-*` classes, and a duplicate `text-balance` utility.

### 7. Smaller items

- `Geist_Mono` is used in a few admin views only and is no longer preloaded on every page.
- `WebVitalsReporter` is mounted only when `NEXT_PUBLIC_LOG_WEB_VITALS=true`, so production visitors don't register its observers.
- `optimizePackageImports` now includes `date-fns`.
- Removed the always-false `loading` flag from the dashboard controller.

## Remaining measured bottlenecks

1. **Client data waterfall** on Members/Events/Statistics/Attendance: HTML, then JS, then hydrate, then `fetch('/api/dashboard/data')`, then auth and DB, then render. On throttled mobile the cards appear at ~3.6 s, and most of that is this chain. Hover prefetch hides it for sidebar navigation, but not for direct loads.
2. **`/api/dashboard/data?resource=events` takes ~1.7 s locally.** It loads up to 500 events plus every registration and interest row, then counts them in JavaScript.
3. **JS per route is ~310–360 KB compressed** for the framework plus shared chunks. That is acceptable, but at the top of the skill's 300 KB budget. Lazy chunks are handled well already: libheif 3.2 MB, GrapesJS 965 KB, jsQR and canvas-confetti are all dynamically imported.

## Bigger changes, ranked

Ordered by impact per unit of effort. Items in group C are deliberately ambitious.

### A. High impact, weeks of work

| # | Change | Why | Effort |
|---|---|---|---|
| A1 | **Server-render route data with streaming.** Make `members/page.tsx` and `events/page.tsx` server components that start the query, stream it through `<Suspense>`, and seed the shell's resource cache. Or adopt SWR (already a dependency) with server fallback data. | Removes the full client waterfall (item 1 above). Expect ~1.5–2 s faster content on mobile direct loads. | M |
| A2 | **Split `useDashboardController`.** It is 560 lines with ~90 return keys, re-created every render and shared through one context. Move to per-domain hooks (members, events, editor, permissions) with their own contexts, or a selector store such as Zustand or `useSyncExternalStore`. Alternatively, enable the **React Compiler** (`reactCompiler: true` in Next 16) for automatic memoization across the app. | Typing, filtering and opening dialogs stop re-rendering the whole dashboard. INP improves on low-end phones. | M (compiler: S, but audit Rules-of-React violations first) |
| A3 | **Move event aggregation into Postgres.** Add a view or RPC that returns `current_registrations`, `is_registered`, `interest_count` and `is_interested` per event. Paginate or split past events. | Turns a 1.7 s, multi-thousand-row response into a single small query. | S |
| A4 | **Stop calling Supabase Auth on every server read.** About 20 server modules call `getUser()`. Use `getClaims()` for reads and keep `getUser()` for sensitive mutations. Put `member_id` and roles into the JWT with a Supabase *custom access token hook*, so the dashboard layout needs no `members_main` lookup and no 6 permission RPCs per entry. | Removes 1 auth round trip plus up to 7 DB round trips from every first load. | M |
| A5 | **Next 16 Cache Components / Partial Prerendering.** Prerender the dashboard shell (sidebar, topbar, skeletons) as static HTML at the edge, and stream the per-user parts. | Instant first paint of the frame on every route, independent of auth and DB latency. | L (requires moving `cookies()` reads behind Suspense) |
| A6 | **Pre-size photos at upload.** Member photos are cropped in the browser and uploaded as JPEG; generate 96/256/512 px WebP or AVIF variants at upload (the Yearbook already re-encodes server-side with `sharp`). Alternatively use Supabase Storage image transformations (Pro plan). Then drop the `/_next/image` dependency. | No first-request transform latency, no Vercel optimizer quota, and smaller originals. | S–M |
| A7 | **Store `members_main.Picture` as `text`** (or a storage path) instead of a `bytea` that holds a URL. The bytea is JSON-encoded as hex (2× size) and decoded character by character in `getPictureUrl` on every render. | Smaller payloads and simpler code. | S (migration + `docs/database/schema.md`) |
| A8 | **Client router cache.** Set `experimental.staleTimes.dynamic: 30` and make every mutation call `router.refresh()` or `revalidatePath`. Today coffee-chat preference saves do not, so this must come first. | Instant back-and-forth between tabs. | S after the audit |

### B. Quality, polish and engineering practice (done on this branch)

| # | What was done | Notes |
| --- | --- | --- |
| B1 | **Motion system.** Every Tailwind `transition*` now defaults to 150 ms on `--ease-standard` (`app/globals.css`), with 100 ms for feedback and 200 ms for overlays. `transition-all` is gone from the codebase and is now a lint error. Route changes crossfade the content area (100 ms out, 200 ms in with a 4 px rise) through React `<ViewTransition>` in `DashboardFrame`; the sidebar and top bar stay still. | Reduced-motion users get no view transitions. Browsers without the View Transitions API simply navigate. |
| B2 | **NFT card.** The page-wide pointer tilt, the endless levitation and the animated metallic gradient are removed. The card tilts only while hovered and resets on leave. The flip is 600 ms (was 850 ms). | Verified: no running animations on Home or NFT Status at rest. |
| B3 | **One headless UI library.** `components/ui/combobox.tsx` (Base UI) and `components/ui/questionnaire.tsx` (`@shadcn/react`) were not imported anywhere, so they and both libraries were removed. | Correction: the first version of this report said they were bundled. They were dead code, so there is no bundle change. |
| B4 | **Dead code.** Removed 16 unreferenced modules (two barrel files, the old `MemberCard`, `ProfileDisplay`, `Separators`, seven unused `*Tab.tsx` wrappers, `useMembersRows`, `MembersPerformanceProbe`), `@tanstack/react-virtual`, and unused `public/hero.webm` (3.2 MB) and `question-mark*.png`. The overscan and probe settings were removed from `.env.example`, `AGENTS.md` and docs. | Found by an import-graph scan from every route, API, script and test entry point. The unused `accordion` primitive stays. |
| B5 | **Photo uploads.** `uploadProfilePicture` rejects anything but JPEG, PNG or WebP under 5 MB. `supabase/migrations/2026-12-10_01_member_pictures_limits.sql` sets the same limits on the bucket. | **Not applied yet.** 250 unreferenced photos (61.9 MB) were **not deleted**: 112 are from the last 30 days, consistent with the Dec 8 photo rollouts that kept undo copies. The SQL file lists them for review. |
| B6 | **Real-user monitoring.** `WebVitalsReporter` sends final LCP, CLS and INP to the existing Plausible as a `Web Vitals` event with `metric`, `rating` and route-template props (no user data). `pnpm bench:pages:browser` fails when a page exceeds 1,500 KB total, 500 KB images, 400 KB JS or CLS 0.05. | Add the `Web Vitals` goal in Plausible to see it (`docs/plausible-tracking.md`). The benchmark is not in CI yet because it needs a running app with Supabase access. |
| B7 | **Fonts.** Kept `font-display: swap`: CLS is already 0 with next/font's size-adjusted fallback, and `optional` could show the system font on a first visit. The mono font no longer preloads. | A system font stack remains an option. |
| B8 | **Accessibility.** Keyboard focus is always visible: links, `summary` and custom buttons without their own ring get a 2 px primary outline. Loading regions set `aria-busy` and `role="status"`. | Components with their own `focus-visible:ring` keep it. |

### C. Platform-level moves (large, some deliberately ambitious)

| # | Change | Honest assessment |
|---|---|---|
| C1 | **Local-first sync** with Rocicorp Zero, ElectricSQL or Replicache on top of Postgres. The member directory, events and coffee chats live in a client-side store that syncs incrementally. | The biggest possible leap in *feel*: reads take 0 ms, every interaction is optimistic, and it works offline. It is also a large rewrite of the data layer and permissions model. Worth it if the platform keeps growing in features. |
| C2 | **Typed SQL instead of PostgREST chains** for server reads: Drizzle or Kysely over Supavisor, with joins and aggregates in one query. | Fewer round trips (today many pages make 3–7 sequential or parallel REST calls) and type-safe schemas. RLS stays if queries run as the user role. |
| C3 | **Rewriting in another framework or language** (SvelteKit, SolidStart, Qwik, or a Go/Rust backend). | **Not recommended.** Svelte or Solid would save roughly 40–60 KB of runtime JS, but none of the measured bottlenecks are CPU or framework overhead. They are network waterfalls, oversized images and over-rendering, all fixable in Next.js. A Go or Rust backend would not move numbers that Postgres and the Supabase round trips dominate. TypeScript end to end is the right language here. If "language" meant the UI language, a German/English toggle (`next-intl`) has no performance cost when its messages are loaded per route. |
| C4 | **Edge-rendered shell plus regional data.** Together with A5, put the static shell on the CDN edge and keep data functions in `dub1` next to Supabase (already the case). | Pays off only with A5. Vercel Hobby allows one function region, which is already correctly placed. |
| C5 | **Design-system rebuild with tokens** for colour, radius, elevation, motion and density, enforced by lint (no raw `white/5`, `blue-500/40` or ad-hoc gradients in feature code). | Today feature files mix shadcn tokens with dozens of hand-picked translucent colours and gradients. That, more than performance, is what reads as "vibe coded". |

## Verification

- `pnpm exec tsc --noEmit`, `pnpm lint`, `pnpm build`: pass.
- `pnpm test`: 67 node tests and 87 Playwright unit tests pass (also after the B changes).
- `pnpm bench:pages:browser` passes its budgets on the final build.
- Browser checks on the production build: `/members` renders sharp optimizer photos and lazy-loads further down (about 60 optimizer requests after scrolling 60% of the way, instead of 130 photos on open). Members without a photo keep their initials. Hover prefetch and the skeleton behave as described. No new console errors; the existing 401 from `/api/event-grants` under the dev bypass is unrelated.
- **Not verified:** real Supabase sign-in through the new proxy path (the bypass skips it), and production field metrics. Check sign-in, sign-out and an expired session on the Preview deployment before promoting.
