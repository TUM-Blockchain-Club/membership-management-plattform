# Membership Management Platform

Next.js dashboard for TUM Blockchain Club membership operations.

## Stack

- Next.js App Router (16.4.x), React 19, TypeScript
- Node.js 22 (`.nvmrc`) and pnpm
- shadcn/ui components in `components/ui`, Tailwind CSS 4
- Supabase Auth, Postgres, and Storage

## Local Setup

Install dependencies:

```bash
pnpm install
```

Create `.env.local` with:

```env
NEXT_PUBLIC_SUPABASE_URL=
NEXT_PUBLIC_SUPABASE_ANON_KEY=
SUPABASE_SERVICE_ROLE_KEY=
DATABASE_URL=
```

Use `.env.example` as the complete local template. It also lists optional auth bypass,
performance profiling, benchmark, and NFT minting variables.

Run the dev server:

```bash
pnpm dev
```

Open `http://localhost:3000`.

The root route redirects authenticated users to `/home` and unauthenticated users to `/signin`.

## Common Commands

```bash
pnpm lint            # ESLint, including the file naming convention
pnpm exec tsc --noEmit
pnpm format          # Prettier (pnpm format:check in CI)
pnpm test            # test:node (node:test) + test:unit (Playwright)
pnpm build
```

Other test entry points:

- `pnpm test:db`: PostgreSQL integration tests (`tests/*-database.mjs`); needs PostgreSQL 17 binaries (`PG_BIN`) or `PG_TEST_DOCKER=true`.
- `pnpm test:demo`: Coffee Chats demo UI tests (`playwright.demo.config.ts`, see `docs/coffee-chats-demo.md`).
- `pnpm test:e2e:prod`: production Coffee Chats E2E; manual only, see `docs/maintenance/coffee-chats-production-e2e.md`.
- `pnpm lint:unused`: knip check for unused files and dependencies.

## Code Layout

- `app/(dashboard)/<feature>/`: a dashboard route and, in `_components/`, the UI, hooks and helpers that only this feature uses.
- `app/(dashboard)/_shell/`: the persistent dashboard shell (context, frame, controller, route map, data loaders).
- `app/api/<feature>/`: route handlers; each calls its feature's guard first.
- `components/ui/`: shadcn components. `components/dashboard/`: shared dashboard components. `components/shared/`: app-wide components.
- `lib/`: client-safe modules. `lib/server/`: server-only modules (each imports `server-only`).
- `public/images/{brand,nft}/`: served images. `scripts/`: maintenance scripts.
- `supabase/migrations/`: SQL scripts in apply order. `tests/`, `e2e/`: tests.

Naming, formatting and folder rules are listed in `AGENTS.md` and `docs/maintenance/codebase-cleanup-2026-12.md`.

## Database

The current Supabase schema is documented in `docs/database/schema.md`.

The SQL scripts live in `supabase/migrations/`, named `YYYY-MM-DD_NN_name.sql` in the order they were
applied. They are applied by hand (SQL editor); see `supabase/README.md` for which database each
targets and the order constraints.

## External Events

The one-off CSV importer (`scripts/import-external-events-csv.mjs`) was removed in December 2026; event admins create and edit external events on the Events page. Recover the script from git history if a bulk import is ever needed again.

The Events page defaults to future events plus events from the last seven days. The `Past Events` toggle reveals older stored events.

## Documentation

- `docs/README.md`: index of all documentation.
- `docs/database/schema.md`: canonical database schema overview.
- `docs/architecture/solana-membership-nfts.md`: membership NFT lifecycle, custody, privacy, and deployment.
- `docs/maintenance/`: implementation and maintenance notes.
- `docs/migration/`: shadcn/UI migration planning notes.
- `docs/archive/`: dated one-off notes kept for history.
- `AGENTS.md`: repo-specific instructions for future coding agents.
