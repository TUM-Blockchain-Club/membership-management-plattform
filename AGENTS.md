# Repository Instructions

- Use `pnpm` for all Node.js commands.
- `Prod` is the production branch; `main` feeds Preview. After a production merge, merge `Prod` into `main` so Preview contains all released changes. Preserve Preview-only work; never promote `main` into `Prod` automatically.
- Board tool permissions live in `lib/member-permissions.ts`. Use the controller's effective board-tool permission for dashboard admin controls so Normal Member View hides them. NFT API authorization and dashboard visibility must use the same NFT permission predicate; data and storage operations remain server-side.
- Keep migration and implementation notes in Markdown under `docs/`, especially `docs/migration/` for shadcn migration work.
- Prefer sustainable component structure over one-off compatibility fallbacks. If a fallback seems necessary, document the tradeoff before implementing it.
- For shadcn work, use the project components under `components/ui/` and keep feature-level composition near the route or tab that owns it.
- Keep `@import "shadcn/tailwind.css"` in `app/globals.css`. The `radix-nova` components' `data-open:`, `data-checked:`, `data-horizontal:`, etc. variants only match Radix's `data-state`/`data-orientation` through it; see `docs/migration/shadcn-state-variants.md`.
- Size `DialogContent` with unprefixed `max-w-*`/`max-h-*` classes (not `sm:max-w-*`); the base dialog keeps a viewport margin, caps height and scrolls. Long dialogs keep their primary action in a non-scrolling footer.
- Run `pnpm lint`, `pnpm exec tsc --noEmit`, and `pnpm build` before handing off UI migration steps.
- Run `pnpm test` for the complete local test suite. Production Coffee Chats E2E is manual-only through the protected `production-e2e` GitHub environment; never place its credentials in local or committed files.
- Do not commit `.env.local` or other local secret files.
- For local performance profiling, use the server-only `DEV_AUTH_BYPASS=true` with `DEV_AUTH_BYPASS_MEMBER_ID=<members_main.id>`. It is guarded to localhost/127.0.0.1.
- Use `NEXT_PUBLIC_LOG_WEB_VITALS=true` and `PERF_LOG_SERVER=true` for local profiling, and `pnpm bench:pages:browser` for cold-cache lab numbers with budgets. Use `NEXT_PUBLIC_DASHBOARD_BACKGROUND_ANIMATION=false` when isolating idle CPU/paint cost from dashboard background animations.
- The member directory is not virtualized: member cards use `content-visibility: auto` and photos load lazily. Keep it that way, or virtualize again, before the directory grows past a few hundred members.
- Do not reintroduce route-wide member avatar preloading on `/members`; the fixed CPU regression came from loading far more avatar resources than mounted virtualized cards.
- Motion follows the tokens in `app/globals.css`: Tailwind `transition` defaults to 150ms on `--ease-standard`; use 100ms for hover/press feedback and 200ms for overlays, never `transition-all` (lint error), no idle or page-wide animation. Route changes crossfade through React `<ViewTransition>` in `DashboardFrame`.
- Render member photos with `AvatarLazyImage` from `components/ui/avatar.tsx`, not Radix `AvatarImage`: Radix preloads every source eagerly with `new Image()`, ignoring `loading="lazy"`. Public Supabase Storage images go through the Next.js image optimizer via `lib/images.ts`; see `docs/maintenance/performance-audit-2026-12-10.md`.
- Events are split into `internal` and `external` rows via `events.event_kind`. Apply `supabase/events_external_metadata.sql` before deploying event UI changes that select external-event metadata columns.
- Link redirect analytics are sourced from `link_redirect_definitions` and `link_redirect_clicks`. Keep the `/link-analytics` page board-only server-side and do not send raw click rows to the client. Apply `supabase/link_redirect_assets.sql` before deploying changes that select link display labels, hardcoded/soft status fields, or uploaded link images. Link images live in the private `link-redirect-images` bucket and should be served through the guarded app API, not as public storage URLs.
- Newsletter campaigns use GrapesJS in the guarded `/newsletter` dashboard tab, Mailgun server-side API routes, `newsletter_projects`, `newsletter_deliveries`, `newsletter_delivery_events`, and the public `newsletter-assets` Supabase Storage bucket. Apply `supabase/newsletter_projects.sql` before deploying newsletter UI/API changes. The active Mailgun domain is `mg.tum-blockchain.com` with `MAILGUN_REGION=eu`; do not use `newsletter.tum-blockchain.com` as the Mailgun API domain.
- Coffee Chats live under `/coffee-chats` inside the shared `(dashboard)` route group, use `cc_rounds`, `cc_signups`, `cc_pairs`, and the private `coffee-chat-selfies` bucket. Keep the dashboard shell persistent and derive one current-round action instead of adding a standalone feature shell. Apply `supabase/coffee_chats.sql` before deployment. Keep pairing commits atomic through `commit_coffee_chat_pairing`, validate selfie bytes server-side, require explicit meeting/selfie mutation intents, and serve selfies only through short-lived signed URLs.
- Coffee Chats production E2E may update and restore one dedicated test member's interests. Keep round creation, pairing, closing, and deletion out of automated production tests.
- Native Gmail signature updates live under `/email-signature`, use the existing Supabase Google OAuth client with the `gmail.settings.basic` scope, and call Gmail only from `lib/email-signature/gmail.ts`. Keep provider tokens ephemeral and never fall back to a Gmail alias that does not match the signed-in platform email. See `docs/maintenance/email-signature-integration.md`.
- The Yearbook lives under `/yearbook` in the shared `(dashboard)` route group with its admin at `/yearbook/admin` and a standalone print view at `/print/yearbook/[editionId]`. It uses server-only `yb_editions`, `yb_participants`, `yb_entries` and the private `yearbook-photos` bucket. Apply `supabase/yearbook.sql` before deployment. Keep all yearbook table access in the guarded `/api/yearbook/*` routes and `lib/server/yearbook.ts`, re-encode photos server-side, serve them only through signed URLs, and export only messages where both author and subject joined.
- `docs/database/schema.md` is the canonical database schema overview. Update it when changing Supabase tables, columns, policies, functions, storage buckets, or import workflows.
- Solana membership NFTs use Metaplex Core and the lifecycle documented in `docs/architecture/solana-membership-nfts.md`. Keep signer code server-only, source portraits private, public metadata versioned, and every chain mutation represented in `nft_chain_operations`.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
