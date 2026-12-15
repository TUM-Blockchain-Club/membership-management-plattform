# Joiner funnel integration

For the `new_joiner_funnel` branch, written against its state at `bdf850c` (`lib/server/joiners/access.ts`, `processOne.ts`, `supabase/joiner_funnel.sql`). Nothing on that branch has been changed.

`feat/access-provisioning` adds lifecycle automation (see [access-provisioning-write-path.md](access-provisioning-write-path.md#lifecycle-automation-step-5)). Under its rules, `lib/server/access-provisioning/orchestrator.ts` is the only allowed caller of an adapter's `grantAccess` or `revokeAccess`. The funnel's step 4 (`grantJoinerAccess`) calls `googleAdapter.grantAccess` and `tallyAdapter.grantAccess` directly, so it has to go once the funnel is merged with this branch.

## What already happens, without funnel changes

- `create_joiner_entry` inserts the `members_main` row with `Status` Active, `Role` Core Member, the department, `TBC Email`, `University Email` and `GitHub`. The insert fires the `access_provisioning_member_events_queue` trigger, which queues an `insert` event for the member.
- `update_joiner_entry` changes tracked columns: correcting the club address, clearing it after a Google collision, or correcting the department. Each change either merges into the pending event or, if that event was already processed, queues a new one. A new event supersedes the member's older actions that have not run.
- The processor plans every platform for that member only:
  - Google groups and Tally are safe changes.
  - GitHub and Notion need approval, because the GitHub handle and university email come from the joiner and are member-editable identifiers.
  - WhatsApp, Pitch and the other manual platforms become open tasks in the Changes tab.
- If the trigger cannot queue, the insert still succeeds; the trigger only raises a warning.

## Step 4: two options

### Recommended: drop step 4 and leave it to the queue

Delete the step 4 block in `processOne.ts`. The insert from step 1 is planned by the next lifecycle cycle once it has settled: at the earliest 2 minutes after the last change, at the latest about 17 minutes after it (Vercel Cron every 15 minutes). A manager can press **Process now** in the Changes tab once the 2 minutes have passed.

Why this is the better option:

- **No propagation retry.** The Google account is created seconds after the insert, so it has propagated long before the plan runs.
- **One path for every change.** Joiners, leavers and role changes all go through the same run log.
- **Department lock can go.** A department correction before processing merges into the pending event; one after processing plans only the difference. The funnel's rule "Department cannot be changed after access has been granted" is then no longer needed.

### Alternative: replace step 4 with `reconcileMembers`

```ts
import { reconcileMembers } from '@/lib/server/accessProvisioningLifecycle'

// After step 2, once google_account_created_at is set. requireJoinerManager() has already
// checked canManageAccessProvisioning, which is the same Platform Access permission.
const result = await reconcileMembers([memberId], { trigger: 'joiner', startedBy: manager.memberId })
// result.run: the planned run (trigger 'joiner'), result.execution: what ran,
// result.notExecuted: 'writes_disabled' | 'nothing_to_run' | an error code
```

It claims the member's pending insert event, so the queue does not plan the joiner a second time. When the kill switches allow, it runs the safe changes straight away. Runs straight away are the problem: the Google account may not have propagated yet (see below). `reconcileMembers` checks no permission itself, so never expose it as its own route.

## Google account propagation

The funnel retries a group add that fails with a transient 404 or 400 "user not found", after 1.5 s and then 3 s (`DEFAULT_GOOGLE_PROPAGATION_RETRY_DELAYS_MS`, `isTransientGoogleUserNotFoundError`). The orchestrator's Google Workspace adapter has no such retry. A grant that fails while running is recorded as `failed` and is **not retried automatically**. It shows in Recent runs, and it is planned again the next time Google Workspace is planned for the member: after any later change of the member, or after Plan changes on the platform card.

How the queue covers propagation: a change is planned only once it is 2 minutes old (`LIFECYCLE_SETTLE_MS`), and processing runs every 15 minutes. With the recommended option, the joiner's grants are planned 2 to 17 minutes after the insert, by which time the account exists everywhere. With the alternative, grants run seconds after account creation, which is the situation the funnel's retry was written for.

One edge case needs care with either option. Suppose step 2 fails on the first upload, a later upload creates the account, and a cycle processed the insert in between. That cycle planned Google grants for an address that did not exist yet:

- **Kill switches off:** those grants wait in a planned run. They succeed when a manager runs them after the account exists. Nothing else to do.
- **Kill switches on:** they ran and failed. In this case, call `reconcileMembers([memberId], { trigger: 'joiner', startedBy })` at the end of the request that created the account (after the email step). Failed actions are planned again, and waiting ones are not duplicated.

## Google accounts: creation, suspension, deletion

- **Creation** happens in the funnel (step 2), not in the access engine: the engine never creates a Google account.
- **Suspension** is in the engine: a Google Workspace rule with the role `SUSPENDED` (set on the Left and Kicked out status rows) plans the account's suspension for approval. See [access-rulebook-editor.md](access-rulebook-editor.md).
- **Deletion** is not built.

## Kill switches

Today the funnel grants Google groups and Tally directly and ignores `ACCESS_PROVISIONING_WRITES_ENABLED`. After the integration, joiner grants run only when `ACCESS_PROVISIONING_WRITES_ENABLED=true` and `google-workspace,tally` are listed in `ACCESS_PROVISIONING_WRITE_PLATFORMS`. Until then, they wait as a planned run for a manager to press **Run** in the Changes tab. Decide on the switches before deleting step 4, or new joiners lose their automatic grants without anyone noticing.

The cron also needs `CRON_SECRET` set in Vercel, and a Vercel plan that allows a schedule more frequent than daily (Hobby allows daily crons only). Without the cron, changes wait for Process now.

## What to delete on the funnel side

- **`lib/server/joiners/access.ts`:**
  - `grantJoinerAccess`, its Google retry loop, `DEFAULT_GOOGLE_PROPAGATION_RETRY_DELAYS_MS` and `isTransientGoogleUserNotFoundError`.
  - The Tally invite and the `TALLY_API_KEY` env fallback.
  - `planJoinerAccess` and `collectOtherPlatformManualTasks`, because manual tasks now appear in the Changes tab. The group-existence preflight in `processOne.ts` only reads, so it can stay. It needs the joiner's Google groups, which `evaluateEntitlementsFromStoredRules` still provides.
- **`lib/server/joiners/services.ts`:** `googleAdapter`, `tallyAdapter`, `sleep` and `retryDelaysMs` in `JoinerServices`, and `secrets` if nothing else uses it.
- **`lib/server/joiners/processOne.ts`:**
  - The step 4 block (or replace it as in the alternative above).
  - `googleGroupsAdded`, `tallyInvited` and `manualTasks` in the result.
  - Give `steps.access` a new meaning, for example "queued" until the lifecycle run exists.
- **`supabase/joiner_funnel.sql`:** `joiner_log.access_granted_at`, `mark_joiner_step('access_granted')` and the department lock in `update_joiner_entry`. Drop them, or set `access_granted_at` when the run is planned rather than when it runs.
- **UI:** the groups-added and Tally lines in `JoinerRowCard.tsx`, and `ManualTasksCard.tsx`. Replace the card with a link to `/access-overview#changes`; the funnel's users have the Platform Access permission that tab needs.
- **Tests:** the grant cases in `tests/joiners-access.test.mjs` and the step 4 expectations in `tests/joiners-process.test.mjs`.

## Merge order

1. Merge `feat/access-provisioning` first, and apply its migrations: `supabase/access_provisioning_runs.sql`, then `supabase/access_provisioning_lifecycle.sql`.
2. Merge that branch **into** `new_joiner_funnel`, not the other way round. Expect conflicts in the files both branches change:
   - `docs/database/schema.md`
   - `lib/server/access-provisioning/README.md`
   - `package.json` and `pnpm-lock.yaml`
   - `app/dashboard/lib/routes.ts`
   - `app/dashboard/useDashboardController.tsx`
   - `app/dashboard/lib/loadDashboardInitialData.ts`
   - `app/components/dashboard/DashboardSidebar.tsx`, `EditableProfileForm.tsx` and `types.ts`
3. On the funnel branch, remove step 4 as above, in the same change as the merge. Until then, `tests/access-provisioning/orchestrator.test.mjs` ("the orchestrator is the only caller of grantAccess and revokeAccess") fails. It scans `app/`, `lib/`, `components/` and `scripts/` for `.grantAccess(` and `.revokeAccess(` outside the orchestrator and the adapters, and `lib/server/joiners/access.ts` still has those calls. Then run `pnpm test`.
4. Turn on the kill switches for `google-workspace` and `tally` only when the team is ready for automatic joiner grants.
