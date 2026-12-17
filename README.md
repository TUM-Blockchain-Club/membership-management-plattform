# Membership Management Platform

Next.js dashboard for TUM Blockchain Club membership operations.

## Stack

- Next.js App Router
- React
- TypeScript
- pnpm
- shadcn/ui components in `components/ui`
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
pnpm test
pnpm exec tsc --noEmit
pnpm lint
pnpm build
```

## Database

The current Supabase schema is documented in:

- `docs/database/schema.md`

Supabase SQL scripts live in:

- `supabase/migrations/2026-05-27_01_events_external_metadata.sql`
- `supabase/migrations/2026-05-27_02_event_interest.sql`
- `supabase/migrations/2026-04-21_01_nft_requests.sql`

Supabase operational notes live in:

- `supabase/README.md`

## External Events

The one-off CSV importer (`scripts/import-external-events-csv.mjs`) was removed in December 2026; event admins create and edit external events on the Events page. Recover the script from git history if a bulk import is ever needed again.

The Events page defaults to future events plus events from the last seven days. The `Past Events` toggle reveals older stored events.

## Documentation

- `docs/database/schema.md`: canonical database schema overview.
- `docs/architecture/solana-membership-nfts.md`: membership NFT lifecycle, custody, privacy, and deployment.
- `docs/maintenance/`: implementation and maintenance notes.
- `docs/migration/`: shadcn/UI migration planning notes.
- `AGENTS.md`: repo-specific instructions for future coding agents.
