# Access provisioning write path (Steps 4 and 5)

Platform Access compares who should have access with who has it. Step 4 adds the only way a change reaches a platform: a recorded plan that a manager runs, behind two kill switches.

## Flow

1. **Plan.** "Plan changes" on a platform card calls `POST /api/access-provisioning/runs`. The orchestrator reads the platform with `dryRunDiff` only and records one run and its actions. Changes already waiting in another open run are skipped and counted, not queued twice.
2. **Approve.** Actions that need approval wait in the Changes tab. A manager approves or rejects each one.
3. **Run.** "Run safe changes" calls `POST .../runs/[id]/execute`. The orchestrator diffs the platform again, then runs each `auto` or approved action one at a time. A change the platform no longer needs is skipped as `no_longer_needed`. Nothing is retried automatically.
4. **Manual tasks.** Changes for manual platforms, and changes an adapter hands back as `queued_manual`, become open tasks. A manager makes them by hand and marks them done.
5. **Cancel.** A planned run can be cancelled. Every action not yet run becomes `cancelled`; results already recorded stay. A run still `executing` 15 minutes after its latest execution began has stopped (a server function lives at most 5 minutes) and can be cancelled too: the action it was making becomes `failed` with `interrupted`, and the Changes tab lists it under "Interrupted changes" to be checked on the platform by hand.

`lib/server/access-provisioning/orchestrator.ts` is the only caller of `grantAccess` and `revokeAccess`. `tests/access-provisioning/orchestrator.test.mjs` scans the source tree and fails if any other non-adapter file calls them.

## Classification

| Class | When | Starts as |
| --- | --- | --- |
| `manual` | The adapter is manual, or a write returned `queued_manual` | `open` |
| `approval` | Every revoke; a privileged role (catalog flag); a role missing from the catalog; privileged access the role cannot express (`isPrivilegedItem`, e.g. the board Google group); the adapter's `requiresApproval`; an identifier members can edit themselves (GitHub username, University Email); every change after the 20th in one run | `pending_approval` |
| `auto` | Everything else | `approved` |

Every reason is stored in `classification_reasons`.

TBC Email is treated as trusted. In production, row-level security lets a member update only their own row, and `trg_enforce_member_role_and_department_changes` rejects a TBC Email change by anyone who is not a board member or special-access user. Board members can still change it, which is one reason a revoke always needs approval.

Nobody may approve an action that gives themselves a privileged role or privileged access. The check matches the action's member id and the decider's own accounts (TBC Email, University Email, GitHub). Rejecting such an action, or approving a change that lowers your own access, is allowed.

## Kill switches

Both are read before every single change, not once per run:

- `ACCESS_PROVISIONING_WRITES_ENABLED`: must be exactly `true`. Unset by default.
- `ACCESS_PROVISIONING_WRITE_PLATFORMS`: comma-separated platform ids. Empty by default.

While either blocks a platform, "Run safe changes" is disabled and says why, and the API answers `423`. Planning still works.

## Timeouts and idempotency

- Writes are bounded by an `AbortSignal` that the adapters pass to `fetch`, so a timeout cancels the request instead of leaving it running behind a `Promise.race`. A timed-out action is `failed` with code `timeout`.
- Revoking an account that is already gone is `skipped` with code `absent` (GitHub 404, Supabase, Tally, Vaultwarden).
- GitHub reads protected logins from the vault secret `github.protected_logins` and refuses every revoke and role change while it is missing. GitHub and Google Workspace re-read the live role at revoke time and skip owners and admins.
- Protected accounts are never demoted either. The diff lists an account with a protected role or identifier under "Protected" instead of planning a role change (a Google group OWNER whose rules say MEMBER stays OWNER). At write time, a role change is refused with code `protected` when the live role or the address is protected: Google Workspace and GitHub re-read the live role, Supabase and Vaultwarden (including collection adapters such as Vercel) check the live member list. Tally has no role-change API, and Notion, Mailgun and the manual platforms turn role changes into manual tasks.
- An action is claimed with a compare-and-set from `approved` to `executing`, so two runs cannot execute it twice. A run stuck in `executing` is recovered only by cancelling it (see Cancel above); a late result from the stopped function cannot overwrite the `interrupted` mark.

## Vercel and Vaultwarden

Vercel access is a collection inside the shared Vaultwarden organization. `desired.ts` counts everyone desired for the Vercel collection as a desired Vaultwarden member with role `user`, so a Vaultwarden plan never removes them from the organization. Changing a Vercel rule also refreshes the Vaultwarden check.

## Data

`supabase/access_provisioning_runs.sql` creates `access_provisioning_runs` and `access_provisioning_actions` (see `docs/database/schema.md`). Managers read them through row-level security; only the server writes them, with the service-role client after its own permission check. No raw API responses, error text or secrets are stored: only `error_code`.

## API

All routes require the Platform Access permission and answer `Cache-Control: private, no-store`. Writes also need a real sign-in, not the local dev bypass.

| Route | Does |
| --- | --- |
| `GET /api/access-provisioning/runs` | Recent runs |
| `POST /api/access-provisioning/runs` | Plan (`{ platformIds, memberIds? }`) |
| `POST /api/access-provisioning/runs/[id]/execute` | Run safe and approved changes |
| `POST /api/access-provisioning/runs/[id]/cancel` | Cancel a planned run |
| `GET /api/access-provisioning/actions?status=` | Actions by status (default: waiting and open) |
| `POST /api/access-provisioning/actions/[id]/decision` | `{ decision: "approve" \| "reject" }` |
| `POST /api/access-provisioning/actions/batch-decision` | `{ actionIds: string[], decision: "approve" \| "reject" }` |
| `POST /api/access-provisioning/actions/[id]/done` | Mark a manual task done |
| `GET /api/access-provisioning/lifecycle` | Pending member changes (`pending`, `ready`, `waiting`) |
| `POST /api/access-provisioning/lifecycle/process` | "Process now"; with `Authorization: Bearer <CRON_SECRET>` instead, the cron |
| `GET /api/access-provisioning/lifecycle/process` | Vercel Cron only: bearer secret, no session |
| `POST /api/access-provisioning/members/[id]/approve-revokes` | Approve that member's waiting removals |

## Lifecycle automation (Step 5)

Member changes plan themselves. `supabase/access_provisioning_lifecycle.sql` adds one `AFTER` trigger on `members_main` (insert, delete, and an update that changes `Status`, `Role`, `Department`, `TBC Email`, `University Email` or `GitHub`). It upserts the member's single pending row in `access_provisioning_member_events`; a second change before processing merges into it. The trigger body catches every error and only raises a warning, so a queue problem can never block or roll back a member save. Rollback: `drop trigger if exists access_provisioning_member_events_queue on public.members_main;`

`reconcileMembers(memberIds, { trigger, startedBy })` in `lib/server/accessProvisioningLifecycle.ts` is the single public entry point that plans and executes. It checks no permission itself: server code calls it after its own check. The processor `processLifecycleQueue()` calls it for every settled event. How the joiner funnel uses it: [joiner-funnel-integration.md](joiner-funnel-integration.md).

| Rule | How |
| --- | --- |
| One run | All settled events in one `lifecycle` run over every platform, planned with `memberIds`, so only those members' identifiers can get actions |
| Settle | An event is processed once its latest change is 2 minutes old; quick edits merge first |
| Deleted members | Removals are planned from the event's identifier snapshot, which is then set to null |
| Changed identifiers | When `TBC Email`, `University Email` or `GitHub` changes, the event keeps the value from before the first pending change. Accounts under it are planned for removal (approval) and the new identifier gets the usual grants; an old identifier that now belongs to another member is left alone. Manual platforms get a removal task and an add task. The old values are set to null after processing |
| Supersede | The member's earlier `pending_approval`, `approved` or `open` actions created before the latest change become `cancelled`, `error_code` `superseded`; the event records the new run in `superseded_by` |
| Already planned | A change planned since the member's latest change, or already queued, is not planned again |
| Execute | Only safe (`auto`) actions, only when `ACCESS_PROVISIONING_WRITES_ENABLED=true` and the platform is in `ACCESS_PROVISIONING_WRITE_PLATFORMS`; otherwise the run stays planned in the Changes tab |
| Leavers | A member who leaves Active gets removals, which always need approval. "Approve all for this member" approves only that member's removals, one by one through the usual decision, so self-approval of privileged access stays refused |
| Manual platforms | They cannot read who has access, so their tasks come from the member's change: the old Status, Role and Department against the new ones |
| Exactly once | An event is marked processed with a compare-and-set on `change_count`; a change merged in during processing keeps it queued. Processing it again plans nothing |
| Platform down | If a platform cannot be read, the event stays queued (for up to 24 hours) and the next cycle plans what is still missing |
| Crash | A claim older than 15 minutes is taken over |

Triggers: Vercel Cron every 15 minutes (`vercel.json`, `GET` with `Authorization: Bearer <CRON_SECRET>`, compared in constant time; a run it starts has `started_by` null), and "Process now" in the Changes tab for a manager. A wrong or missing secret is rejected before anything is read, and never falls back to a session.
