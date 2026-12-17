# Step 2: Replace Raw UI Primitives

## Goal

Replace hand-built buttons, inputs, selects, textareas, checkboxes, alerts, badges, cards, skeletons, avatars, and separators with shadcn/ui components.

## Priority Files

- `app/signin/page.tsx`
- `components/dashboard/DashboardHeader.tsx`
- `components/dashboard/EditableProfileForm.tsx`
- `components/dashboard/ProfileDisplay.tsx`
- `components/dashboard/MemberCard.tsx`
- `components/dashboard/StatCard.tsx`
- `components/dashboard/Breakdowns.tsx`
- `components/dashboard/Separators.tsx`
- `app/(dashboard)/_shell/DashboardFrame.tsx`
- `app/(dashboard)/_shell/DashboardLoading.tsx`
- `app/(dashboard)/members/_components/MembersPage.tsx`
- `app/(dashboard)/nft-status/_components/approvals/NftRequestCard.tsx`
- `app/(dashboard)/nft-status/_components/approvals/NftApprovalsPage.tsx`

## shadcn Rules to Recheck

- Use `Button` variants before custom color classes.
- Use `CardHeader`, `CardTitle`, `CardDescription`, `CardContent`, and `CardFooter`.
- Use `Badge` for statuses and roles.
- Use `Alert` for success/error/info callouts.
- Use `Skeleton`, not custom `animate-pulse` placeholder boxes.
- Use `Avatar` with `AvatarFallback`.
- Use `Separator`, not hand-built border dividers.
- Prefer semantic tokens over raw color classes.

## Acceptance Criteria

- Raw primitive usage is meaningfully reduced.
- Existing behavior is preserved.
- `pnpm lint`, `pnpm exec tsc --noEmit`, and `pnpm build` pass.

## Execution Notes

- Migrated the Step 2 priority files away from raw buttons, inputs, selects, textareas, custom skeletons, and hand-built separators.
- Kept modal-specific rewrites for Step 3, where Dialog composition and NFT status page decomposition are handled together.
- Preserved existing visual intent by carrying over domain-specific color classes where they encode member roles, request statuses, or TBC branding.
