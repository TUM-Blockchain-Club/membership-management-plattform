# Codebase cleanup (December 2026)

Branch `chore/codebase-cleanup`. A refactor only: no behaviour, UI, API contract or security
change, and nothing new to apply to the database. Every page and API URL still exists except the two
retired 410 stubs (`/api/coffee-chats/admins`, `/api/nft-requests/admins`), which now 404.

## Conventions

### Folder layout

- `app/(dashboard)/<feature>/page.tsx` (and `layout.tsx`, nested routes): the route.
- `app/(dashboard)/<feature>/_components/`: everything only this feature uses — `FeaturePage.tsx`,
  `useFeature.ts`, subcomponents and small helpers (`featureApi.ts`, `featureUtils.ts`). Larger features
  may use subfolders (`access-overview/_components/{changes,platform,rules}`).
- `app/(dashboard)/_shell/`: the persistent dashboard shell (`DashboardShell`, `DashboardFrame`,
  `DashboardContext`, `useDashboardController`, `routes.ts`, initial data loaders).
- `app/api/<feature>/…/route.ts`: route handlers. A handler calls its feature's guard first
  (`requireAccessOverviewSession()`, `requireManager()`, `requireNewsletterAccess()`, …) so
  authorization is visible in the route; lib functions keep their own checks too. Two older
  patterns remain and are still guarded: the Coffee Chats handlers check the session inline, and the
  attendance check-in/code routes authorize inside `attendanceRpc()` (`requireAttendanceMember`).
- `components/ui/` (shadcn, generated names), `components/dashboard/` (shared dashboard pieces),
  `components/shared/` (app-wide pieces such as `DatePicker`, `NftPreview`, `LegalPageLayout`).
- `lib/` client-safe modules, `lib/server/` server-only modules (each starts with `import 'server-only'`;
  the test loaders stub it). One spelling per feature: `lib/coffeeChats.ts` ↔ `lib/server/coffeeChats.ts`.
- `public/images/brand/` and `public/images/nft/`: served images, kebab-case, no `&`.
  `lib/server/buildNftImage.ts` reads the NFT render inputs from there.
- `supabase/migrations/YYYY-MM-DD_NN_name.sql`: SQL in apply order (see `supabase/README.md`).
- `scripts/`: maintenance CLIs (`scripts/nft-generator/` holds the legacy Python NFT generator).
- `tests/`: `*.test.mjs` / `*.test.mts` run with `node --test` (`pnpm test:node`),
  `*.spec.ts` / `*.test.ts` with Playwright (`pnpm test:unit`); `tests/*-database.mjs` with `pnpm test:db`.

### Naming (enforced by `eslint-plugin-check-file` in `eslint.config.mjs`)

| What | Rule | Example |
| --- | --- | --- |
| Folders | kebab-case; route groups `(x)`, dynamic `[x]` and private `_x` folders allowed | `link-analytics/`, `_components/` |
| React component files | `PascalCase.tsx` | `MemberCard.tsx` |
| Hooks | `useThing.ts` / `useThing.tsx` | `useCoffeeChatRound.ts` |
| Other modules | `camelCase.ts` | `memberPermissions.ts`, `database.types.ts` |
| Next.js special files | framework names | `page.tsx`, `route.ts` |
| Tests | kebab-case `*.test.*` / `*.spec.*` | `admin-access.test.mjs` |
| shadcn (`components/ui/`) | generated kebab-case, exempt | `alert-dialog.tsx` |
| Public images | kebab-case | `images/nft/overlay-legal-finance.png` |

No `V2`-style suffixes: replace the old file instead.

### Formatting

Prettier, shared with the club website: `.prettierrc.json`
(`{"semi": false, "singleQuote": true, "trailingComma": "all", "printWidth": 120}`), Prettier 3.10.3,
`.prettierignore` (lockfile, SQL, `public/`, docs/Markdown, `components/ui/`, `supabase/functions/`)
and `.editorconfig`. `pnpm format` writes, `pnpm format:check` runs in CI.
`eslint-config-prettier` turns off stylistic ESLint rules.

### Tooling

- `pnpm lint:unused` (knip, `knip.json`) reports unused files and dependencies. It does not check
  unused exports: tests load modules by path (`tests/helpers/load-ts-module.mjs`), which knip
  cannot see; run `npx knip` for the full report and keep exports that tests use.
- Node.js 22 (`.nvmrc`, `engines`), `next`/`eslint-config-next` 16.4.6, `react`/`react-dom` 19.2.9.
- Dependabot: weekly npm (minor/patch grouped), monthly GitHub Actions.
- Security overrides: `docs/dependency-maintenance.md`.

## What changed

1. Code tree: dashboard features moved from `app/dashboard/tabs/<feature>` to
   `app/(dashboard)/<feature>/_components`, the shell to `app/(dashboard)/_shell`, `app/components` to
   `components/{dashboard,shared}`; `app/dashboard` is gone. The `stats` tab is `statistics`
   everywhere; `MembersPageV2`/`MemberCardV2` are `MembersPage`/`MemberCard`. The member helpers
   (`getPictureUrl`, …) moved to `lib/memberUtils.ts` because server code uses them.
2. Naming: kebab-case modules renamed per the table below.
3. Dead code: unused exports removed or made module-private (knip), the 410 stubs, the finished CSV
   scripts and `.impeccable/` removed. Every remaining lint suppression states its reason.
4. Assets: unused create-next-app and empty images removed, `generate.py` (was served publicly) moved
   to `scripts/nft-generator/` with its base layers, served images moved to `public/images/`.
   `/assets/tbc-logo.png`, `/assets/tbc-mark-white.svg`, `/assets/style-reference.jpeg` and
   `/tbc-wordmark.png` still work through rewrites in `next.config.ts`.
5. Consistency: explicit guards in the access routes; `lib/server` modules import `server-only`;
   large files split (`LinkAnalyticsDashboard`, `CoffeeChatRoundDetailView` → `useCoffeeChatRound`,
   `ChangesSection`, `RuleEditorSheet`, `NewsletterPage`); the Vaultwarden, Google Workspace and Tally
   adapters split into `client.ts`/`mapping.ts`/`index.ts` (index keeps every export);
   `yearbookClient.ts` → `yearbookApi.ts` + `yearbookPhoto.ts`.
6. Tooling and dependencies as listed above; `pnpm audit` is clean.

## Rebasing a feature branch onto the cleanup

Merge rather than rebase, in steps, so git's rename detection can follow every moved file:

1. Merge the move-only commit first (subject "refactor: colocate dashboard features and apply file
   naming convention"): `git merge <sha>`. Files your branch changed follow their move.
2. Merge the remaining commits up to, but not including, "style: format with prettier".
3. On your branch run `pnpm install && pnpm format`, commit, then merge "style: format with prettier"
   and the rest of `main`. Lines that both sides formatted the same way do not conflict.
4. New files that your branch added under an old folder: move them per the table below
   (`git mv`), rename them to the naming rules, and run `pnpm lint` — the naming rule reports misses.
5. Old imports such as `@/app/dashboard/...` or `@/lib/coffee-chats` fail `pnpm exec tsc --noEmit`;
   fix them with the table. SQL files go into `supabase/migrations/` with the next date prefix.

If git still reports modify/delete conflicts for a moved file, raise the rename limit
(`git config merge.renameLimit 5000`) or apply your change to the new path by hand.

## Old path → new path

Generated from the branch history (`git diff --name-status -M` per commit, chained).
Files that were split also keep their old name; the new sibling files are listed after the table.

| Old path | New path |
| --- | --- |
| `.impeccable/critique/2026-07-28T08-39-52Z__app-coffee-chats.md` | removed (unused) |
| `app/(dashboard)/DashboardShell.tsx` | `app/(dashboard)/_shell/DashboardShell.tsx` |
| `app/api/coffee-chats/admins/route.ts` | removed (retired 410 stub) |
| `app/api/nft-requests/admins/route.ts` | removed (retired 410 stub) |
| `app/components/UniversityAutocomplete.tsx` | `components/shared/UniversityAutocomplete.tsx` |
| `app/components/WebVitalsReporter.tsx` | `components/shared/WebVitalsReporter.tsx` |
| `app/components/dashboard/Breakdowns.tsx` | `components/dashboard/Breakdowns.tsx` |
| `app/components/dashboard/DashboardFooter.tsx` | `components/dashboard/DashboardFooter.tsx` |
| `app/components/dashboard/DashboardPageSkeleton.tsx` | `components/dashboard/DashboardPageSkeleton.tsx` |
| `app/components/dashboard/DashboardSidebar.tsx` | `components/dashboard/DashboardSidebar.tsx` |
| `app/components/dashboard/EditableProfileForm.tsx` | `components/dashboard/EditableProfileForm.tsx` |
| `app/components/dashboard/EventCard.tsx` | `components/dashboard/EventCard.tsx` |
| `app/components/dashboard/MemberCardV2.tsx` | `components/dashboard/MemberCard.tsx` |
| `app/components/dashboard/MemberEditorModal.tsx` | `components/dashboard/MemberEditorModal.tsx` |
| `app/components/dashboard/MemberSocialLinks.tsx` | `components/dashboard/MemberSocialLinks.tsx` |
| `app/components/dashboard/PhotoCropDialog.tsx` | `components/dashboard/PhotoCropDialog.tsx` |
| `app/components/dashboard/ProfilePhotoPicker.tsx` | `components/dashboard/ProfilePhotoPicker.tsx` |
| `app/components/dashboard/SocialBrandIcon.tsx` | `components/dashboard/SocialBrandIcon.tsx` |
| `app/components/dashboard/StatCard.tsx` | `components/dashboard/StatCard.tsx` |
| `app/components/dashboard/types.ts` | `components/dashboard/types.ts` |
| `app/dashboard/DashboardContext.tsx` | `app/(dashboard)/_shell/DashboardContext.tsx` |
| `app/dashboard/DashboardFrame.tsx` | `app/(dashboard)/_shell/DashboardFrame.tsx` |
| `app/dashboard/DashboardLoading.tsx` | `app/(dashboard)/_shell/DashboardLoading.tsx` |
| `app/dashboard/lib/eventFormatters.ts` | `app/(dashboard)/_shell/eventFormatters.ts` |
| `app/dashboard/lib/initialDataTypes.ts` | `app/(dashboard)/_shell/initialDataTypes.ts` |
| `app/dashboard/lib/loadDashboardInitialData.ts` | `app/(dashboard)/_shell/loadDashboardInitialData.ts` |
| `app/dashboard/lib/memberUtils.ts` | `lib/memberUtils.ts` |
| `app/dashboard/lib/routes.ts` | `app/(dashboard)/_shell/routes.ts` |
| `app/dashboard/lib/useDashboardResource.ts` | `app/(dashboard)/_shell/useDashboardResource.ts` |
| `app/dashboard/page.tsx` | removed; `/dashboard` → `/home` is a redirect in `next.config.ts` |
| `app/dashboard/tabs/AttendanceTab.tsx` | removed; the route renders `AttendancePage` directly |
| `app/dashboard/tabs/MintPreviewModal.tsx` | `app/(dashboard)/nft-status/_components/approvals/MintPreviewModal.tsx` |
| `app/dashboard/tabs/NftRequestCard.tsx` | `app/(dashboard)/nft-status/_components/approvals/NftRequestCard.tsx` |
| `app/dashboard/tabs/RejectModal.tsx` | `app/(dashboard)/nft-status/_components/approvals/RejectModal.tsx` |
| `app/dashboard/tabs/access-overview/AccessOverviewPage.tsx` | `app/(dashboard)/access-overview/_components/AccessOverviewPage.tsx` |
| `app/dashboard/tabs/access-overview/AdminAccessSection.tsx` | `app/(dashboard)/access-overview/_components/AdminAccessSection.tsx` |
| `app/dashboard/tabs/access-overview/ConnectionsCard.tsx` | `app/(dashboard)/access-overview/_components/ConnectionsCard.tsx` |
| `app/dashboard/tabs/access-overview/changes/ChangesSection.tsx` | `app/(dashboard)/access-overview/_components/changes/ChangesSection.tsx` |
| `app/dashboard/tabs/access-overview/changes/changeDisplay.tsx` | `app/(dashboard)/access-overview/_components/changes/ChangeDisplay.tsx` |
| `app/dashboard/tabs/access-overview/loadAccessData.ts` | `app/(dashboard)/access-overview/_components/loadAccessData.ts` |
| `app/dashboard/tabs/access-overview/platform/MemberAccessTable.tsx` | `app/(dashboard)/access-overview/_components/platform/MemberAccessTable.tsx` |
| `app/dashboard/tabs/access-overview/platform/PlanChangesPanel.tsx` | `app/(dashboard)/access-overview/_components/platform/PlanChangesPanel.tsx` |
| `app/dashboard/tabs/access-overview/platform/PlatformAccessSection.tsx` | `app/(dashboard)/access-overview/_components/platform/PlatformAccessSection.tsx` |
| `app/dashboard/tabs/access-overview/platform/PlatformDetailCard.tsx` | `app/(dashboard)/access-overview/_components/platform/PlatformDetailCard.tsx` |
| `app/dashboard/tabs/access-overview/platform/PlatformSummaryCard.tsx` | `app/(dashboard)/access-overview/_components/platform/PlatformSummaryCard.tsx` |
| `app/dashboard/tabs/access-overview/platform/accessViews.ts` | `app/(dashboard)/access-overview/_components/platform/accessViews.ts` |
| `app/dashboard/tabs/access-overview/platform/statusDisplay.tsx` | `app/(dashboard)/access-overview/_components/platform/StatusDisplay.tsx` |
| `app/dashboard/tabs/access-overview/platform/usePlatformAccess.ts` | `app/(dashboard)/access-overview/_components/platform/usePlatformAccess.ts` |
| `app/dashboard/tabs/access-overview/rules/AccessRulesSection.tsx` | `app/(dashboard)/access-overview/_components/rules/AccessRulesSection.tsx` |
| `app/dashboard/tabs/access-overview/rules/RuleEditorSheet.tsx` | `app/(dashboard)/access-overview/_components/rules/RuleEditorSheet.tsx` |
| `app/dashboard/tabs/access-overview/rules/RulesMatrix.tsx` | `app/(dashboard)/access-overview/_components/rules/RulesMatrix.tsx` |
| `app/dashboard/tabs/access-overview/rules/TagListField.tsx` | `app/(dashboard)/access-overview/_components/rules/TagListField.tsx` |
| `app/dashboard/tabs/access-overview/rules/rulebookCells.ts` | `app/(dashboard)/access-overview/_components/rules/rulebookCells.ts` |
| `app/dashboard/tabs/access-overview/runEvents.ts` | `app/(dashboard)/access-overview/_components/runEvents.ts` |
| `app/dashboard/tabs/access-overview/showTab.ts` | `app/(dashboard)/access-overview/_components/showTab.ts` |
| `app/dashboard/tabs/attendance/AttendanceCalendar.tsx` | `app/(dashboard)/attendance/_components/AttendanceCalendar.tsx` |
| `app/dashboard/tabs/attendance/AttendancePage.tsx` | `app/(dashboard)/attendance/_components/AttendancePage.tsx` |
| `app/dashboard/tabs/attendance/CheckInScannerModal.tsx` | `app/(dashboard)/attendance/_components/CheckInScannerModal.tsx` |
| `app/dashboard/tabs/attendance/LectureEditor.tsx` | `app/(dashboard)/attendance/_components/LectureEditor.tsx` |
| `app/dashboard/tabs/attendance/LectureQrDisplay.tsx` | `app/(dashboard)/attendance/_components/LectureQrDisplay.tsx` |
| `app/dashboard/tabs/attendance/calendarUtils.ts` | `app/(dashboard)/attendance/_components/calendarUtils.ts` |
| `app/dashboard/tabs/attendance/useAttendance.ts` | `app/(dashboard)/attendance/_components/useAttendance.ts` |
| `app/dashboard/tabs/attendance/useQrScanner.ts` | `app/(dashboard)/attendance/_components/useQrScanner.ts` |
| `app/dashboard/tabs/coffee-chats/CoffeeChatCurrentRound.tsx` | `app/(dashboard)/coffee-chats/_components/CoffeeChatCurrentRound.tsx` |
| `app/dashboard/tabs/coffee-chats/CoffeeChatMatchPanel.tsx` | `app/(dashboard)/coffee-chats/_components/CoffeeChatMatchPanel.tsx` |
| `app/dashboard/tabs/coffee-chats/CoffeeChatNextRoundNotice.tsx` | `app/(dashboard)/coffee-chats/_components/CoffeeChatNextRoundNotice.tsx` |
| `app/dashboard/tabs/coffee-chats/CoffeeChatPartnerSummary.tsx` | `app/(dashboard)/coffee-chats/_components/CoffeeChatPartnerSummary.tsx` |
| `app/dashboard/tabs/coffee-chats/CoffeeChatRoundDetailView.tsx` | `app/(dashboard)/coffee-chats/_components/CoffeeChatRoundDetailView.tsx` |
| `app/dashboard/tabs/coffee-chats/CoffeeChatRoundDialog.tsx` | `app/(dashboard)/coffee-chats/_components/CoffeeChatRoundDialog.tsx` |
| `app/dashboard/tabs/coffee-chats/CoffeeChatsAdminView.tsx` | `app/(dashboard)/coffee-chats/_components/CoffeeChatsAdminView.tsx` |
| `app/dashboard/tabs/coffee-chats/CoffeeChatsGalleryView.tsx` | `app/(dashboard)/coffee-chats/_components/CoffeeChatsGalleryView.tsx` |
| `app/dashboard/tabs/coffee-chats/CoffeeChatsHeader.tsx` | `app/(dashboard)/coffee-chats/_components/CoffeeChatsHeader.tsx` |
| `app/dashboard/tabs/coffee-chats/CoffeeChatsPage.tsx` | `app/(dashboard)/coffee-chats/_components/CoffeeChatsPage.tsx` |
| `app/dashboard/tabs/coffee-chats/CoffeeChatsPreferencesView.tsx` | `app/(dashboard)/coffee-chats/_components/CoffeeChatsPreferencesView.tsx` |
| `app/dashboard/tabs/email-signature/EmailSignaturePage.tsx` | `app/(dashboard)/email-signature/_components/EmailSignaturePage.tsx` |
| `app/dashboard/tabs/events/EventEditorDialog.tsx` | `app/(dashboard)/events/_components/EventEditorDialog.tsx` |
| `app/dashboard/tabs/events/EventsPage.tsx` | `app/(dashboard)/events/_components/EventsPage.tsx` |
| `app/dashboard/tabs/events/useDashboardEvents.ts` | `app/(dashboard)/events/_components/useDashboardEvents.ts` |
| `app/dashboard/tabs/home/MemberHomePage.tsx` | `app/(dashboard)/home/_components/MemberHomePage.tsx` |
| `app/dashboard/tabs/link-analytics/LinkAnalyticsDashboard.tsx` | `app/(dashboard)/link-analytics/_components/LinkAnalyticsDashboard.tsx` |
| `app/dashboard/tabs/members/MembersPageV2.tsx` | `app/(dashboard)/members/_components/MembersPage.tsx` |
| `app/dashboard/tabs/members/useMembersDirectory.ts` | `app/(dashboard)/members/_components/useMembersDirectory.ts` |
| `app/dashboard/tabs/newsletter/NewsletterPage.tsx` | `app/(dashboard)/newsletter/_components/NewsletterPage.tsx` |
| `app/dashboard/tabs/newsletter/components/GrapesEditor.tsx` | `app/(dashboard)/newsletter/_components/GrapesEditor.tsx` |
| `app/dashboard/tabs/newsletter/components/templates.ts` | `app/(dashboard)/newsletter/_components/templates.ts` |
| `app/dashboard/tabs/newsletter/components/types.ts` | `app/(dashboard)/newsletter/_components/types.ts` |
| `app/dashboard/tabs/newsletter/grapes-dark.css` | `app/(dashboard)/newsletter/_components/grapesDark.css` |
| `app/dashboard/tabs/newsletter/useNewsletter.ts` | `app/(dashboard)/newsletter/_components/useNewsletter.ts` |
| `app/dashboard/tabs/nft-approvals/NftApprovalsPage.tsx` | `app/(dashboard)/nft-status/_components/approvals/NftApprovalsPage.tsx` |
| `app/dashboard/tabs/nft-approvals/useNftApprovals.ts` | `app/(dashboard)/nft-status/_components/approvals/useNftApprovals.ts` |
| `app/dashboard/tabs/nft-status/NftStatusPage.tsx` | `app/(dashboard)/nft-status/_components/NftStatusPage.tsx` |
| `app/dashboard/tabs/nft-status/NftStatusTabs.tsx` | `app/(dashboard)/nft-status/_components/NftStatusTabs.tsx` |
| `app/dashboard/tabs/nft-status/components/index.ts` | removed barrel; import the components directly |
| `app/dashboard/tabs/nft-status/components/nft-application-form.tsx` | `app/(dashboard)/nft-status/_components/NftApplicationForm.tsx` |
| `app/dashboard/tabs/nft-status/components/nft-consent-renewal.tsx` | `app/(dashboard)/nft-status/_components/NftConsentRenewal.tsx` |
| `app/dashboard/tabs/nft-status/components/nft-legal-dialog.tsx` | `app/(dashboard)/nft-status/_components/NftLegalDialog.tsx` |
| `app/dashboard/tabs/nft-status/components/nft-request-panel.tsx` | `app/(dashboard)/nft-status/_components/NftRequestPanel.tsx` |
| `app/dashboard/tabs/nft-status/components/nft-request-summary.tsx` | `app/(dashboard)/nft-status/_components/NftRequestSummary.tsx` |
| `app/dashboard/tabs/nft-status/components/nft-status-actions.tsx` | `app/(dashboard)/nft-status/_components/NftStatusActions.tsx` |
| `app/dashboard/tabs/nft-status/components/nft-status-preview.tsx` | `app/(dashboard)/nft-status/_components/NftStatusPreview.tsx` |
| `app/dashboard/tabs/nft-status/components/types.ts` | `app/(dashboard)/nft-status/_components/types.ts` |
| `app/dashboard/tabs/nft-status/useNftStatus.ts` | `app/(dashboard)/nft-status/_components/useNftStatus.ts` |
| `app/dashboard/tabs/profile/ProfilePage.tsx` | `app/(dashboard)/profile/_components/ProfilePage.tsx` |
| `app/dashboard/tabs/profile/useProfileSections.tsx` | `app/(dashboard)/profile/_components/useProfileSections.tsx` |
| `app/dashboard/tabs/stats/StatsPage.tsx` | `app/(dashboard)/statistics/_components/StatisticsPage.tsx` (renamed `StatsPage` → `StatisticsPage`) |
| `app/dashboard/tabs/stats/useDashboardStats.ts` | `app/(dashboard)/statistics/_components/useDashboardStatistics.ts` |
| `app/dashboard/tabs/yearbook/YearbookAdminPage.tsx` | `app/(dashboard)/yearbook/_components/YearbookAdminPage.tsx` |
| `app/dashboard/tabs/yearbook/YearbookAllMessages.tsx` | `app/(dashboard)/yearbook/_components/YearbookAllMessages.tsx` |
| `app/dashboard/tabs/yearbook/YearbookDirectory.tsx` | `app/(dashboard)/yearbook/_components/YearbookDirectory.tsx` |
| `app/dashboard/tabs/yearbook/YearbookEntryDialog.tsx` | `app/(dashboard)/yearbook/_components/YearbookEntryDialog.tsx` |
| `app/dashboard/tabs/yearbook/YearbookHeader.tsx` | `app/(dashboard)/yearbook/_components/YearbookHeader.tsx` |
| `app/dashboard/tabs/yearbook/YearbookJoinSelector.tsx` | `app/(dashboard)/yearbook/_components/YearbookJoinSelector.tsx` |
| `app/dashboard/tabs/yearbook/YearbookMemberPhoto.tsx` | `app/(dashboard)/yearbook/_components/YearbookMemberPhoto.tsx` |
| `app/dashboard/tabs/yearbook/YearbookMyPage.tsx` | `app/(dashboard)/yearbook/_components/YearbookMyPage.tsx` |
| `app/dashboard/tabs/yearbook/YearbookPage.tsx` | `app/(dashboard)/yearbook/_components/YearbookPage.tsx` |
| `app/dashboard/tabs/yearbook/YearbookPhotoField.tsx` | `app/(dashboard)/yearbook/_components/YearbookPhotoField.tsx` |
| `app/dashboard/tabs/yearbook/YearbookReceived.tsx` | `app/(dashboard)/yearbook/_components/YearbookReceived.tsx` |
| `app/dashboard/tabs/yearbook/YearbookUnavailable.tsx` | `app/(dashboard)/yearbook/_components/YearbookUnavailable.tsx` |
| `app/dashboard/tabs/yearbook/yearbookClient.ts` | `app/(dashboard)/yearbook/_components/yearbookPhoto.ts` |
| `app/dashboard/useDashboardController.tsx` | `app/(dashboard)/_shell/useDashboardController.tsx` |
| `components/date-picker.tsx` | `components/shared/DatePicker.tsx` |
| `components/legal/LegalPageLayout.tsx` | `components/shared/LegalPageLayout.tsx` |
| `components/nft-preview.module.css` | `components/shared/NftPreview.module.css` |
| `components/nft-preview.tsx` | `components/shared/NftPreview.tsx` |
| `components/searchable-select.tsx` | `components/shared/SearchableSelect.tsx` |
| `components/solana-network-notice.tsx` | `components/shared/SolanaNetworkNotice.tsx` |
| `docs/maintenance/env-example-refresh-2026-06-11.md` | `docs/archive/env-example-refresh-2026-06-11.md` |
| `docs/maintenance/event-interest-backfill-2026-05-26.md` | `docs/archive/event-interest-backfill-2026-05-26.md` |
| `docs/maintenance/member-profile-photo-cache-2026-07-03.md` | `docs/archive/member-profile-photo-cache-2026-07-03.md` |
| `docs/maintenance/newsletter-builder-repair-2026-07-02.md` | `docs/archive/newsletter-builder-repair-2026-07-02.md` |
| `docs/maintenance/strapi-supabase-members-audit-2026-05-25.md` | `docs/archive/strapi-supabase-members-audit-2026-05-25.md` |
| `docs/maintenance/supabase-user-info-audit-2026-05-25.md` | `docs/archive/supabase-user-info-audit-2026-05-25.md` |
| `hooks/use-mobile.ts` | `hooks/useMobile.ts` |
| `lib/coffee-chat-icebreakers.ts` | `lib/coffeeChatIcebreakers.ts` |
| `lib/coffee-chats.ts` | `lib/coffeeChats.ts` |
| `lib/date-picker-values.ts` | `lib/datePickerValues.ts` |
| `lib/member-permissions.ts` | `lib/memberPermissions.ts` |
| `lib/picture-wall-client.ts` | `lib/pictureWall.ts` |
| `lib/profile-photo.ts` | `lib/profilePhoto.ts` |
| `lib/server/picture-wall/image-math.ts` | `lib/server/picture-wall/imageMath.ts` |
| `lib/server/picture-wall/storage-path.ts` | `lib/server/picture-wall/storagePath.ts` |
| `lib/server/picture-wall/wall-check.ts` | `lib/server/picture-wall/wallCheck.ts` |
| `lib/server/picture-wall/wall-plate.ts` | `lib/server/picture-wall/wallPlate.ts` |
| `public/assets/base1.png` | `scripts/nft-generator/base1.png` |
| `public/assets/base2.png` | `scripts/nft-generator/base2.png` |
| `public/assets/clarity_block-solid.png` | removed (unused) |
| `public/assets/fa-solid_university.png` | removed (unused) |
| `public/assets/generate.py` | `scripts/nft-generator/generate.py` |
| `public/assets/icon_cube.png` | `public/images/nft/icon-cube.png` |
| `public/assets/icon_hexagon.png` | `public/images/nft/icon-hexagon.png` |
| `public/assets/icon_uni.png` | `public/images/nft/icon-uni.png` |
| `public/assets/material-symbols-light_hexagon-outline.png` | removed (unused) |
| `public/assets/overlay_board.png` | `public/images/nft/overlay-board.png` |
| `public/assets/overlay_education.png` | `public/images/nft/overlay-education.png` |
| `public/assets/overlay_external_relations.png` | `public/images/nft/overlay-external-relations.png` |
| `public/assets/overlay_industry.png` | `public/images/nft/overlay-industry.png` |
| `public/assets/overlay_it&dev.png` | `public/images/nft/overlay-it-dev.png` |
| `public/assets/overlay_legal&finance.png` | `public/images/nft/overlay-legal-finance.png` |
| `public/assets/overlay_marketing.png` | `public/images/nft/overlay-marketing.png` |
| `public/assets/overlay_web3_talents.png` | `public/images/nft/overlay-web3-talents.png` |
| `public/assets/style-reference.jpeg` | `public/images/nft/style-reference.jpeg` |
| `public/assets/tbc-logo.png` | `public/images/brand/tbc-logo.png` |
| `public/assets/tbc-mark-white.svg` | `public/images/brand/tbc-mark-white.svg` |
| `public/assets/tbc-symbol-transparent.png` | removed (unused) |
| `public/assets/tbc-wordmark-vector-white.svg` | `public/images/brand/tbc-wordmark-vector-white.svg` |
| `public/file.svg` | removed (unused) |
| `public/globe.svg` | removed (unused) |
| `public/next.svg` | removed (unused) |
| `public/nft-base-no-questionmark.png` | removed (unused) |
| `public/tbc-wordmark.png` | `public/images/brand/tbc-wordmark.png` |
| `public/vercel.svg` | removed (unused) |
| `public/window.svg` | removed (unused) |
| `scripts/backfill-event-interest-from-csv.mjs` | removed (unused) |
| `scripts/import-external-events-csv.mjs` | removed (unused) |
| `supabase/access_management_permission.sql` | `supabase/migrations/2026-12-16_09_access_management_permission.sql` |
| `supabase/access_provisioning_lifecycle.sql` | `supabase/migrations/2026-12-16_12_access_provisioning_lifecycle.sql` |
| `supabase/access_provisioning_notion_active_members.sql` | `supabase/migrations/2026-12-16_05_access_provisioning_notion_active_members.sql` |
| `supabase/access_provisioning_pitch_follows_google.sql` | `supabase/migrations/2026-12-16_11_access_provisioning_pitch_follows_google.sql` |
| `supabase/access_provisioning_remove_it_dev.sql` | `supabase/migrations/2026-12-16_10_access_provisioning_remove_it_dev.sql` |
| `supabase/access_provisioning_remove_strapi.sql` | `supabase/migrations/2026-12-16_06_access_provisioning_remove_strapi.sql` |
| `supabase/access_provisioning_rule_hierarchy.sql` | `supabase/migrations/2026-12-16_08_access_provisioning_rule_hierarchy.sql` |
| `supabase/access_provisioning_rules.sql` | `supabase/migrations/2026-12-16_03_access_provisioning_rules.sql` |
| `supabase/access_provisioning_runs.sql` | `supabase/migrations/2026-12-16_07_access_provisioning_runs.sql` |
| `supabase/access_provisioning_secrets.sql` | `supabase/migrations/2026-12-16_13_access_provisioning_secrets.sql` |
| `supabase/access_provisioning_tally_active_members.sql` | `supabase/migrations/2026-12-16_04_access_provisioning_tally_active_members.sql` |
| `supabase/admin_access.sql` | `supabase/migrations/2026-09-13_03_admin_access.sql` |
| `supabase/attendance_secure_check_in.sql` | `supabase/migrations/2026-09-13_01_attendance_secure_check_in.sql` |
| `supabase/cms_external_relations.sql` | `supabase/migrations/2026-12-14_01_cms_external_relations.sql` |
| `supabase/coffee_chats.sql` | `supabase/migrations/2026-09-05_01_coffee_chats.sql` |
| `supabase/event_grants.sql` | `supabase/migrations/2026-09-13_04_event_grants.sql` |
| `supabase/event_interest.sql` | `supabase/migrations/2026-05-27_02_event_interest.sql` |
| `supabase/events_external_metadata.sql` | `supabase/migrations/2026-05-27_01_events_external_metadata.sql` |
| `supabase/lectures.sql` | `supabase/migrations/2026-06-08_01_lectures.sql` |
| `supabase/link_redirect_assets.sql` | `supabase/migrations/2026-05-27_03_link_redirect_assets.sql` |
| `supabase/member_picture_wall.sql` | `supabase/migrations/2026-12-11_01_member_picture_wall.sql` |
| `supabase/member_pictures_limits.sql` | `supabase/migrations/2026-12-10_01_member_pictures_limits.sql` |
| `supabase/members_board_access.sql` | `supabase/migrations/2026-09-09_01_members_board_access.sql` |
| `supabase/members_default_role.sql` | `supabase/migrations/2026-09-13_05_members_default_role.sql` |
| `supabase/members_github_username.sql` | `supabase/migrations/2026-12-16_01_members_github_username.sql` |
| `supabase/members_passive_ex_core.sql` | `supabase/migrations/2026-12-09_01_members_passive_ex_core.sql` |
| `supabase/members_university_email.sql` | `supabase/migrations/2026-12-16_02_members_university_email.sql` |
| `supabase/newsletter_projects.sql` | `supabase/migrations/2026-07-03_01_newsletter_projects.sql` |
| `supabase/nft_approval_permissions.sql` | `supabase/migrations/2026-12-15_01_nft_approval_permissions.sql` |
| `supabase/nft_publication_consent.sql` | `supabase/migrations/2026-09-13_02_nft_publication_consent.sql` |
| `supabase/nft_requests.sql` | `supabase/migrations/2026-04-21_01_nft_requests.sql` |
| `supabase/nft_single_step_publication.sql` | `supabase/migrations/2026-12-15_02_nft_single_step_publication.sql` |
| `supabase/public_members.sql` | `supabase/migrations/2026-12-09_02_public_members.sql` |
| `supabase/retire_event_grants.sql` | `supabase/migrations/2026-12-14_02_retire_event_grants.sql` |
| `supabase/yearbook.sql` | `supabase/migrations/2026-11-26_01_yearbook.sql` |
| `tests/nft-artwork-text.test.ts` | `tests/nft-artwork-text.test.mts` |
| `tests/nft-lifecycle.test.ts` | `tests/nft-lifecycle.test.mts` |

### New files from splits

- `app/(dashboard)/link-analytics/_components/`: `LinkAnalyticsCharts.tsx`, `LinkImageManager.tsx`, `MetadataEditor.tsx`, `QrGenerator.tsx`, `SoftLinkCreator.tsx`, `linkAnalyticsUtils.ts` (from `LinkAnalyticsDashboard.tsx`).
- `app/(dashboard)/coffee-chats/_components/`: `useCoffeeChatRound.ts`, `coffeeChatRoundTypes.ts` (from `CoffeeChatRoundDetailView.tsx`).
- `app/(dashboard)/access-overview/_components/changes/`: `ChangeLists.tsx`, `RecentRuns.tsx` (from `ChangesSection.tsx`).
- `app/(dashboard)/access-overview/_components/rules/`: `RuleEditorForm.tsx`, `ReviewStep.tsx`, `useResources.ts`, `ruleEditorUtils.ts` (from `RuleEditorSheet.tsx`).
- `app/(dashboard)/newsletter/_components/`: `AssetLibrary.tsx`, `DeliveryHistory.tsx`, `ProjectList.tsx`, `SaveStatusBadge.tsx`, `newsletterFormat.ts` (from `NewsletterPage.tsx`).
- `app/(dashboard)/yearbook/_components/yearbookApi.ts` (with `yearbookPhoto.ts`, from `yearbookClient.ts`).
- `lib/server/access-provisioning/adapters/vaultwarden/`: `client.ts`, `mapping.ts`, `types.ts`; `google-workspace/mapping.ts`; `tally/`: `client.ts`, `mapping.ts`, `constants.ts`.
- `tests/helpers/server-only-stub.cjs`, `tests/helpers/server-only-empty.cjs`: stub `server-only` in Node test runs.
