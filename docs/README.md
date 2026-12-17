# Documentation

Start with [`AGENTS.md`](../AGENTS.md) for the rules every change must follow and
[maintenance/codebase-cleanup-2026-12.md](maintenance/codebase-cleanup-2026-12.md) for the code layout and naming conventions.

## Architecture

How features work and why they are built that way.

- [Platform access tab](architecture/access-platform-overview.md)
- [Access provisioning write path (Steps 4 and 5)](architecture/access-provisioning-write-path.md)
- [Access rulebook editor (Rules tab)](architecture/access-rulebook-editor.md)
- [Scoped administration](architecture/admin-access.md)
- [Attendance QR check-in](architecture/attendance.md)
- [Dashboard loading and region](architecture/dashboard-loading.md)
- [Event Grants retirement](architecture/event-grants.md)
- [IT Infrastructure Access Automation & Key Management Architecture](architecture/it-infrastructure-access-automation.md)
- [Joiner funnel integration](architecture/joiner-funnel-integration.md)
- [Member picture wall](architecture/member-picture-wall.md)
- [Solana Membership NFTs](architecture/solana-membership-nfts.md)
- [Yearbook](architecture/yearbook.md)

## Database

The canonical schema overview; update it with every schema change. SQL lives in `supabase/migrations/`.

- [Database Schema](database/schema.md)

## Maintenance

Current operating notes, runbooks and implementation decisions.

- [Board tool permissions](maintenance/board-tool-permissions.md)
- [Codebase cleanup (December 2026)](maintenance/codebase-cleanup-2026-12.md)
- [Coffee Chats integration](maintenance/coffee-chats-integration.md)
- [Coffee Chats production E2E](maintenance/coffee-chats-production-e2e.md)
- [Coffee Chats production integration](maintenance/coffee-chats-production-scope.md)
- [Native Gmail signature integration](maintenance/email-signature-integration.md)
- [External Events Migration](maintenance/external-events-migration.md)
- [Favicon Source](maintenance/favicon-source.md)
- [Link Analytics Dashboard](maintenance/link-analytics-dashboard.md)
- [Local Performance Benchmarking](maintenance/local-performance-benchmarking.md)
- [Member card portraits](maintenance/member-card-portraits.md)
- [Default membership role](maintenance/member-default-role.md)
- [Member Editor Modal Width](maintenance/member-editor-modal-width.md)
- [Member Editor Save Payload](maintenance/member-editor-save-payload.md)
- [Member Home](maintenance/member-home.md)
- [Member photo cropping](maintenance/member-photo-cropping.md)
- [Member View Toggle](maintenance/member-view-toggle.md)
- [Members Grid Loading And Dropdown](maintenance/members-grid-loading-and-dropdown.md)
- [Newsletter board access](maintenance/newsletter-board-access.md)
- [Performance audit — 2026-12-10](maintenance/performance-audit-2026-12-10.md)
- [Membership NFTs on Solana mainnet](maintenance/solana-mainnet-launch.md)
- [Solana membership integration](maintenance/solana-production-integration.md)

## Migration

shadcn/UI migration notes (`shadcn-state-variants.md` is still current guidance).

- [shadcn state variants on Radix primitives](migration/shadcn-state-variants.md)
- [Sidebar navigation and Coffee Chat questionnaire](migration/sidebar-and-coffee-chat-questionnaire.md)
- [Step 1: shadcn Foundation and Primitive Components](migration/step-1-shadcn-foundation.md)
- [Step 2: Replace Raw UI Primitives](migration/step-2-primitive-replacements.md)
- [Step 3: NFT Status Page and Modal Migration](migration/step-3-nft-status-and-modals.md)
- [Step 4: Structure, Docs, and Supabase Consistency](migration/step-4-structure-docs-supabase.md)
- [Step 5: Combobox and date picker compositions](migration/step-5-combobox-and-date-pickers.md)

## Archive

Dated one-off audits, repairs and backfills, kept for history. Not current guidance.

- [Env Example Refresh - 2026-06-11](archive/env-example-refresh-2026-06-11.md)
- [Event Interest Backfill - 2026-05-26](archive/event-interest-backfill-2026-05-26.md)
- [Member Profile Photo Cache](archive/member-profile-photo-cache-2026-07-03.md)
- [Newsletter Builder Repair](archive/newsletter-builder-repair-2026-07-02.md)
- [Strapi To Supabase Members Audit - 2026-05-25](archive/strapi-supabase-members-audit-2026-05-25.md)
- [Supabase User Info Audit - 2026-05-25](archive/supabase-user-info-audit-2026-05-25.md)

## Other

- [Coffee Chats Demo Deployment](coffee-chats-demo.md)
- [Dependency maintenance](dependency-maintenance.md)
- [Plausible Tracking](plausible-tracking.md)
